/**
 * The site inventory (plan/phase-seo-modules.md §2.3): what is on the site's pages, read from the live
 * site, so the SEO tools (search_console.suggest_subpages, search_console.keyword_plan) judge coverage
 * from content and not only from URLs. Practitioners start the same way (a crawl joined with Search
 * Console: Screaming Frog, Sitebulb, Ahrefs Site Audit).
 *
 * Which URLs: the site's sitemap (robots.txt `Sitemap:` lines, else /sitemap.xml; sitemap indexes
 * followed) plus every URL Google reported for the property. Read on request only
 * (search_console.crawl_site → the background tick), never on a schedule.
 *
 * Shape (AGENTS.md "decision shape picks the engine"): reading HTML is structure, no model.
 */

export type CrawlStatus = 'running' | 'ok' | 'failed'

export type SiteCrawl = {
  propertyId: string
  requestedAt: Date | null
  last: { status: CrawlStatus; startedAt: Date; finishedAt: Date | null; error: string | null } | null
}

export type SitePage = {
  /** As listed (sitemap) or reported (Google). */
  url: string
  /** Where fetching ended after redirects; null when it could not be fetched. */
  finalUrl: string | null
  statusCode: number | null
  contentType: string | null
  /** <link rel="canonical">, absolute; null when none. */
  canonical: string | null
  noindex: boolean
  lang: string | null
  title: string | null
  metaDescription: string | null
  h1: string | null
  h2s: string[]
  /** Readable text (main/article when present; never nav, header, footer, scripts). */
  mainText: string
  wordCount: number
  inSitemap: boolean
  /** Google reported it. */
  inSearch: boolean
  /** Why it was not read; null when read. */
  error: string | null
  fetchedAt: Date
}

export type SiteLink = {
  fromUrl: string
  /** Absolute, without #fragment. */
  toUrl: string
  anchor: string
  nofollow: boolean
  /** In nav/header/footer (site chrome) rather than the page's own content. */
  inChrome: boolean
}

/** The URL a page stands for: its canonical, else where it ended up, else as listed. Two URLs with one canonical are one page. */
export const pageKey = (p: Pick<SitePage, 'url' | 'finalUrl' | 'canonical'>): string => p.canonical ?? p.finalUrl ?? p.url

/** A page Google may show: read, HTML, 2xx, not noindex, and its own canonical (or none). */
export const indexable = (p: SitePage): boolean =>
  p.error === null && p.statusCode !== null && p.statusCode >= 200 && p.statusCode < 300 && !p.noindex && (p.canonical === null || p.canonical === (p.finalUrl ?? p.url))

export type SiteStore = {
  crawl(propertyId: string): Promise<SiteCrawl>
  /** Asks for a reading (search_console.crawl_site); an earlier open request is kept. */
  requestCrawl(propertyId: string, at: Date): Promise<void>
  /** Properties with an open request whose reading is not running (or ran stale), oldest request first. */
  dueCrawls(at: Date): Promise<string[]>
  /** Marks the reading running and clears the request; false when another one holds it (running, not stale). */
  beginCrawl(propertyId: string, at: Date): Promise<boolean>
  /** Replaces the property's pages and links with these, in one transaction, and marks the reading ok. */
  finishCrawl(propertyId: string, pages: SitePage[], links: SiteLink[], at: Date): Promise<void>
  failCrawl(propertyId: string, error: string, at: Date): Promise<void>
  /** Every page of the last reading, by URL (code-point order). */
  pages(propertyId: string): Promise<SitePage[]>
  page(propertyId: string, url: string): Promise<SitePage | null>
  /** Links of the last reading; `from` / `to` narrow to one page's outgoing / incoming ones. */
  links(propertyId: string, filter?: { from?: string; to?: string }): Promise<SiteLink[]>
}

/** A reading marked running for longer than this is taken to have died. */
export const CRAWL_STALE_MS = 60 * 60 * 1000
/** At most this many URLs per reading; a site with more fails loud (a bigger site needs paging first). */
export const MAX_SITE_PAGES = 1000
/** Pages fetched at once. */
export const CRAWL_CONCURRENCY = 4
/** Per request. */
export const CRAWL_TIMEOUT_MS = 20_000
/** Bytes of HTML read per page at most (bigger pages are cut there). */
export const MAX_HTML_BYTES = 3_000_000
/** Sent as User-Agent: names the tool, never the company or a person. */
export const CRAWL_USER_AGENT = 'eigenEnterprise-SEO/1.0 (site inventory; +https://eigenenterprise.app)'
