import type { SearchConsoleProperty, SearchConsoleStore } from '../types'
import { pooled } from '../pool'
import { readHtml, readSitemap, robotsSitemaps, sameSiteUrl, siteHost } from './html'
import {
  CRAWL_CONCURRENCY,
  CRAWL_TIMEOUT_MS,
  CRAWL_USER_AGENT,
  MAX_HTML_BYTES,
  MAX_SITE_PAGES,
  type SiteLink,
  type SitePage,
  type SiteStore,
} from './types'

/**
 * One reading of a property's site (search_console.crawl_site asks; the module's background tick
 * runs runDueCrawls). Which URLs: the sitemaps robots.txt names (else /sitemap.xml; a missing
 * /sitemap.xml is no sitemap, a named one that fails is a failed reading), indexes followed, plus
 * every URL Google reported for the property. Each URL is fetched once (redirects followed) and
 * read (site/html.ts). The reading replaces the last one as a whole; a failure keeps the last.
 */

export type CrawlDeps = {
  now: () => Date
  store: Pick<SearchConsoleStore, 'property' | 'pages'>
  site: SiteStore
  fetch: typeof fetch
}

/** Sitemaps read per reading at most (an index pointing at more fails loud). */
const MAX_SITEMAPS = 50

/** Where a property's site lives: `sc-domain:k.de` → https://k.de/, a URL-prefix property as it is. */
export function siteRootOf(siteUrl: string): URL {
  if (siteUrl.startsWith('sc-domain:')) return new URL(`https://${siteUrl.slice('sc-domain:'.length)}/`)
  return new URL(siteUrl)
}

async function get(d: CrawlDeps, url: string, accept: string): Promise<Response> {
  return d.fetch(url, { redirect: 'follow', headers: { 'user-agent': CRAWL_USER_AGENT, accept }, signal: AbortSignal.timeout(CRAWL_TIMEOUT_MS) })
}

/** The body as text, at most MAX_HTML_BYTES (cut there). */
async function textOf(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < MAX_HTML_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  await reader.cancel().catch(() => {})
  const all = new Uint8Array(Math.min(size, MAX_HTML_BYTES))
  let at = 0
  for (const c of chunks) {
    const part = c.subarray(0, all.length - at)
    all.set(part, at)
    at += part.length
    if (at >= all.length) break
  }
  return new TextDecoder().decode(all)
}

/** Every page URL the site's sitemaps list (same site only). */
async function sitemapUrls(d: CrawlDeps, root: URL, host: string): Promise<string[]> {
  const robots = await get(d, new URL('/robots.txt', root).toString(), 'text/plain')
  const named = robots.ok ? robotsSitemaps(await textOf(robots)) : []
  const queue = named.length > 0 ? named : [new URL('/sitemap.xml', root).toString()]
  const optional = named.length === 0
  const seen = new Set<string>()
  const pages: string[] = []
  while (queue.length > 0) {
    const url = queue.shift()!
    if (seen.has(url)) continue
    seen.add(url)
    if (seen.size > MAX_SITEMAPS) throw new Error(`the site lists more than ${MAX_SITEMAPS} sitemaps`)
    const res = await get(d, url, 'application/xml, text/xml')
    if (!res.ok) {
      if (optional && res.status === 404 && seen.size === 1) return [] // no robots.txt Sitemap: line and no /sitemap.xml: the site has no sitemap
      throw new Error(`${url}: HTTP ${res.status}`)
    }
    let read: ReturnType<typeof readSitemap>
    try {
      read = readSitemap(await textOf(res))
    } catch (err) {
      throw new Error(`${url}: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (read.kind === 'sitemapindex') queue.push(...read.locs)
    else for (const loc of read.locs) {
      const u = sameSiteUrl(loc, url, host)
      if (u) pages.push(u)
    }
  }
  return pages
}

async function readPage(d: CrawlDeps, url: string, inSitemap: boolean, inSearch: boolean): Promise<{ page: SitePage; links: SiteLink[] }> {
  const empty = { canonical: null, noindex: false, lang: null, title: null, metaDescription: null, h1: null, h2s: [], mainText: '', wordCount: 0 }
  const base = { url, inSitemap, inSearch }
  let res: Response
  try {
    res = await get(d, url, 'text/html')
  } catch (err) {
    return { page: { ...base, ...empty, finalUrl: null, statusCode: null, contentType: null, error: err instanceof Error ? err.message : String(err), fetchedAt: d.now() }, links: [] }
  }
  const finalUrl = res.url || url
  const contentType = res.headers.get('content-type')
  const head = { ...base, finalUrl, statusCode: res.status, contentType, fetchedAt: d.now() }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    return { page: { ...head, ...empty, error: `HTTP ${res.status}` }, links: [] }
  }
  if (!(contentType ?? '').toLowerCase().includes('text/html')) {
    await res.body?.cancel().catch(() => {})
    return { page: { ...head, ...empty, error: `not HTML (${contentType ?? 'no content type'})` }, links: [] }
  }
  const read = readHtml(await textOf(res), { url: finalUrl, xRobotsTag: res.headers.get('x-robots-tag') })
  const { links, ...fields } = read
  return { page: { ...head, ...fields, error: null }, links: links.map((l) => ({ fromUrl: url, ...l })) }
}

/** Reads the property's whole site now (the caller holds the reading: beginCrawl). */
export async function crawlSite(d: CrawlDeps, property: Pick<SearchConsoleProperty, 'id' | 'siteUrl'>): Promise<{ pages: SitePage[]; links: SiteLink[] }> {
  const root = siteRootOf(property.siteUrl)
  const host = siteHost(root.hostname)
  const listed = await sitemapUrls(d, root, host)
  const reported = (await d.store.pages(property.id)).map((p) => sameSiteUrl(p.url, root.toString(), host)).filter((u): u is string => u !== null)
  const inSitemap = new Set(listed)
  const inSearch = new Set(reported)
  const urls = [...new Set([...listed, ...reported])].sort()
  if (urls.length === 0) throw new Error(`${root.origin} has no sitemap and Google reported no page of it yet: nothing to read`)
  if (urls.length > MAX_SITE_PAGES) throw new Error(`${root.origin} lists ${urls.length} pages; a reading takes at most ${MAX_SITE_PAGES}`)
  const read = await pooled(urls, CRAWL_CONCURRENCY, (u) => readPage(d, u, inSitemap.has(u), inSearch.has(u)))
  return { pages: read.map((r) => r.page), links: read.flatMap((r) => r.links) }
}

export type CrawlOutcome = { propertyId: string; status: 'read'; pages: number } | { propertyId: string; status: 'failed'; error: string } | { propertyId: string; status: 'busy' }

/** Every asked-for reading, one after the other (the module tick). A failure is recorded on its property and the next one runs. */
export async function runDueCrawls(d: CrawlDeps): Promise<CrawlOutcome[]> {
  const out: CrawlOutcome[] = []
  for (const id of await d.site.dueCrawls(d.now())) {
    if (!(await d.site.beginCrawl(id, d.now()))) {
      out.push({ propertyId: id, status: 'busy' })
      continue
    }
    try {
      const property = await d.store.property(id)
      if (!property) throw new Error(`no property ${id}`)
      const { pages, links } = await crawlSite(d, property)
      await d.site.finishCrawl(id, pages, links, d.now())
      out.push({ propertyId: id, status: 'read', pages: pages.length })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      await d.site.failCrawl(id, error, d.now())
      out.push({ propertyId: id, status: 'failed', error })
    }
  }
  return out
}
