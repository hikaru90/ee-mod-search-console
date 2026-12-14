import { describe, expect, it } from 'vitest'
import { InMemorySearchConsoleStore } from '../memory-store'
import { runDueCrawls, siteRootOf, type CrawlDeps } from './crawl'
import { InMemorySiteStore } from './memory-store'

const NOW = new Date('2026-12-14T10:00:00Z')

/** A fake site: path → [status, content type, body]; every request is kept. */
function fakeSite(routes: Record<string, [number, string, string]>) {
  const asked: string[] = []
  const f: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    asked.push(url)
    const r = routes[url]
    const res = r ? new Response(r[2], { status: r[0], headers: { 'content-type': r[1] } }) : new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } })
    Object.defineProperty(res, 'url', { value: url })
    return res
  }
  return { fetch: f, asked }
}

const html = (title: string, body: string) => `<html lang="en"><head><title>${title}</title></head><body><main>${body}</main></body></html>`

async function setup(routes: Record<string, [number, string, string]>, reported: string[] = []) {
  const store = new InMemorySearchConsoleStore()
  const p = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u-ada', queryDimensions: { country: false, device: false } }, NOW)
  if (reported.length)
    await store.replaceDay(p.id, '2026-12-13', reported.map((page) => ({ day: '2026-12-13', page, clicks: 1, impressions: 10, position: 5 })), [])
  const site = new InMemorySiteStore()
  const web = fakeSite(routes)
  const d: CrawlDeps = { now: () => NOW, store, site, fetch: web.fetch }
  return { d, site, p, web }
}

describe('site reading', () => {
  it('reads the sitemap robots.txt names plus every URL Google reported, and records pages and links', async () => {
    const { d, site, p } = await setup(
      {
        'https://k.de/robots.txt': [200, 'text/plain', 'User-agent: *\nSitemap: https://k.de/sitemap_index.xml'],
        'https://k.de/sitemap_index.xml': [200, 'application/xml', '<sitemapindex><sitemap><loc>https://k.de/pages.xml</loc></sitemap></sitemapindex>'],
        'https://k.de/pages.xml': [200, 'application/xml', '<urlset><url><loc>https://k.de/</loc></url><url><loc>https://k.de/seo</loc></url><url><loc>https://other.com/x</loc></url></urlset>'],
        'https://k.de/': [200, 'text/html; charset=utf-8', html('Home', '<h1>Kindred</h1><a href="/seo">SEO</a>')],
        'https://k.de/seo': [200, 'text/html', html('SEO', '<h1>SEO</h1><h2>Audit</h2><a href="/">Home</a>')],
        'https://k.de/old.pdf': [200, 'application/pdf', '%PDF'],
      },
      ['https://k.de/seo', 'https://k.de/old.pdf', 'https://k.de/gone'],
    )
    await site.requestCrawl(p.id, NOW)
    expect(await runDueCrawls(d)).toEqual([{ propertyId: p.id, status: 'read', pages: 4 }])
    const pages = await site.pages(p.id)
    expect(pages.map((x) => [x.url, x.inSitemap, x.inSearch, x.statusCode, x.title, x.error])).toEqual([
      ['https://k.de/', true, false, 200, 'Home', null],
      ['https://k.de/gone', false, true, 404, null, 'HTTP 404'],
      ['https://k.de/old.pdf', false, true, 200, null, 'not HTML (application/pdf)'],
      ['https://k.de/seo', true, true, 200, 'SEO', null],
    ])
    expect((await site.page(p.id, 'https://k.de/seo'))?.h2s).toEqual(['Audit'])
    expect(await site.links(p.id, { to: 'https://k.de/seo' })).toEqual([{ fromUrl: 'https://k.de/', toUrl: 'https://k.de/seo', anchor: 'SEO', nofollow: false, inChrome: false }])
    expect((await site.crawl(p.id)).last?.status).toBe('ok')
    expect(await runDueCrawls(d)).toEqual([]) // nothing asked any more
  })

  it('a site without robots.txt sitemap lines and without /sitemap.xml reads the reported URLs', async () => {
    const { d, site, p } = await setup({ 'https://k.de/a': [200, 'text/html', html('A', 'a')] }, ['https://k.de/a'])
    await site.requestCrawl(p.id, NOW)
    expect(await runDueCrawls(d)).toEqual([{ propertyId: p.id, status: 'read', pages: 1 }])
  })

  it('a sitemap robots.txt names that fails is a failed reading (the last pages stay)', async () => {
    const { d, site, p } = await setup({ 'https://k.de/robots.txt': [200, 'text/plain', 'Sitemap: https://k.de/s.xml'], 'https://k.de/s.xml': [500, 'text/plain', 'boom'] })
    await site.requestCrawl(p.id, NOW)
    expect(await runDueCrawls(d)).toEqual([{ propertyId: p.id, status: 'failed', error: 'https://k.de/s.xml: HTTP 500' }])
    expect((await site.crawl(p.id)).last).toMatchObject({ status: 'failed', error: 'https://k.de/s.xml: HTTP 500' })
  })

  it('nothing to read fails loud', async () => {
    const { d, site, p } = await setup({})
    await site.requestCrawl(p.id, NOW)
    const [o] = await runDueCrawls(d)
    expect(o).toMatchObject({ status: 'failed' })
    expect(o.status === 'failed' && o.error).toMatch(/no sitemap and Google reported no page/)
  })

  it('a property’s site root', () => {
    expect(siteRootOf('sc-domain:k.de').toString()).toBe('https://k.de/')
    expect(siteRootOf('https://www.k.de/blog/').toString()).toBe('https://www.k.de/blog/')
  })
})
