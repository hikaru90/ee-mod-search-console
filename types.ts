/**
 * The Search Console module (plan/phase-seo-modules.md §2): the company's own numbers from Google
 * Search Console — clicks, impressions, CTR and average position per page, query and day — kept in
 * the module's own tables, so our history grows past Google's 16 months.
 *
 * Shape (AGENTS.md "decision shape picks the engine"): no model anywhere. Fetching, storing and the
 * maths (sums, CTR, impressions-weighted position, period changes) are structure, done by code.
 *
 * Stored vs computed:
 *  - clicks, impressions and Google's average position per row are stored;
 *  - CTR is always computed as clicks / impressions of the combined rows (an average of CTRs is wrong);
 *  - positions combine weighted by impressions: Σ(position × impressions) / Σ impressions.
 *
 * Page totals and query rows are stored separately: Google hides rare ("anonymized") queries, so the
 * query rows of a page never add up to the page's total. Page totals come from the page,date
 * request, never from summing query rows.
 */

export const SEARCH_CONSOLE_MODULE_ID = 'search-console'
/** Tool names use an underscore namespace (a tool namespace has no hyphen; manifest.toolNamespaces). */
export const SEARCH_CONSOLE_NAMESPACE = 'search_console'

export const SEARCH_CONSOLE_TOOL_NAMES = [
  'search_console.status',
  'search_console.connect',
  'search_console.sites',
  'search_console.add_property',
  'search_console.disconnect',
  'search_console.sync_now',
  'search_console.top_queries',
  'search_console.top_pages',
  'search_console.page_report',
  'search_console.changes',
  'search_console.keyword_plan',
  'search_console.bing_connect',
  'search_console.bing_sites',
  'search_console.bing_disconnect',
  'search_console.crawl_site',
  'search_console.site_pages',
  'search_console.site_page',
  'search_console.suggest_subpages',
  // "Plan for a keyword" (plans/): the stored job, Apply / Undo through the Website module's source tools.
  'search_console.plan_start',
  'search_console.plan_list',
  'search_console.plan_get',
  'search_console.plan_apply',
  'search_console.plan_undo',
  'search_console.site_source',
] as const

/** The search engines a property reads from: Google Search Console or Bing Webmaster Tools. */
export const SEARCH_ENGINES = ['google', 'bing'] as const
export type SearchEngine = (typeof SEARCH_ENGINES)[number]

/** The name of the Bing Webmaster API key in the module's sealed secrets (ctx.secrets). */
export const BING_API_KEY_SECRET = 'bing-api-key'
/** Bing keeps about 6 months; every Bing sync pulls all of it (Bing answers whole history per call). */
export const BING_HISTORY_MONTHS = 6

/** The module's page (the numbers). */
export const SEARCH_CONSOLE_PAGE = '/m/search-console'
/** Its settings (connections and properties): where the Google sign-in sends the person back to, to pick the property. */
export const SEARCH_CONSOLE_SETTINGS_PAGE = '/m/search-console/settings'

/** The read-only scope the company's Google sign-in grants (plan §1). */
export const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

/** Google keeps 16 months of Search Console data; the first sync pulls all of it. */
export const BACKFILL_MONTHS = 16
/** Google still changes the newest days: every run re-pulls this many days ending yesterday. */
export const REPULL_DAYS = 3
/** Days per Google Search Analytics range request (matches the default 28-day view; bisected if a chunk hits ROW_LIMIT). */
export const SYNC_CHUNK_DAYS = 28
/** Google's maximum rows per searchAnalytics.query page. */
export const ROW_LIMIT = 25_000
/** Search Console reports days in Pacific time; "yesterday" is Google's yesterday. */
export const GOOGLE_DAY_TIME_ZONE = 'America/Los_Angeles'
/** A sync marked running for longer than this is taken to have died (its process ended mid-run). */
export const SYNC_STALE_MS = 2 * 60 * 60 * 1000
/** How often the module's background tick looks for due syncs (sync_now's request, the daily run). */
export const SYNC_TICK_MS = 60_000

/** YYYY-MM-DD. */
export type Day = string

export type DayRange = { from: Day; to: Day }

/** Which optional dimensions the query rows of a property are pulled with (each multiplies the rows). */
export type QueryDimensions = { country: boolean; device: boolean }

export type SyncStatus = 'running' | 'ok' | 'failed'

export type SearchConsoleProperty = {
  id: string
  /** Which engine the numbers come from. Google rows are daily; Bing rows sit on the day Bing reports (coarser buckets, never split). */
  engine: SearchEngine
  /** As Search Console names it: `sc-domain:example.com` or `https://example.com/`. */
  siteUrl: string
  /** What this property reads through: `google:<owner id>` (host OAuth grant) or `bing:<admin id>` (the company's Bing key; connection.ts). */
  connectionId: string
  queryDimensions: QueryDimensions
  /** The earliest and latest day stored (null before the first day landed). */
  syncedFrom: Day | null
  syncedThrough: Day | null
  /** search_console.sync_now asked for a sync at this time; the background tick runs it (null: nothing asked). */
  syncRequestedAt: Date | null
  lastSync: { status: SyncStatus; startedAt: Date; finishedAt: Date | null; error: string | null } | null
  createdAt: Date
}

