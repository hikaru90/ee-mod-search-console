import type postgres from 'postgres'
import { CRAWL_STALE_MS, type CrawlStatus, type SiteCrawl, type SiteLink, type SitePage, type SiteStore } from './types'

/**
 * The SiteStore over the module's own tables (migrations/0003_site.sql) on the module role's
 * connection (search_path = mod_search_console). Semantics: site/types.ts; spec: site/store-contract.ts.
 */

type CrawlRow = { property_id: string; requested_at: Date | null; status: CrawlStatus | null; started_at: Date | null; finished_at: Date | null; error: string | null }
type PageRow = {
  url: string
  final_url: string | null
  status_code: number | null
  content_type: string | null
  canonical: string | null
  noindex: boolean
  lang: string | null
  title: string | null
  meta_description: string | null
  h1: string | null
  h2s: string[]
  main_text: string
  word_count: number
  in_sitemap: boolean
  in_search: boolean
  error: string | null
  fetched_at: Date
}
type LinkRow = { from_url: string; to_url: string; anchor: string; nofollow: boolean; in_chrome: boolean }

const toPage = (r: PageRow): SitePage => ({
  url: r.url,
  finalUrl: r.final_url,
  statusCode: r.status_code,
  contentType: r.content_type,
  canonical: r.canonical,
  noindex: r.noindex,
  lang: r.lang,
  title: r.title,
  metaDescription: r.meta_description,
  h1: r.h1,
  h2s: r.h2s,
  mainText: r.main_text,
  wordCount: r.word_count,
  inSitemap: r.in_sitemap,
  inSearch: r.in_search,
  error: r.error,
  fetchedAt: r.fetched_at,
})
const toLink = (r: LinkRow): SiteLink => ({ fromUrl: r.from_url, toUrl: r.to_url, anchor: r.anchor, nofollow: r.nofollow, inChrome: r.in_chrome })

const PAGE_COLUMNS = `url, final_url, status_code, content_type, canonical, noindex, lang, title, meta_description, h1, h2s, main_text, word_count, in_sitemap, in_search, error, fetched_at`
/** Rows per INSERT (bound parameters stay well under Postgres' 65535). */
const CHUNK = 500

export class PgSiteStore implements SiteStore {
  constructor(private readonly sql: postgres.Sql) {}

  private async mustExist(q: postgres.Sql | postgres.TransactionSql, id: string): Promise<void> {
    const [row] = await q<{ id: string }[]>`SELECT id::text FROM property WHERE id = ${id}`
    if (!row) throw new Error(`search-console: no property ${id}`)
  }

  async crawl(propertyId: string): Promise<SiteCrawl> {
    await this.mustExist(this.sql, propertyId)
    const [r] = await this.sql<CrawlRow[]>`SELECT property_id::text, requested_at, status, started_at, finished_at, error FROM site_crawl WHERE property_id = ${propertyId}`
    if (!r) return { propertyId, requestedAt: null, last: null }
    return {
      propertyId,
      requestedAt: r.requested_at,
      last: r.status === null || r.started_at === null ? null : { status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error },
    }
  }

  async requestCrawl(propertyId: string, at: Date) {
    await this.mustExist(this.sql, propertyId)
    await this.sql`
      INSERT INTO site_crawl (property_id, requested_at) VALUES (${propertyId}, ${at})
      ON CONFLICT (property_id) DO UPDATE SET requested_at = COALESCE(site_crawl.requested_at, EXCLUDED.requested_at)`
  }

  async dueCrawls(at: Date) {
    const staleBefore = new Date(at.getTime() - CRAWL_STALE_MS)
    const rows = await this.sql<{ property_id: string }[]>`
      SELECT property_id::text FROM site_crawl
      WHERE requested_at IS NOT NULL AND NOT (status = 'running' AND started_at > ${staleBefore})
      ORDER BY requested_at, property_id`
    return rows.map((r) => r.property_id)
  }

