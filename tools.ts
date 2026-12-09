import type { SearchConsoleClient } from './api/client'
import type { SyncDeps } from './sync/sync'
import { z } from 'zod'
import { KernelError, type KernelErrorCode } from '$lib/kernel/errors'
import type { ToolContext, ToolDescriptor } from '$lib/kernel/types'
import type { OAuthClient } from '$lib/server/oauth'
import { OAuthError } from '$lib/server/oauth'
import { connectionIdOf, connectionOf } from './connection'
import { changesBetween, finalize, type Metrics } from './metrics'
import { addDays, assertDay } from './sync/days'
import { lastCompleteDay } from './sync/window'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_PAGE, SYNC_STALE_MS, type DayRange, type KeyedSums, type SearchConsoleProperty } from './types'

/**
 * The Search Console module's registry tools: CLI, MCP, the agent and the /m/search-console page
 * (a client of exactly these) reach the same. Reads come from the module's own tables through the
 * store. Google is asked by search_console.sites (which properties the signed-in account sees) and
 * search_console.add_property (that it sees the one added); the numbers come only from the
 * background sync (sync/schedule.ts), which search_console.sync_now asks for and never runs itself.
 *
 * Connecting: an admin signs in with Google (search_console.connect → the host OAuth service);
 * the grant is theirs (owner = that admin), and every property they add reads through it
 * (connectionId `google:<their id>`, connection.ts).
 */

/** The host OAuth client this module uses (declared in live.ts: Google, webmasters.readonly). */
export type SearchConsoleOAuth = Pick<OAuthClient, 'providers' | 'start' | 'grant' | 'disconnect'>

export type SearchConsoleDeps = SyncDeps & {
  oauth: SearchConsoleOAuth
  /** The API client reading as this member's Google grant (for sites; the sync uses clientFor). */
  clientForOwner: (ownerId: string) => SearchConsoleClient
}

const ROLES = { roles: ['admin', 'member'] }
/** Connecting the company's Search Console is company setup: admins only. */
const ADMIN = { roles: ['admin'] }

/** The person a connection belongs to: only a person signs in with Google. */
function personOf(ctx: ToolContext): string {
  if (ctx.principal.kind !== 'human')
    throw new KernelError('no_person', 'Only a person signs in with Google for Search Console; this principal acts for no one.')
  return ctx.principal.id
}

const OAUTH_CODES: Partial<Record<OAuthError['code'], KernelErrorCode>> = {
  invalid: 'invalid_input',
  forbidden: 'permission_denied',
  not_found: 'not_configured',
  not_configured: 'not_configured',
  unavailable: 'module_inactive',
}

/** Host OAuth failures as kernel errors (the message names what to do); anything else as it is. */
async function viaOAuth<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const code = err instanceof OAuthError ? OAUTH_CODES[err.code] : undefined
    if (code) throw new KernelError(code, (err as Error).message)
    throw err
  }
}

const siteUrlInput = z
  .string()
  .min(1)
  .optional()
  .describe('The Search Console property (e.g. sc-domain:example.com). Needed only when more than one is connected.')

const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day as YYYY-MM-DD')

const rangeInput = {
  from: dayInput.optional().describe('First day (YYYY-MM-DD). With `to`; otherwise the last `days` days.'),
  to: dayInput.optional().describe('Last day (YYYY-MM-DD). With `from`.'),
  days: z.number().int().min(1).max(500).default(28).describe('The last N days ending on Google’s yesterday (when from/to are not given).'),
}

const metricsSchema = z.object({ clicks: z.number(), impressions: z.number(), ctr: z.number().nullable(), position: z.number().nullable() })
const rangeSchema = z.object({ from: z.string(), to: z.string() })

async function propertyOf(d: SearchConsoleDeps, siteUrl: string | undefined): Promise<SearchConsoleProperty> {
  const all = await d.store.properties()
  if (siteUrl !== undefined) {
    const p = all.find((x) => x.siteUrl === siteUrl)
    if (!p)
      throw new KernelError(
        'invalid_input',
        `No Search Console property ${siteUrl}. Connected: ${all.map((x) => x.siteUrl).join(', ') || 'none'}.`,
      )
    return p
  }
  if (all.length === 0) throw new KernelError('not_configured', 'Search Console is not connected yet.')
  if (all.length > 1)
    throw new KernelError('invalid_input', `More than one Search Console property is connected; name one (siteUrl): ${all.map((x) => x.siteUrl).join(', ')}.`)
  return all[0]
}

