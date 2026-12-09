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
  'search_console.sync_now',
  'search_console.top_queries',
  'search_console.page_report',
  'search_console.changes',
] as const

/**
 * Declared, not built: search_console.connect waits on the host OAuth service (plan §2 "Google
 * sign-in", decision S5). It is not in the manifest's tools until it has a handler.
 */
export const SEARCH_CONSOLE_PENDING_TOOLS = ['search_console.connect'] as const

/** The read-only scope the company's Google sign-in grants (plan §1). */
export const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

/** Google keeps 16 months of Search Console data; the first sync pulls all of it. */
export const BACKFILL_MONTHS = 16
/** Google still changes the newest days: every run re-pulls this many days ending yesterday. */
export const REPULL_DAYS = 3
/** Google's maximum rows per searchAnalytics.query page. */
export const ROW_LIMIT = 25_000
/** Search Console reports days in Pacific time; "yesterday" is Google's yesterday. */
export const GOOGLE_DAY_TIME_ZONE = 'America/Los_Angeles'
/** A sync marked running for longer than this is taken to have died (its process ended mid-run). */
export const SYNC_STALE_MS = 2 * 60 * 60 * 1000

/** YYYY-MM-DD. */
export type Day = string

export type DayRange = { from: Day; to: Day }

/** Which optional dimensions the query rows of a property are pulled with (each multiplies the rows). */
export type QueryDimensions = { country: boolean; device: boolean }

export type SyncStatus = 'running' | 'ok' | 'failed'

export type SearchConsoleProperty = {
  id: string
  /** As Search Console names it: `sc-domain:example.com` or `https://example.com/`. */
  siteUrl: string
  /** The host OAuth service's connection this property reads through (opaque to the module). */
  connectionId: string
  queryDimensions: QueryDimensions
  /** The earliest and latest day stored (null before the first day landed). */
  syncedFrom: Day | null
  syncedThrough: Day | null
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

export type PageRecord = {
  url: string
  /** Day this URL first appeared in Google's data for the property. */
  firstSeen: Day
  /** The Website module's page id when the URL is one of our pages (linked through Website tools; not yet). */
  websitePageId: string | null
}

export type AddPropertyInput = { siteUrl: string; connectionId: string; queryDimensions: QueryDimensions }

/**
 * The module's storage. The Postgres implementation (the module's own schema, `mod_search_console`,
 * migrations/0001_init.sql) and the in-memory one (memory-store.ts, specs) share these semantics.
 */
export type SearchConsoleStore = {
  properties(): Promise<SearchConsoleProperty[]>
  property(id: string): Promise<SearchConsoleProperty | null>
  /** Fails loud when the site is already added. Used by search_console.connect (pending the OAuth service). */
  addProperty(input: AddPropertyInput, at: Date): Promise<SearchConsoleProperty>
  /**
   * Marks the property's sync running. false when another sync holds it (running and started less
   * than SYNC_STALE_MS ago); a stale running sync is taken over.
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
  pages(propertyId: string): Promise<PageRecord[]>
}