/** One page's total for one day (dimensions page,date). */
export type PageDayRow = { day: Day; page: string; clicks: number; impressions: number; position: number }

/** One query on one page for one day (dimensions page,query,date[,country][,device]). */
export type QueryDayRow = {
  day: Day
  page: string
  query: string
  /** ISO 3166-1 alpha-3 as Google returns it (`deu`); null when not pulled by country. */
  country: string | null
  /** DESKTOP | MOBILE | TABLET as Google returns it; null when not pulled by device. */
  device: string | null
  clicks: number
  impressions: number
  position: number
}

/**
 * Sums of many rows, combinable by adding: `positionWeight` is Σ(position × impressions), so the
 * combined average position is positionWeight / impressions (metrics.ts).
 */
export type Sums = { clicks: number; impressions: number; positionWeight: number }

export type KeyedSums = Sums & { key: string }

/** One query's sums on one day. */
export type QueryDaySums = Sums & { query: string; day: Day }

export type PageRecord = {
  url: string
  /** Day this URL first appeared in Google's data for the property. */
  firstSeen: Day
  /** The Website module's page id when the URL is one of our pages (linked through Website tools; not yet). */
  websitePageId: string | null
}

export type AddPropertyInput = { engine: SearchEngine; siteUrl: string; connectionId: string; queryDimensions: QueryDimensions }

/**
 * The module's storage. The Postgres implementation (db-store.ts over the module's own schema
 * `mod_search_console`, migrations/0001_init.sql) and the in-memory one (memory-store.ts, specs)
 * share these semantics; store-contract.ts holds the spec both pass.
 */
export type SearchConsoleStore = {
  /** Every property, by siteUrl (code-point order). */
  properties(): Promise<SearchConsoleProperty[]>
  property(id: string): Promise<SearchConsoleProperty | null>
  /** Fails loud when the site is already added (for any engine, until the old site_url unique constraint is dropped; migrations/0002). */
  addProperty(input: AddPropertyInput, at: Date): Promise<SearchConsoleProperty>
  /** Asks for a sync (search_console.sync_now); an earlier open request is kept. Fails loud on an unknown id. */
  requestSync(propertyId: string, at: Date): Promise<void>
  /**
   * Marks the property's sync running and clears its sync request. false when another sync holds it
   * (running and started less than SYNC_STALE_MS ago; the request then stays); a stale running sync
   * is taken over.
   */
  beginSync(propertyId: string, at: Date): Promise<boolean>
  /**
   * Replaces everything stored for (property, day) with these rows, in one transaction: page totals
   * and query rows both. Every URL is added to `page` (firstSeen = the earliest day it appeared).
   * Widens syncedFrom/syncedThrough to include `day`.
   */
  replaceDay(propertyId: string, day: Day, pages: PageDayRow[], queries: QueryDayRow[]): Promise<void>
  finishSync(propertyId: string, outcome: { status: 'ok' } | { status: 'failed'; error: string }, at: Date): Promise<void>
  /** Page totals summed per page over the range (from daily_page). `page` narrows to one URL. */
  pageSums(propertyId: string, range: DayRange, filter?: { page?: string }): Promise<KeyedSums[]>
  /** One page's totals per day over the range, ascending (key = the day). Days without data are absent. */
  pageSeries(propertyId: string, page: string, range: DayRange): Promise<KeyedSums[]>
  /** Query rows summed per query over the range, across pages, countries and devices (from daily_query). */
  querySums(propertyId: string, range: DayRange, filter?: { page?: string }): Promise<KeyedSums[]>
  /** One query's rows summed per page over the range, across countries and devices (from daily_query; the query compared exactly). */
  queryPageSums(propertyId: string, range: DayRange, query: string): Promise<KeyedSums[]>
  /**
   * These queries' rows summed per query and day over the range, across pages, countries and devices
   * (from daily_query; each query compared exactly), by query (code-point order) then day. Days without
   * data are absent. The target keywords' progress (dataforseo/progress.ts) reads it.
   */
  querySeries(propertyId: string, queries: string[], range: DayRange): Promise<QueryDaySums[]>
  /** Every URL known for the property, by URL (code-point order). */
  pages(propertyId: string): Promise<PageRecord[]>
  /** The company's Bing Webmaster connection (one per company), the API key still sealed; null when none. */
  bingConnection(): Promise<BingConnection | null>
  /** Stores (replaces) the company's Bing connection. */
  setBingConnection(c: BingConnection): Promise<void>
  /** Deletes it; false when there was none. The numbers stay. */
  deleteBingConnection(): Promise<boolean>
}

/** The company's Bing Webmaster API key, sealed by the host (ctx.secrets), and who connected it when. */
export type BingConnection = { apiKeySealed: string; connectedBy: string; connectedAt: Date }