function rangeOf(d: SearchConsoleDeps, input: { from?: string; to?: string; days: number }): DayRange {
  if ((input.from === undefined) !== (input.to === undefined)) throw new KernelError('invalid_input', 'Give both from and to, or neither (then the last `days` days).')
  if (input.from !== undefined && input.to !== undefined) {
    try {
      assertDay(input.from)
      assertDay(input.to)
    } catch (err) {
      throw new KernelError('invalid_input', err instanceof Error ? err.message : String(err))
    }
    if (input.from > input.to) throw new KernelError('invalid_input', `from (${input.from}) is after to (${input.to}).`)
    return { from: input.from, to: input.to }
  }
  const to = lastCompleteDay(d.now())
  return { from: addDays(to, -(input.days - 1)), to }
}

/** Rows for a ranking: by clicks, then impressions, then key. */
const ranked = (rows: KeyedSums[]) =>
  [...rows].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.key.localeCompare(b.key))

const withMetrics = <K extends string>(name: K, rows: KeyedSums[]) =>
  rows.map((r) => ({ [name]: r.key, ...finalize(r) }) as Record<K, string> & Metrics)

// ---- status --------------------------------------------------------------------------------------

const statusOutput = z.object({
  google: z.object({ configured: z.boolean(), missing: z.array(z.string()) }),
  /** The caller's own Google sign-in for Search Console (null: the caller is no person). */
  you: z.object({ connected: z.boolean(), account: z.string().nullable() }).nullable(),
  properties: z.array(
    z.object({
      siteUrl: z.string(),
      /** The Google account this property reads through, and whether that sign-in is still there. */
      account: z.string().nullable(),
      connected: z.boolean(),
      queryDimensions: z.object({ country: z.boolean(), device: z.boolean() }),
      syncedFrom: z.string().nullable(),
      syncedThrough: z.string().nullable(),
      pages: z.number(),
      syncRequested: z.boolean(),
      lastSync: z
        .object({ status: z.enum(['running', 'ok', 'failed']), startedAt: z.string(), finishedAt: z.string().nullable(), error: z.string().nullable() })
        .nullable(),
    }),
  ),
})

// ---- connect / sites / add_property / disconnect --------------------------------------------------

const none = z.object({}).strict()
const connectOutput = z.object({ authorizationUrl: z.string(), expiresAt: z.string() })
const sitesOutput = z.object({
  account: z.string().nullable(),
  sites: z.array(z.object({ siteUrl: z.string(), permissionLevel: z.string(), added: z.boolean() })),
})
const addPropertyInput = z
  .object({
    siteUrl: z.string().min(1).describe('The property exactly as search_console.sites lists it (sc-domain:example.com or https://example.com/).'),
    country: z.boolean().default(false).describe('Also store the query rows per country (more rows).'),
    device: z.boolean().default(false).describe('Also store the query rows per device (more rows).'),
  })
  .strict()
const disconnectOutput = z.object({ disconnected: z.boolean(), properties: z.array(z.string()) })

/** Google's permission level for a site whose ownership is not verified: Search Analytics is refused. */
const UNVERIFIED = 'siteUnverifiedUser'

// ---- sync_now ------------------------------------------------------------------------------------

const syncNowInput = z.object({ siteUrl: siteUrlInput.describe('Sync only this property (default: every connected one).') }).strict()
const syncNowOutput = z.object({
  results: z.array(z.object({ siteUrl: z.string(), status: z.enum(['queued', 'running']) })),
})

// ---- top_queries ---------------------------------------------------------------------------------

const topQueriesInput = z
  .object({
    siteUrl: siteUrlInput,
    ...rangeInput,
    page: z.string().min(1).optional().describe('Only queries that led to this page URL.'),
    limit: z.number().int().min(1).max(1000).default(25),
  })
  .strict()
const queryRow = metricsSchema.extend({ query: z.string() })
const topQueriesOutput = z.object({ siteUrl: z.string(), range: rangeSchema, page: z.string().nullable(), queries: z.array(queryRow) })

// ---- top_pages -----------------------------------------------------------------------------------

const topPagesInput = z
  .object({ siteUrl: siteUrlInput, ...rangeInput, limit: z.number().int().min(1).max(1000).default(25) })
  .strict()
const pageRow = metricsSchema.extend({ page: z.string() })
const topPagesOutput = z.object({ siteUrl: z.string(), range: rangeSchema, pages: z.array(pageRow) })

