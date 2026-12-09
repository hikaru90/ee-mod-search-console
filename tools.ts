import { z } from 'zod'
import { KernelError } from '$lib/kernel/errors'
import type { ToolDescriptor } from '$lib/kernel/types'
import { changesBetween, finalize, type Metrics } from './metrics'
import { addDays, assertDay } from './sync/days'
import { syncAll, syncProperty, type SyncAllOutcome, type SyncDeps } from './sync/sync'
import { lastCompleteDay } from './sync/window'
import { SEARCH_CONSOLE_MODULE_ID, type DayRange, type KeyedSums, type SearchConsoleProperty } from './types'

/**
 * The Search Console module's registry tools (CLI, MCP and the agent reach the same; a Settings
 * card will be a client of them). Reads come from the module's own tables through the store; only
 * search_console.sync_now talks to Google. search_console.connect is declared in types.ts and
 * waits on the host OAuth service.
 */

export type SearchConsoleDeps = SyncDeps

const ROLES = { roles: ['admin', 'member'] }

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
  properties: z.array(
    z.object({
      siteUrl: z.string(),
      queryDimensions: z.object({ country: z.boolean(), device: z.boolean() }),
      syncedFrom: z.string().nullable(),
      syncedThrough: z.string().nullable(),
      pages: z.number(),
      lastSync: z
        .object({ status: z.enum(['running', 'ok', 'failed']), startedAt: z.string(), finishedAt: z.string().nullable(), error: z.string().nullable() })
        .nullable(),
    }),
  ),
})

// ---- sync_now ------------------------------------------------------------------------------------

const syncNowInput = z.object({ siteUrl: siteUrlInput.describe('Sync only this property (default: every connected one).') }).strict()
const syncNowOutput = z.object({
  results: z.array(
    z.discriminatedUnion('status', [
      z.object({ siteUrl: z.string(), status: z.literal('busy') }),
      z.object({ siteUrl: z.string(), status: z.literal('failed'), error: z.string() }),
      z.object({
        siteUrl: z.string(),
        status: z.literal('synced'),
        kind: z.enum(['backfill', 'incremental']),
        from: z.string(),
        to: z.string(),
        days: z.number(),
        pageRows: z.number(),
        queryRows: z.number(),
      }),
    ]),
  ),
})

function syncView(siteUrl: string, o: SyncAllOutcome): z.infer<typeof syncNowOutput>['results'][number] {
  if (o.status === 'busy') return { siteUrl, status: 'busy' }
  if (o.status === 'failed') return { siteUrl, status: 'failed', error: o.error }
  return { siteUrl, status: 'synced', kind: o.window.kind, from: o.window.from, to: o.window.to, days: o.days, pageRows: o.pageRows, queryRows: o.queryRows }
}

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
        'The connected Search Console properties: which days are stored (syncedFrom … syncedThrough), how many page URLs are known, whether query rows are pulled by country/device, and the last sync (running, ok, or failed with its error). An empty list: Search Console is not connected yet.',
      auditClass: 'read',
      inputSchema: z.object({}).strict(),
      outputSchema: statusOutput,
      permission: ROLES,
      handler: async () => {
        const d = await deps()
        const props = await d.store.properties()
        return {
          properties: await Promise.all(
            props.map(async (p) => ({
              siteUrl: p.siteUrl,
              queryDimensions: p.queryDimensions,
              syncedFrom: p.syncedFrom,
              syncedThrough: p.syncedThrough,
              pages: (await d.store.pages(p.id)).length,
              lastSync: p.lastSync
                ? {
                    status: p.lastSync.status,
                    startedAt: p.lastSync.startedAt.toISOString(),
                    finishedAt: p.lastSync.finishedAt?.toISOString() ?? null,
                    error: p.lastSync.error,
                  }
                : null,
            })),
          ),
        }
      },
    },
    {
      name: 'search_console.sync_now',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Pull Search Console numbers from Google now instead of waiting for the daily sync: the first time all 16 months Google keeps (that takes a while), afterwards the days since the last sync plus the last 3 days again (Google still changes them). Per property: synced (which days, how many rows), busy (a sync is already running), or failed with the error (also shown by search_console.status).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { siteUrl?: string }) => `Synced Search Console${input.siteUrl ? ` for ${input.siteUrl}` : ''}`,
      inputSchema: syncNowInput,
      outputSchema: syncNowOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = syncNowInput.parse(input)
        if (i.siteUrl !== undefined) {
          const p = await propertyOf(d, i.siteUrl)
          let outcome: SyncAllOutcome
          try {
            outcome = await syncProperty(d, p.id)
          } catch (err) {
            outcome = { status: 'failed', propertyId: p.id, error: err instanceof Error ? err.message : String(err) }
          }
          return { results: [syncView(p.siteUrl, outcome)] }
        }
        const props = await d.store.properties()
        if (props.length === 0) throw new KernelError('not_configured', 'Search Console is not connected yet.')
        const site = new Map(props.map((p) => [p.id, p.siteUrl]))
        return { results: (await syncAll(d)).map((o) => syncView(site.get(o.propertyId)!, o)) }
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
