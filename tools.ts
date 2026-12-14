import type { BingClient } from './api/bing'
import type { SearchConsoleClient } from './api/client'
import type { SyncDeps } from './sync/sync'
import { z } from 'zod'
import {
  oauthErrorCode,
  toolRefusal,
  type AnyToolErrorCode,
  type DecisionKindSpec,
  type ModuleDecisions,
  type ModuleOAuthClient,
  type OAuthErrorCode,
  type ToolContext,
  type ToolDescriptor,
} from 'eigen-sdk/official'
import { BingApiError } from './api/bing'
import { suggestSubpages } from './subpages'
import { CRAWL_STALE_MS, indexable, pageKey, type SitePage, type SiteStore } from './site/types'
import { keywordPlan, type KeywordPlanDeps } from './keyword-plan/plan'
import { fromSiteInventory } from './keyword-plan/site-read'
import { connectionIdOf, connectionOf } from './connection'
import { changesBetween, finalize, type Metrics } from './metrics'
import { addDays, assertDay } from './sync/days'
import { lastCompleteDay } from './sync/window'
import {
  SEARCH_CONSOLE_MODULE_ID,
  SEARCH_CONSOLE_SETTINGS_PAGE,
  REPULL_DAYS,
  SEARCH_ENGINES,
  SYNC_STALE_MS,
  type DayRange,
  type KeyedSums,
  type SearchConsoleProperty,
  type SearchEngine,
} from './types'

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
 *
 * Bing Webmaster Tools is the second engine: an admin gives the company's Bing API key
 * (search_console.bing_connect, checked with Bing first), the host seals it (ctx.secrets) and the
 * module keeps only the sealed string. Bing properties (engine 'bing') read through that one key.
 * Every read and sync_now take an optional `engine`; when siteUrl and engine leave more than one
 * property, the tool refuses and names them.
 */

/** The host OAuth client this module uses (declared in live.ts: Google, webmasters.readonly). */
export type SearchConsoleOAuth = Pick<ModuleOAuthClient, 'providers' | 'start' | 'grant' | 'disconnect'>

export type SearchConsoleDeps = SyncDeps & {
  /** The site inventory (site/): what is on the site's pages, read on request. */
  site: SiteStore
  oauth: SearchConsoleOAuth
  /** The API client reading as this member's Google grant (for sites; the sync uses clientFor). */
  clientForOwner: (ownerId: string) => SearchConsoleClient
  /** A Bing client on a key not stored yet (bing_connect checks the key with it). */
  bingClientWithKey: (apiKey: string) => BingClient
  /** Seals the Bing API key for the module's table (host ctx.secrets); the plain key is never stored. */
  sealBingKey: (apiKey: string) => Promise<string>
  /** One Jev decision of this module's kinds (decision-kinds.ts), billed to `requestedBy` (host ctx.decisions). */
  decide: ModuleDecisions['decide']
  /** search_console.keyword_plan's engines as the calling person: Jev's kinds and the writer (keyword-plan/plan.ts). */
  keywordPlanFor: (ctx: ToolContext) => Omit<KeywordPlanDeps, 'store' | 'site'>
}

const ROLES = { roles: ['admin', 'member'] }
/** Connecting the company's Search Console is company setup: admins only. */
const ADMIN = { roles: ['admin'] }

/** The person a connection belongs to: only a person signs in with Google. */
function personOf(ctx: ToolContext): string {
  if (ctx.principal.kind !== 'human')
    throw toolRefusal('no_person', 'Only a person signs in with Google for Search Console; this principal acts for no one.')
  return ctx.principal.id
}

const OAUTH_CODES: Partial<Record<OAuthErrorCode, AnyToolErrorCode>> = {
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
    const oauthCode = oauthErrorCode(err)
    const code = oauthCode ? OAUTH_CODES[oauthCode] : undefined
    if (code) throw toolRefusal(code, (err as Error).message)
    throw err
  }
}

/** Bing failures as kernel errors: a refused key is the caller's input; anything else as it is. */
async function viaBing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof BingApiError && err.kind === 'auth') throw toolRefusal('invalid_input', err.message)
    throw err
  }
}

const engineInput = z
  .enum(SEARCH_ENGINES)
  .optional()
  .describe('google or bing. Needed only when the siteUrl (or no siteUrl) leaves more than one property.')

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

const named = (ps: SearchConsoleProperty[]) => ps.map((x) => `${x.siteUrl} (${x.engine})`).join(', ')