// ---- page_report ---------------------------------------------------------------------------------

const pageReportInput = z
  .object({
    siteUrl: siteUrlInput,
    page: z.string().min(1).describe('The page URL as Google reports it (https://example.com/path).'),
    ...rangeInput,
    queryLimit: z.number().int().min(1).max(1000).default(25),
  })
  .strict()
const pageReportOutput = z.object({
  siteUrl: z.string(),
  page: z.string(),
  range: rangeSchema,
  totals: metricsSchema,
  days: z.array(metricsSchema.extend({ day: z.string() })),
  queries: z.array(queryRow),
  clicksNotInQueries: z.number(),
})

// ---- changes -------------------------------------------------------------------------------------

const periodInput = z.object({ from: dayInput, to: dayInput }).strict()
const changesInput = z
  .object({
    siteUrl: siteUrlInput,
    by: z.enum(['query', 'page']).default('query'),
    days: z.number().int().min(1).max(250).default(28).describe('Compare the last N days with the N days before (when before/after are not given).'),
    before: periodInput.optional(),
    after: periodInput.optional(),
    limit: z.number().int().min(1).max(500).default(20),
  })
  .strict()
const changeRow = z.object({
  key: z.string(),
  before: metricsSchema,
  after: metricsSchema,
  clicksChange: z.number(),
  impressionsChange: z.number(),
  positionChange: z.number().nullable(),
})
const changesOutput = z.object({
  siteUrl: z.string(),
  by: z.enum(['query', 'page']),
  before: rangeSchema,
  after: rangeSchema,
  rose: z.array(changeRow),
  fell: z.array(changeRow),
})