  async beginCrawl(propertyId: string, at: Date) {
    await this.mustExist(this.sql, propertyId)
    const staleBefore = new Date(at.getTime() - CRAWL_STALE_MS)
    // One statement: two blue/green slots never read the same site at once.
    const rows = await this.sql`
      INSERT INTO site_crawl (property_id, requested_at, status, started_at, finished_at, error)
      VALUES (${propertyId}, NULL, 'running', ${at}, NULL, NULL)
      ON CONFLICT (property_id) DO UPDATE SET requested_at = NULL, status = 'running', started_at = ${at}, finished_at = NULL, error = NULL
      WHERE NOT (site_crawl.status = 'running' AND site_crawl.started_at > ${staleBefore})
      RETURNING property_id`
    return rows.length === 1
  }

  async finishCrawl(propertyId: string, pages: SitePage[], links: SiteLink[], at: Date) {
    await this.sql.begin(async (tx) => {
      await this.mustExist(tx, propertyId)
      await tx`DELETE FROM site_link WHERE property_id = ${propertyId}`
      await tx`DELETE FROM site_page WHERE property_id = ${propertyId}`
      for (let i = 0; i < pages.length; i += CHUNK) {
        const rows = pages.slice(i, i + CHUNK).map((p) => ({
          property_id: propertyId,
          url: p.url,
          final_url: p.finalUrl,
          status_code: p.statusCode,
          content_type: p.contentType,
          canonical: p.canonical,
          noindex: p.noindex,
          lang: p.lang,
          title: p.title,
          meta_description: p.metaDescription,
          h1: p.h1,
          h2s: tx.json(p.h2s),
          main_text: p.mainText,
          word_count: p.wordCount,
          in_sitemap: p.inSitemap,
          in_search: p.inSearch,
          error: p.error,
          fetched_at: p.fetchedAt,
        }))
        await tx`INSERT INTO site_page ${tx(rows)}`
      }
      for (let i = 0; i < links.length; i += CHUNK) {
        const rows = links.slice(i, i + CHUNK).map((l) => ({ property_id: propertyId, from_url: l.fromUrl, to_url: l.toUrl, anchor: l.anchor, nofollow: l.nofollow, in_chrome: l.inChrome }))
        await tx`INSERT INTO site_link ${tx(rows)}`
      }
      const done = await tx`UPDATE site_crawl SET status = 'ok', finished_at = ${at}, error = NULL WHERE property_id = ${propertyId} AND status IS NOT NULL RETURNING property_id`
      if (done.length !== 1) throw new Error(`search-console: no reading of ${propertyId} was begun`)
    })
  }

  async failCrawl(propertyId: string, error: string, at: Date) {
    const done = await this.sql`UPDATE site_crawl SET status = 'failed', finished_at = ${at}, error = ${error} WHERE property_id = ${propertyId} AND status IS NOT NULL RETURNING property_id`
    if (done.length !== 1) throw new Error(`search-console: no reading of ${propertyId} was begun`)
  }

  async pages(propertyId: string) {
    await this.mustExist(this.sql, propertyId)
    const rows = await this.sql.unsafe<PageRow[]>(`SELECT ${PAGE_COLUMNS} FROM site_page WHERE property_id = $1 ORDER BY url COLLATE "C"`, [propertyId])
    return rows.map(toPage)
  }

  async page(propertyId: string, url: string) {
    await this.mustExist(this.sql, propertyId)
    const [r] = await this.sql.unsafe<PageRow[]>(`SELECT ${PAGE_COLUMNS} FROM site_page WHERE property_id = $1 AND url = $2`, [propertyId, url])
    return r ? toPage(r) : null
  }

  async links(propertyId: string, filter?: { from?: string; to?: string }) {
    await this.mustExist(this.sql, propertyId)
    const from = filter?.from ?? null
    const to = filter?.to ?? null
    const rows = await this.sql<LinkRow[]>`
      SELECT from_url, to_url, anchor, nofollow, in_chrome FROM site_link
      WHERE property_id = ${propertyId} AND (${from}::text IS NULL OR from_url = ${from}) AND (${to}::text IS NULL OR to_url = ${to})
      ORDER BY id`
    return rows.map(toLink)
  }
}