/** The one property siteUrl and engine name; refuses (naming the choices) when none or several are left. */
async function propertyOf(d: SearchConsoleDeps, siteUrl: string | undefined, engine: SearchEngine | undefined): Promise<SearchConsoleProperty> {
  const all = await d.store.properties()
  if (all.length === 0) throw toolRefusal('not_configured', 'No search property is added yet (Google or Bing).')
  const left = all.filter((x) => (siteUrl === undefined || x.siteUrl === siteUrl) && (engine === undefined || x.engine === engine))
  if (left.length === 0) {
    const asked = [siteUrl, engine && `on ${engine}`].filter(Boolean).join(' ')
    throw toolRefusal('invalid_input', `No search property ${asked}. Added: ${named(all)}.`)
  }
  if (left.length > 1)
    throw toolRefusal('invalid_input', `More than one search property fits; name one (siteUrl, engine): ${named(left)}.`)
  return left[0]
}

function rangeOf(d: SearchConsoleDeps, input: { from?: string; to?: string; days: number }): DayRange {
  if ((input.from === undefined) !== (input.to === undefined)) throw toolRefusal('invalid_input', 'Give both from and to, or neither (then the last `days` days).')
  if (input.from !== undefined && input.to !== undefined) {
    try {
      assertDay(input.from)
      assertDay(input.to)
    } catch (err) {
      throw toolRefusal('invalid_input', err instanceof Error ? err.message : String(err))
    }
    if (input.from > input.to) throw toolRefusal('invalid_input', `from (${input.from}) is after to (${input.to}).`)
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
  /** The company's Bing Webmaster connection (one API key per company). */
  bing: z.object({ connected: z.boolean(), connectedBy: z.string().nullable(), connectedAt: z.string().nullable() }),
  properties: z.array(
    z.object({
      engine: z.enum(SEARCH_ENGINES),
      siteUrl: z.string(),
      /** Google: the account this property reads through (Bing: null), and whether its sign-in / the Bing key is still there. */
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
      /** The site inventory: pages read in the last reading, whether one is asked for, the last reading. */
      site: z.object({
        pages: z.number(),
        crawlRequested: z.boolean(),
        lastCrawl: z
          .object({ status: z.enum(['running', 'ok', 'failed']), startedAt: z.string(), finishedAt: z.string().nullable(), error: z.string().nullable() })
          .nullable(),
      }),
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
    engine: z
      .enum(SEARCH_ENGINES)
      .default('google')
      .describe('google (default: the only engine before Bing came, so callers that name none mean Google) or bing.'),
    siteUrl: z
      .string()
      .min(1)
      .describe('The property exactly as search_console.sites (Google: sc-domain:example.com or https://example.com/) or search_console.bing_sites lists it.'),
    country: z.boolean().default(false).describe('Google only: also store the query rows per country (more rows).'),
    device: z.boolean().default(false).describe('Google only: also store the query rows per device (more rows).'),
  })
  .strict()
const bingConnectInput = z
  .object({ apiKey: z.string().trim().min(1).describe('The API key from Bing Webmaster Tools → Settings → API access.') })
  .strict()
const bingSite = z.object({ siteUrl: z.string(), verified: z.boolean(), added: z.boolean() })
const disconnectOutput = z.object({ disconnected: z.boolean(), properties: z.array(z.string()) })

/** Google's permission level for a site whose ownership is not verified: Search Analytics is refused. */
const UNVERIFIED = 'siteUnverifiedUser'

// ---- sync_now ------------------------------------------------------------------------------------

const syncNowInput = z
  .object({
    siteUrl: siteUrlInput.describe('Sync only this property (default: every added one).'),
    engine: engineInput.describe('Sync only this engine’s properties (google or bing).'),
  })
  .strict()
const syncNowOutput = z.object({
  results: z.array(z.object({ engine: z.enum(SEARCH_ENGINES), siteUrl: z.string(), status: z.enum(['queued', 'running']) })),
})

// ---- top_queries ---------------------------------------------------------------------------------

const topQueriesInput = z
  .object({
    siteUrl: siteUrlInput,
    engine: engineInput,
    ...rangeInput,
    page: z.string().min(1).optional().describe('Only queries that led to this page URL.'),
    limit: z.number().int().min(1).max(1000).default(25),
  })
  .strict()
const queryRow = metricsSchema.extend({ query: z.string() })
const engineOut = z.enum(SEARCH_ENGINES)
const topQueriesOutput = z.object({ engine: engineOut, siteUrl: z.string(), range: rangeSchema, page: z.string().nullable(), queries: z.array(queryRow) })

// ---- top_pages -----------------------------------------------------------------------------------

const topPagesInput = z
  .object({ siteUrl: siteUrlInput, engine: engineInput, ...rangeInput, limit: z.number().int().min(1).max(1000).default(25) })
  .strict()
const pageRow = metricsSchema.extend({ page: z.string() })
const topPagesOutput = z.object({ engine: engineOut, siteUrl: z.string(), range: rangeSchema, pages: z.array(pageRow) })

// ---- page_report ---------------------------------------------------------------------------------

const pageReportInput = z
  .object({
    siteUrl: siteUrlInput,
    engine: engineInput,
    page: z.string().min(1).describe('The page URL as Google (or Bing) reports it (https://example.com/path).'),
    ...rangeInput,
    queryLimit: z.number().int().min(1).max(1000).default(25),
  })
  .strict()
const pageReportOutput = z.object({
  engine: engineOut,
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
    engine: engineInput,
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
  engine: engineOut,
  siteUrl: z.string(),
  by: z.enum(['query', 'page']),
  before: rangeSchema,
  after: rangeSchema,
  rose: z.array(changeRow),
  fell: z.array(changeRow),
})

// ---- site inventory ------------------------------------------------------------------------------

const crawlSiteInput = z.object({ siteUrl: siteUrlInput, engine: engineInput }).strict()
const crawlSiteOutput = z.object({ engine: engineOut, siteUrl: z.string(), status: z.enum(['queued', 'running']) })
const sitePagesInput = z
  .object({
    siteUrl: siteUrlInput,
    engine: engineInput,
    indexableOnly: z.boolean().default(false).describe('Only pages Google may show: read, 2xx, not noindex, their own canonical.'),
  })
  .strict()
const sitePageRow = z.object({
  url: z.string(),
  /** The page this URL stands for: its canonical, else where it ended up, else as listed. */
  page: z.string(),
  finalUrl: z.string().nullable(),
  statusCode: z.number().nullable(),
  canonical: z.string().nullable(),
  noindex: z.boolean(),
  indexable: z.boolean(),
  lang: z.string().nullable(),
  title: z.string().nullable(),
  metaDescription: z.string().nullable(),
  h1: z.string().nullable(),
  h2s: z.array(z.string()),
  wordCount: z.number(),
  inSitemap: z.boolean(),
  inSearch: z.boolean(),
  /** Internal links to this URL from other pages (in the content / in nav, header or footer). */
  linksIn: z.object({ content: z.number(), chrome: z.number() }),
  error: z.string().nullable(),
  fetchedAt: z.string(),
})
const sitePagesOutput = z.object({ engine: engineOut, siteUrl: z.string(), readAt: z.string().nullable(), pages: z.array(sitePageRow) })
const sitePageInput = z.object({ siteUrl: siteUrlInput, engine: engineInput, url: z.string().min(1).describe('The page URL as search_console.site_pages lists it.') }).strict()
const linkRow = z.object({ fromUrl: z.string(), toUrl: z.string(), anchor: z.string(), nofollow: z.boolean(), inChrome: z.boolean() })
const sitePageOutput = z.object({
  engine: engineOut,
  siteUrl: z.string(),
  page: sitePageRow.extend({ mainText: z.string() }),
  linksOut: z.array(linkRow),
  linksIn: z.array(linkRow),
})

/** A page row for the tools; `linksIn` counts links from OTHER pages. */
function sitePageOut(p: SitePage, links: { fromUrl: string; toUrl: string; inChrome: boolean }[]) {
  const here = new Set([p.url, p.finalUrl].filter((u): u is string => u !== null))
  const incoming = links.filter((l) => here.has(l.toUrl) && !here.has(l.fromUrl))
  return {
    url: p.url,
    page: pageKey(p),
    finalUrl: p.finalUrl,
    statusCode: p.statusCode,
    canonical: p.canonical,
    noindex: p.noindex,
    indexable: indexable(p),
    lang: p.lang,
    title: p.title,
    metaDescription: p.metaDescription,
    h1: p.h1,
    h2s: p.h2s,
    wordCount: p.wordCount,
    inSitemap: p.inSitemap,
    inSearch: p.inSearch,
    linksIn: { content: incoming.filter((l) => !l.inChrome).length, chrome: incoming.filter((l) => l.inChrome).length },
    error: p.error,
    fetchedAt: p.fetchedAt.toISOString(),
  }
}

/** The pages of the last successful reading; refuses while the site has never been read. */
async function readSite(d: SearchConsoleDeps, p: SearchConsoleProperty): Promise<{ readAt: Date; pages: SitePage[] }> {
  const crawl = await d.site.crawl(p.id)
  const pages = await d.site.pages(p.id)
  if (pages.length === 0) {
    const why = crawl.last?.status === 'failed' ? ` The last reading failed: ${crawl.last.error}` : crawl.last?.status === 'running' || crawl.requestedAt ? ' A reading is under way.' : ''
    throw toolRefusal('not_configured', `The site of ${p.siteUrl} has not been read yet (search_console.crawl_site).${why}`)
  }
  return { readAt: pages.reduce((a, x) => (x.fetchedAt > a ? x.fetchedAt : a), pages[0].fetchedAt), pages }
}

// ---- suggest_subpages ----------------------------------------------------------------------------

const suggestSubpagesInput = z
  .object({
    siteUrl: siteUrlInput,
    engine: engineInput,
    ...rangeInput,
    days: z.number().int().min(1).max(500).default(90).describe('The last N days ending on Google’s yesterday (when from/to are not given).'),
    limit: z.number().int().min(1).max(50).default(20).describe('How many queries Jev judges (most impressions first): one decision each, plus one per group while grouping.'),
    minImpressions: z.number().int().min(1).default(10).describe('Only queries shown at least this often in the range.'),
  })
  .strict()
const suggestionRow = metricsSchema.extend({
  path: z.string(),
  parentPage: z.string(),
  leadQuery: z.string(),
  queries: z.array(queryRow),
})
const suggestSubpagesOutput = z.object({
  engine: engineOut,
  siteUrl: z.string(),
  range: rangeSchema,
  /** When the site inventory the judgement read was taken. */
  siteReadAt: z.string(),
  considered: z.number(),
  suggestions: z.array(suggestionRow),
  answered: z.array(z.object({ query: z.string(), landsOn: z.string().nullable() })),
  notATopic: z.array(z.string()),
  undecided: z.array(z.string()),
})

const bingSitesOut = (sites: { siteUrl: string; verified: boolean }[], added: Set<string>) =>
  [...sites]
    .sort((a, b) => (a.siteUrl < b.siteUrl ? -1 : a.siteUrl > b.siteUrl ? 1 : 0))
    .map((s) => ({ siteUrl: s.siteUrl, verified: s.verified, added: added.has(s.siteUrl) }))

// ---- keyword_plan --------------------------------------------------------------------------------

const keywordPlanInput = z.object({
  keyword: z.string().trim().min(1).max(200).describe('The search term to rank better for, as people type it into Google.'),
  siteUrl: siteUrlInput,
  engine: engineInput,
  ...rangeInput,
  days: z.number().int().min(1).max(500).default(90).describe('The last N days ending on Google’s yesterday (when from/to are not given).'),
})

const planPage = z.object({
  url: z.string(),
  title: z.string().nullable(),
  fit: z.enum(['answers', 'partly', 'off_topic']),
  keyword: metricsSchema.nullable(),
  share: z.number(),
  contentRead: z.boolean(),
})

const keywordPlanOutput = z.object({
  engine: z.enum(SEARCH_ENGINES),
  siteUrl: z.string(),
  keyword: z.string(),
  range: rangeSchema,
  intent: z.enum(['brand', 'know', 'do', 'visit', 'other_website']),
  total: metricsSchema,
  move: z.enum(['improve_page', 'add_section', 'new_page', 'not_worth_it']),
  reason: z.enum(['other_website', 'already_top']).nullable(),
  band: z.enum(['top3', 'page1', 'page2', 'deep', 'absent']),
  ctr: z.object({ verdict: z.enum(['below', 'normal', 'not_enough_data', 'not_applicable']), expected: z.number().nullable(), observedUpper: z.number().nullable() }),
  levers: z.array(z.enum(['title', 'content', 'internal_links', 'consolidate', 'new_page'])),
  target: planPage.nullable(),
  parent: planPage.nullable(),
  consolidation: z.array(z.object({ url: z.string(), redundancy: z.enum(['redundant', 'distinct']), action: z.enum(['merge_into_target', 'separate_needs']) })),
  linkFrom: z.array(planPage),
  existingAnchors: z.array(z.string()),
  pages: z.array(planPage),
  notJudged: z.number(),
  siteReadAt: z.string(),
  recheckAfterDays: z.number().nullable(),
  dataWarnings: z.array(z.enum(['impressions_overcounted', 'num100_change'])),
  written: z
    .object({
      title: z.string().optional(),
      description: z.string().optional(),
      sections: z.array(z.object({ heading: z.string(), covers: z.string() })).optional(),
      links: z.array(z.object({ fromUrl: z.string(), anchor: z.string(), sentence: z.string() })).optional(),
      newPage: z.object({ slug: z.string(), title: z.string() }).optional(),
    })
    .nullable(),
})

export function createSearchConsoleTools(deps: () => Promise<SearchConsoleDeps>): ToolDescriptor[] {
  return [
    {
      name: 'search_console.status',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'SEO (Google Search Console and Bing Webmaster Tools) at a glance: whether the company’s Google sign-in is set up (and what it still needs), whether you have signed in with Google for it, whether the company’s Bing API key is connected (by whom, when), and per added property its engine (google or bing), the Google account it reads through (Bing: none; connected = the Bing key is there), which days are stored (syncedFrom … syncedThrough), how many page URLs are known, whether query rows are kept per country/device, whether a sync is asked for, and the last sync (running, ok, or failed with its error). No properties: Search Console is not connected yet.',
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
        const [props, bing] = await Promise.all([d.store.properties(), d.store.bingConnection()])
        return {
          google: { configured: google.configured, missing: google.missing },
          bing: { connected: bing !== null, connectedBy: bing?.connectedBy ?? null, connectedAt: bing?.connectedAt.toISOString() ?? null },
          you: you === undefined ? null : { connected: you !== null, account: you?.accountEmail ?? null },
          properties: await Promise.all(
            props.map(async (p) => {
              const c = connectionOf(p.connectionId)
              const grant = c.provider === 'google' ? await d.oauth.grant(c.ownerId, 'google') : null
              const [crawl, sitePages] = await Promise.all([d.site.crawl(p.id), d.site.pages(p.id)])
              return {
                engine: p.engine,
                siteUrl: p.siteUrl,
                account: grant?.accountEmail ?? null,
                connected: p.engine === 'bing' ? bing !== null : grant !== null,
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
                site: {
                  pages: sitePages.length,
                  crawlRequested: crawl.requestedAt !== null,
                  lastCrawl: crawl.last ? { ...crawl.last, startedAt: crawl.last.startedAt.toISOString(), finishedAt: crawl.last.finishedAt?.toISOString() ?? null } : null,
                },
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
        'Start signing in with Google for Search Console (read-only access to Search Console): returns the sign-in URL you open (valid 10 minutes); afterwards you are back on the SEO settings page. Then pick the property with search_console.sites and search_console.add_property. Fails with "not configured" while the company has not set up its Google sign-in.',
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
        const out = await viaOAuth(() => d.oauth.start({ ownerId, provider: 'google', returnTo: SEARCH_CONSOLE_SETTINGS_PAGE }))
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
        if (!grant) throw toolRefusal('not_configured', 'You have not signed in with Google for Search Console yet (search_console.connect).')
        const [sites, props] = await Promise.all([d.clientForOwner(ownerId).listSites(), d.store.properties()])
        const added = new Set(props.filter((p) => p.engine === 'google').map((p) => p.siteUrl))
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
        'Add a search property: engine google (the default when none is named, as before Bing came) = a Search Console property your Google sign-in can see and is verified for (search_console.sites), read through your Google sign-in, the first sync pulls all 16 months Google keeps; engine bing = a verified site the company’s Bing key sees (search_console.bing_sites), every sync pulls what Bing keeps (about 6 months, in Bing’s own buckets). Afterwards daily, in the background. One site URL can be added for one engine only (for now).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { siteUrl?: string; engine?: string }) => `Added the ${input.engine === 'bing' ? 'Bing' : 'Search Console'} property ${input.siteUrl ?? ''}`.trim(),
      inputSchema: addPropertyInput,
      outputSchema: z.object({ engine: z.enum(SEARCH_ENGINES), siteUrl: z.string(), queryDimensions: z.object({ country: z.boolean(), device: z.boolean() }), sync: z.literal('queued') }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = addPropertyInput.parse(input)
        const ownerId = personOf(ctx)
        const d = await deps()
        const taken = (await d.store.properties()).find((p) => p.siteUrl === i.siteUrl)
        if (taken)
          throw toolRefusal(
            'data_conflict',
            taken.engine === i.engine
              ? `${i.siteUrl} is already added.`
              : `${i.siteUrl} is already added for ${taken.engine}; one site URL can be added for one engine only (for now).`,
          )
        if (i.engine === 'bing') {
          if (i.country || i.device) throw toolRefusal('invalid_input', 'Bing gives no country or device rows; add a Bing property without country/device.')
          if (!(await d.store.bingConnection())) throw toolRefusal('not_configured', 'Bing Webmaster Tools is not connected yet (search_console.bing_connect).')
          const site = (await viaBing(async () => (await d.bingClient()).userSites())).find((s) => s.siteUrl === i.siteUrl)
          if (!site) throw toolRefusal('invalid_input', `The Bing key does not see the site ${i.siteUrl} (search_console.bing_sites lists the ones it sees).`)
          if (!site.verified) throw toolRefusal('permission_denied', `${i.siteUrl} is not verified in Bing Webmaster Tools; Bing gives it no numbers.`)
          const p = await d.store.addProperty({ engine: 'bing', siteUrl: i.siteUrl, connectionId: connectionIdOf(ownerId, 'bing'), queryDimensions: { country: false, device: false } }, d.now())
          return { engine: p.engine, siteUrl: p.siteUrl, queryDimensions: p.queryDimensions, sync: 'queued' as const }
        }
        if (!(await d.oauth.grant(ownerId, 'google')))
          throw toolRefusal('not_configured', 'You have not signed in with Google for Search Console yet (search_console.connect).')
        const site = (await d.clientForOwner(ownerId).listSites()).find((s) => s.siteUrl === i.siteUrl)
        if (!site) throw toolRefusal('invalid_input', `Your Google account does not see the Search Console property ${i.siteUrl} (search_console.sites lists the ones it sees).`)
        if (site.permissionLevel === UNVERIFIED)
          throw toolRefusal('permission_denied', `Your Google account is not a verified user of ${i.siteUrl}; Google gives it no numbers.`)
        const p = await d.store.addProperty({ engine: 'google', siteUrl: i.siteUrl, connectionId: connectionIdOf(ownerId), queryDimensions: { country: i.country, device: i.device } }, d.now())
        return { engine: p.engine, siteUrl: p.siteUrl, queryDimensions: p.queryDimensions, sync: 'queued' as const }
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
        const mine = (await d.store.properties())
          .filter((p) => p.engine === 'google' && connectionOf(p.connectionId).ownerId === ownerId)
          .map((p) => p.siteUrl)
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
        if (i.siteUrl !== undefined) targets = [await propertyOf(d, i.siteUrl, i.engine)]
        else {
          targets = (await d.store.properties()).filter((p) => i.engine === undefined || p.engine === i.engine)
          if (targets.length === 0) throw toolRefusal('not_configured', `No ${i.engine ?? 'search'} property is added yet.`)
        }
        const at = d.now()
        const results = []
        for (const p of targets) {
          await d.store.requestSync(p.id, at)
          const running = p.lastSync?.status === 'running' && at.getTime() - p.lastSync.startedAt.getTime() < SYNC_STALE_MS
          results.push({ engine: p.engine, siteUrl: p.siteUrl, status: running ? ('running' as const) : ('queued' as const) })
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
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const range = rangeOf(d, i)
        const rows = ranked(await d.store.querySums(p.id, range, i.page !== undefined ? { page: i.page } : undefined)).slice(0, i.limit)
        return { engine: p.engine, siteUrl: p.siteUrl, range, page: i.page ?? null, queries: withMetrics('query', rows) }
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
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const range = rangeOf(d, i)
        const rows = ranked(await d.store.pageSums(p.id, range)).slice(0, i.limit)
        return { engine: p.engine, siteUrl: p.siteUrl, range, pages: withMetrics('page', rows) }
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
        const p = await propertyOf(d, i.siteUrl, i.engine)
        if (!(await d.store.pages(p.id)).some((x) => x.url === i.page))
          throw toolRefusal('data_not_found', `Google has reported nothing for ${i.page} on ${p.siteUrl} (in the days stored so far).`)
        const range = rangeOf(d, i)
        const [totalRows, series, queries] = await Promise.all([
          d.store.pageSums(p.id, range, { page: i.page }),
          d.store.pageSeries(p.id, i.page, range),
          d.store.querySums(p.id, range, { page: i.page }),
        ])
        const totals = finalize(totalRows[0] ?? { clicks: 0, impressions: 0, positionWeight: 0 })
        const queryClicks = queries.reduce((s, q) => s + q.clicks, 0)
        return {
          engine: p.engine,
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
        if ((i.before === undefined) !== (i.after === undefined)) throw toolRefusal('invalid_input', 'Give both before and after, or neither (then the last `days` days against the days before).')
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const after = i.after ? rangeOf(d, { ...i.after, days: 1 }) : rangeOf(d, { days: i.days })
        const before = i.before ? rangeOf(d, { ...i.before, days: 1 }) : { from: addDays(after.from, -i.days), to: addDays(after.from, -1) }
        const sums = i.by === 'query' ? d.store.querySums.bind(d.store) : d.store.pageSums.bind(d.store)
        const [b, a] = await Promise.all([sums(p.id, before), sums(p.id, after)])
        return { engine: p.engine, siteUrl: p.siteUrl, by: i.by, before, after, ...changesBetween(b, a, i.limit) }
      },
    },
    {
      name: 'search_console.keyword_plan',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'What to change on the website to rank better for ONE keyword. Reads the keyword’s stored numbers per page and week (default the last 90 complete days, leaving out the days Google still revises), the site’s own CTR per position and our pages’ titles, headings, text and existing content links (the site’s last reading); the decision model says what the search wants, which pages answer it and whether two competing pages are redundant. Then the move: improve the best-placed page that answers it; add the missing section to a page that partly answers and is already shown (≤ position 20); or a new page under its closest related page; not_worth_it when the search is for another website or the page is top 3 with a normal CTR. Levers: title + description (only when the CTR is clearly below what the position gives, 95 % bound, enough data, never for brand searches), content sections, internal links from up to 5 related pages that do not link to it yet, consolidate (merge a redundant page with a 301, or separate distinct ones — only when both hold ≥20 % of the keyword and really compete). The wording is written for each. Says when to judge the change again and warns about known faults in Google’s data. Refused while the site has never been read (search_console.crawl_site). Changes nothing: apply with website.update_page / website.create_page. Costs up to ~40 decisions (fractions of a cent) and one model call.',
      auditClass: 'read',
      inputSchema: keywordPlanInput,
      outputSchema: keywordPlanOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = keywordPlanInput.parse(input)
        const d = await deps()
        const p = await propertyOf(d, i.siteUrl, i.engine)
        // Google still revises its newest days (REPULL_DAYS): a default range ends before them.
        const range = i.from !== undefined || i.to !== undefined ? rangeOf(d, i) : (() => {
          const to = addDays(lastCompleteDay(d.now()), -REPULL_DAYS)
          return { from: addDays(to, -(i.days - 1)), to }
        })()
        // No plan without the pages' content: a site never read is refused (readSite), as the other site tools do.
        const { pages } = await readSite(d, p)
        const site = fromSiteInventory(pages, await d.site.links(p.id))
        if (!site) throw new Error(`search_console.keyword_plan: the reading of ${p.siteUrl} has no pages`)
        const plan = await keywordPlan({ store: d.store, ...d.keywordPlanFor(ctx), site: async () => site }, p, range, i.keyword)
        return { engine: p.engine, siteUrl: p.siteUrl, ...plan }
      },
    },
    {
      name: 'search_console.bing_connect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Connect the company’s Bing Webmaster Tools with an API key (Bing Webmaster Tools → Settings → API access): the key is checked with Bing first (a key Bing refuses is refused here), then stored sealed (never in plaintext; replaces an earlier key). Returns the sites the key sees, whether each is verified and already added. Then add one with search_console.add_property (engine bing).',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: () => 'Connected Bing Webmaster Tools',
      inputSchema: bingConnectInput,
      outputSchema: z.object({ connected: z.literal(true), sites: z.array(bingSite) }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = bingConnectInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const sites = await viaBing(() => d.bingClientWithKey(i.apiKey).userSites())
        await d.store.setBingConnection({ apiKeySealed: await d.sealBingKey(i.apiKey), connectedBy: by, connectedAt: d.now() })
        const added = new Set((await d.store.properties()).filter((p) => p.engine === 'bing').map((p) => p.siteUrl))
        return { connected: true as const, sites: bingSitesOut(sites, added) }
      },
    },
    {
      name: 'search_console.bing_sites',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The sites the company’s Bing key sees in Bing Webmaster Tools (asks Bing), whether each is verified (only a verified one can be added) and whether it is already added here. Needs search_console.bing_connect first.',
      auditClass: 'read',
      inputSchema: none,
      outputSchema: z.object({ sites: z.array(bingSite) }),
      permission: ADMIN,
      handler: async (_ctx, input) => {
        none.parse(input)
        const d = await deps()
        if (!(await d.store.bingConnection())) throw toolRefusal('not_configured', 'Bing Webmaster Tools is not connected yet (search_console.bing_connect).')
        const sites = await viaBing(async () => (await d.bingClient()).userSites())
        const added = new Set((await d.store.properties()).filter((p) => p.engine === 'bing').map((p) => p.siteUrl))
        return { sites: bingSitesOut(sites, added) }
      },
    },
    {
      name: 'search_console.bing_disconnect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Remove the company’s Bing API key: the sealed key is deleted. The numbers already stored stay; the Bing properties (listed in the result) stop syncing until someone connects Bing again.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Disconnected Bing Webmaster Tools',
      inputSchema: none,
      outputSchema: disconnectOutput,
      permission: ADMIN,
      handler: async (_ctx, input) => {
        none.parse(input)
        const d = await deps()
        const disconnected = await d.store.deleteBingConnection()
        const properties = (await d.store.properties()).filter((p) => p.engine === 'bing').map((p) => p.siteUrl)
        return { disconnected, properties }
      },
    },
    {
      name: 'search_console.crawl_site',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Read the property’s website into the site inventory, in the background within about a minute (never on a schedule): every page the site’s sitemaps list (robots.txt Sitemap: lines, else /sitemap.xml) plus every URL Google reported, each fetched once (redirects followed). Per page it keeps the title, meta description, canonical, noindex, language, H1, H2s, main text and word count, and every internal link with its anchor text. The reading replaces the last one; a failed one keeps the last. Follow it with search_console.status (site.lastCrawl), then search_console.site_pages. Per property: queued, or running (a reading is under way).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { siteUrl?: string }) => `Asked to read the website${input.siteUrl ? ` of ${input.siteUrl}` : ''}`,
      inputSchema: crawlSiteInput,
      outputSchema: crawlSiteOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = crawlSiteInput.parse(input)
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const at = d.now()
        const before = await d.site.crawl(p.id)
        await d.site.requestCrawl(p.id, at)
        const running = before.last?.status === 'running' && at.getTime() - before.last.startedAt.getTime() < CRAWL_STALE_MS
        return { engine: p.engine, siteUrl: p.siteUrl, status: running ? ('running' as const) : ('queued' as const) }
      },
    },
    {
      name: 'search_console.site_pages',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The site inventory (from the last search_console.crawl_site): every page URL with what is on it — title, meta description, H1, H2s, word count, language, canonical, noindex, whether Google may show it (indexable), whether the sitemap lists it and Google reported it, the internal links to it from other pages (in the content / in nav, header or footer; 0 + 0 = an orphan page) and when it was read. `page` = the page the URL stands for (its canonical): two URLs with one canonical are one page. The main text is in search_console.site_page.',
      auditClass: 'read',
      inputSchema: sitePagesInput,
      outputSchema: sitePagesOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = sitePagesInput.parse(input)
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const { readAt, pages } = await readSite(d, p)
        const links = await d.site.links(p.id)
        return {
          engine: p.engine,
          siteUrl: p.siteUrl,
          readAt: readAt.toISOString(),
          pages: pages.filter((x) => !i.indexableOnly || indexable(x)).map((x) => sitePageOut(x, links)),
        }
      },
    },
    {
      name: 'search_console.site_page',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'One page of the site inventory: everything search_console.site_pages shows plus its main text (main/article, without nav, header, footer), the internal links on it (linksOut) and the links to it from other pages (linksIn), each with its anchor text, nofollow and whether it sits in nav/header/footer.',
      auditClass: 'read',
      inputSchema: sitePageInput,
      outputSchema: sitePageOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const d = await deps()
        const i = sitePageInput.parse(input)
        const p = await propertyOf(d, i.siteUrl, i.engine)
        await readSite(d, p)
        const page = await d.site.page(p.id, i.url)
        if (!page) throw toolRefusal('data_not_found', `${i.url} is not in the site inventory of ${p.siteUrl} (search_console.site_pages lists it).`)
        const links = await d.site.links(p.id)
        const here = new Set([page.url, page.finalUrl].filter((u): u is string => u !== null))
        return {
          engine: p.engine,
          siteUrl: p.siteUrl,
          page: { ...sitePageOut(page, links), mainText: page.mainText },
          linksOut: links.filter((l) => l.fromUrl === page.url),
          linksIn: links.filter((l) => here.has(l.toUrl) && !here.has(l.fromUrl)),
        }
      },
    },
    {
      name: 'search_console.suggest_subpages',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Which new subpages the site’s search queries call for, on demand (never on the daily sync). Needs the site read first (search_console.crawl_site): the judgement reads what is on the pages. Takes the queries with most impressions in the range (default: the last 90 days, the 20 queries shown at least 10 times) and asks the decision model (Jev, no LLM) per query — showing it the pages Google sent the query to (title, headings, opening text, what else they are found for) and the site’s other pages — does a page the site has answer it, does it need a page of its own, or is it no topic for a page (the company’s name, navigational, too vague, unrelated)? The ones needing a page are grouped by Jev (would one page answer both searches? it also sees which pages Google shows for both). URLs are merged per canonical page. Per suggestion: a proposed path (the page its queries land on most + the main query as a slug; a starting point to rename), that parent page, the queries with clicks, impressions, CTR and position, and their totals. Also lists the queries already answered (and where they land), the ones that are no topic, and any Jev left undecided. Creates nothing; costs one Jev call per query plus one per group while grouping.',
      auditClass: 'mutate',
      activity: (_input: unknown, output: unknown) => {
        const n = (output as { suggestions?: unknown[] } | undefined)?.suggestions?.length ?? 0
        return `Looked for subpages the search queries call for: ${n} suggestion${n === 1 ? '' : 's'}`
      },
      inputSchema: suggestSubpagesInput,
      outputSchema: suggestSubpagesOutput,
      permission: ROLES,
      handler: async (ctx, input) => {
        const d = await deps()
        const i = suggestSubpagesInput.parse(input)
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const range = rangeOf(d, i)
        const site = await readSite(d, p)
        const requestedBy = ctx.principal.id
        const found = await suggestSubpages(d.store, p, site.pages, range, { limit: i.limit, minImpressions: i.minImpressions }, <I, C extends string>(kind: DecisionKindSpec<I, C>, x: I) => d.decide(kind, x, { requestedBy }))
        return { engine: p.engine, siteUrl: p.siteUrl, range, siteReadAt: site.readAt.toISOString(), ...found }
      },
    },
  ]
}