export function createSearchConsoleTools(deps: () => Promise<SearchConsoleDeps>): ToolDescriptor[] {
  return [
    {
      name: 'search_console.status',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Search Console at a glance: whether the company’s Google sign-in is set up (and what it still needs), whether you have signed in with Google for it, and per connected property the Google account it reads through, which days are stored (syncedFrom … syncedThrough), how many page URLs are known, whether query rows are kept per country/device, whether a sync is asked for, and the last sync (running, ok, or failed with its error). No properties: Search Console is not connected yet.',
      auditClass: 'read',
      inputSchema: none,
      outputSchema: statusOutput,
      permission: ROLES,
      handler: async (ctx, input) => {
        none.parse(input)
        const d = await deps()
        const [google] = await d.oauth.providers()
        if (!google) throw new Error('search-console: the host OAuth client declares no Google sign-in')
        const you = ctx.principal.kind === 'human' ? await d.oauth.grant(ctx.principal.id, 'google') : undefined
        const props = await d.store.properties()
        return {
          google: { configured: google.configured, missing: google.missing },
          you: you === undefined ? null : { connected: you !== null, account: you?.accountEmail ?? null },
          properties: await Promise.all(
            props.map(async (p) => {
              const c = connectionOf(p.connectionId)
              const grant = await d.oauth.grant(c.ownerId, c.provider)
              return {
                siteUrl: p.siteUrl,
                account: grant?.accountEmail ?? null,
                connected: grant !== null,
                queryDimensions: p.queryDimensions,
                syncedFrom: p.syncedFrom,
                syncedThrough: p.syncedThrough,
                pages: (await d.store.pages(p.id)).length,
                syncRequested: p.syncRequestedAt !== null,
                lastSync: p.lastSync
                  ? {
                      status: p.lastSync.status,
                      startedAt: p.lastSync.startedAt.toISOString(),
                      finishedAt: p.lastSync.finishedAt?.toISOString() ?? null,
                      error: p.lastSync.error,
                    }
                  : null,
              }
            }),
          ),
        }
      },
    },
    {
      name: 'search_console.connect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Start signing in with Google for Search Console (read-only access to Search Console): returns the sign-in URL you open (valid 10 minutes); afterwards you are back on the Search Console page. Then pick the property with search_console.sites and search_console.add_property. Fails with "not configured" while the company has not set up its Google sign-in.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: () => 'Started connecting Google Search Console',
      inputSchema: none,
      outputSchema: connectOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        none.parse(input)
        const ownerId = personOf(ctx)
        const d = await deps()
        const out = await viaOAuth(() => d.oauth.start({ ownerId, provider: 'google', returnTo: SEARCH_CONSOLE_PAGE }))
        return { authorizationUrl: out.authorizationUrl, expiresAt: out.expiresAt.toISOString() }
      },
    },
    {
      name: 'search_console.sites',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The Search Console properties your Google sign-in can see (asks Google), with your permission level on each and whether it is already added here. Needs search_console.connect first.',
      auditClass: 'read',
      inputSchema: none,
      outputSchema: sitesOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        none.parse(input)
        const ownerId = personOf(ctx)
        const d = await deps()
        const grant = await d.oauth.grant(ownerId, 'google')
        if (!grant) throw new KernelError('not_configured', 'You have not signed in with Google for Search Console yet (search_console.connect).')
        const [sites, props] = await Promise.all([d.clientForOwner(ownerId).listSites(), d.store.properties()])
        const added = new Set(props.map((p) => p.siteUrl))
        return {
          account: grant.accountEmail,
          sites: [...sites]
            .sort((a, b) => (a.siteUrl < b.siteUrl ? -1 : a.siteUrl > b.siteUrl ? 1 : 0))
            .map((s) => ({ siteUrl: s.siteUrl, permissionLevel: s.permissionLevel, added: added.has(s.siteUrl) })),
        }
      },
    },
    {
      name: 'search_console.add_property',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Add a Search Console property your Google sign-in can see (search_console.sites): its numbers are then pulled in the background, the first time all 16 months Google keeps, afterwards daily. The property reads through your Google sign-in.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { siteUrl?: string }) => `Added the Search Console property ${input.siteUrl ?? ''}`.trim(),
      inputSchema: addPropertyInput,
      outputSchema: z.object({ siteUrl: z.string(), queryDimensions: z.object({ country: z.boolean(), device: z.boolean() }), sync: z.literal('queued') }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = addPropertyInput.parse(input)
        const ownerId = personOf(ctx)
        const d = await deps()
        if (!(await d.oauth.grant(ownerId, 'google')))
          throw new KernelError('not_configured', 'You have not signed in with Google for Search Console yet (search_console.connect).')
        const site = (await d.clientForOwner(ownerId).listSites()).find((s) => s.siteUrl === i.siteUrl)
        if (!site) throw new KernelError('invalid_input', `Your Google account does not see the Search Console property ${i.siteUrl} (search_console.sites lists the ones it sees).`)
        if (site.permissionLevel === UNVERIFIED)
          throw new KernelError('permission_denied', `Your Google account is not a verified user of ${i.siteUrl}; Google gives it no numbers.`)
        if ((await d.store.properties()).some((p) => p.siteUrl === i.siteUrl))
          throw new KernelError('data_conflict', `${i.siteUrl} is already added.`)
        const p = await d.store.addProperty({ siteUrl: i.siteUrl, connectionId: connectionIdOf(ownerId), queryDimensions: { country: i.country, device: i.device } }, d.now())
        return { siteUrl: p.siteUrl, queryDimensions: p.queryDimensions, sync: 'queued' as const }
      },
    },
    {
      name: 'search_console.disconnect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Remove your Google sign-in for Search Console: the stored access is deleted. The numbers already stored stay; properties that read through your sign-in (listed in the result) stop syncing until someone connects again.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Disconnected Google Search Console',
      inputSchema: none,
      outputSchema: disconnectOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        none.parse(input)
        const ownerId = personOf(ctx)
        const d = await deps()
        const disconnected = await viaOAuth(() => d.oauth.disconnect(ownerId, 'google'))
        const mine = (await d.store.properties()).filter((p) => connectionOf(p.connectionId).ownerId === ownerId).map((p) => p.siteUrl)
        return { disconnected, properties: mine }
      },
    },
    {
      name: 'search_console.sync_now',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Ask for a Search Console sync now instead of waiting for the daily one: it runs in the background within about a minute (the first time all 16 months Google keeps, which takes a while; afterwards the days since the last sync plus the last 3 days again). Per property: queued, or running (a sync is already under way). Follow it with search_console.status.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { siteUrl?: string }) => `Asked for a Search Console sync${input.siteUrl ? ` of ${input.siteUrl}` : ''}`,
      inputSchema: syncNowInput,
      outputSchema: syncNowOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = syncNowInput.parse(input)
        let targets: SearchConsoleProperty[]
        if (i.siteUrl !== undefined) targets = [await propertyOf(d, i.siteUrl)]
        else {
          targets = await d.store.properties()
          if (targets.length === 0) throw new KernelError('not_configured', 'Search Console is not connected yet.')
        }
        const at = d.now()
        const results = []
        for (const p of targets) {
          await d.store.requestSync(p.id, at)
          const running = p.lastSync?.status === 'running' && at.getTime() - p.lastSync.startedAt.getTime() < SYNC_STALE_MS
          results.push({ siteUrl: p.siteUrl, status: running ? ('running' as const) : ('queued' as const) })
        }
        return { results }
      },
    },
    {
      name: 'search_console.top_queries',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The Google searches that brought people to the site (or to one page), most clicks first: per query clicks, impressions, CTR (clicks ÷ impressions) and average position (weighted by impressions; 1 = top). Default: the last 28 days. Google hides rare queries, so these do not add up to the site’s totals.',
      auditClass: 'read',
      inputSchema: topQueriesInput,
      outputSchema: topQueriesOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = topQueriesInput.parse(input)
        const p = await propertyOf(d, i.siteUrl)
        const range = rangeOf(d, i)
        const rows = ranked(await d.store.querySums(p.id, range, i.page !== undefined ? { page: i.page } : undefined)).slice(0, i.limit)
        return { siteUrl: p.siteUrl, range, page: i.page ?? null, queries: withMetrics('query', rows) }
      },
    },
    {
      name: 'search_console.top_pages',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The site’s pages in Google search, most clicks first: per page clicks, impressions, CTR (clicks ÷ impressions) and average position (weighted by impressions; 1 = top), from the page totals. Default: the last 28 days.',
      auditClass: 'read',
      inputSchema: topPagesInput,
      outputSchema: topPagesOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = topPagesInput.parse(input)
        const p = await propertyOf(d, i.siteUrl)
        const range = rangeOf(d, i)
        const rows = ranked(await d.store.pageSums(p.id, range)).slice(0, i.limit)
        return { siteUrl: p.siteUrl, range, pages: withMetrics('page', rows) }
      },
    },
    {
      name: 'search_console.page_report',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'One page in Google search: its totals over the range (clicks, impressions, CTR, average position), the same per day, and the queries that led to it. clicksNotInQueries = the page’s clicks Google does not attribute to a shown query (it hides rare ones). Default: the last 28 days.',
      auditClass: 'read',
      inputSchema: pageReportInput,
      outputSchema: pageReportOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = pageReportInput.parse(input)
        const p = await propertyOf(d, i.siteUrl)
        if (!(await d.store.pages(p.id)).some((x) => x.url === i.page))
          throw new KernelError('data_not_found', `Google has reported nothing for ${i.page} on ${p.siteUrl} (in the days stored so far).`)
        const range = rangeOf(d, i)
        const [totalRows, series, queries] = await Promise.all([
          d.store.pageSums(p.id, range, { page: i.page }),
          d.store.pageSeries(p.id, i.page, range),
          d.store.querySums(p.id, range, { page: i.page }),
        ])
        const totals = finalize(totalRows[0] ?? { clicks: 0, impressions: 0, positionWeight: 0 })
        const queryClicks = queries.reduce((s, q) => s + q.clicks, 0)
        return {
          siteUrl: p.siteUrl,
          page: i.page,
          range,
          totals,
          days: withMetrics('day', series),
          queries: withMetrics('query', ranked(queries).slice(0, i.queryLimit)),
          clicksNotInQueries: totals.clicks - queryClicks,
        }
      },
    },
    {
      name: 'search_console.changes',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'What rose and what fell in Google search between two periods, by query or by page: per row the clicks, impressions, CTR and position before and after, and the change (positionChange negative = moved up). Default: the last 28 days against the 28 days before. Rows whose clicks did not change are left out.',
      auditClass: 'read',
      inputSchema: changesInput,
      outputSchema: changesOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = changesInput.parse(input)
        if ((i.before === undefined) !== (i.after === undefined)) throw new KernelError('invalid_input', 'Give both before and after, or neither (then the last `days` days against the days before).')
        const p = await propertyOf(d, i.siteUrl)
        const after = i.after ? rangeOf(d, { ...i.after, days: 1 }) : rangeOf(d, { days: i.days })
        const before = i.before ? rangeOf(d, { ...i.before, days: 1 }) : { from: addDays(after.from, -i.days), to: addDays(after.from, -1) }
        const sums = i.by === 'query' ? d.store.querySums.bind(d.store) : d.store.pageSums.bind(d.store)
        const [b, a] = await Promise.all([sums(p.id, before), sums(p.id, after)])
        return { siteUrl: p.siteUrl, by: i.by, before, after, ...changesBetween(b, a, i.limit) }
      },
    },
  ]
}
