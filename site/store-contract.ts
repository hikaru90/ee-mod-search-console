import { describe, expect, it } from 'vitest'
import { CRAWL_STALE_MS, type SiteLink, type SitePage, type SiteStore } from './types'

/**
 * The SiteStore semantics (site/types.ts), one spec both implementations pass: in memory
 * (site/memory-store.spec.ts) and Postgres as the module role (src/lib/module-host/search-console-store.pg.spec.ts).
 * `fresh()` returns an empty store and the id of a property that exists in it.
 */

const AT = new Date('2026-12-14T10:00:00.000Z')
const later = (ms: number) => new Date(AT.getTime() + ms)
const A = 'https://k.de/'
const B = 'https://k.de/services/'

export const sitePage = (url: string, over: Partial<SitePage> = {}): SitePage => ({
  url,
  finalUrl: url,
  statusCode: 200,
  contentType: 'text/html',
  canonical: url,
  noindex: false,
  lang: 'de',
  title: `Title ${url}`,
  metaDescription: null,
  h1: `H1 ${url}`,
  h2s: ['One', 'Two'],
  mainText: 'Some words here',
  wordCount: 3,
  inSitemap: true,
  inSearch: false,
  error: null,
  fetchedAt: AT,
  ...over,
})
const link = (fromUrl: string, toUrl: string, anchor: string, over: Partial<SiteLink> = {}): SiteLink => ({ fromUrl, toUrl, anchor, nofollow: false, inChrome: false, ...over })

export function describeSiteStore(name: string, fresh: () => Promise<{ store: SiteStore; propertyId: string }>): void {
  describe(`SiteStore contract: ${name}`, () => {
    it('starts with no reading, no pages, no links', async () => {
      const { store, propertyId } = await fresh()
      expect(await store.crawl(propertyId)).toEqual({ propertyId, requestedAt: null, last: null })
      expect(await store.pages(propertyId)).toEqual([])
      expect(await store.links(propertyId)).toEqual([])
      expect(await store.dueCrawls(AT)).toEqual([])
    })

    it('a request is due until a reading begins; a running one holds it until stale', async () => {
      const { store, propertyId } = await fresh()
      await store.requestCrawl(propertyId, AT)
      await store.requestCrawl(propertyId, later(1000)) // the earlier request is kept
      expect((await store.crawl(propertyId)).requestedAt).toEqual(AT)
      expect(await store.dueCrawls(later(2000))).toEqual([propertyId])
      expect(await store.beginCrawl(propertyId, later(2000))).toBe(true)
      expect(await store.crawl(propertyId)).toEqual({ propertyId, requestedAt: null, last: { status: 'running', startedAt: later(2000), finishedAt: null, error: null } })
      expect(await store.dueCrawls(later(3000))).toEqual([])
      expect(await store.beginCrawl(propertyId, later(3000))).toBe(false)
      expect(await store.beginCrawl(propertyId, later(2000 + CRAWL_STALE_MS + 1))).toBe(true)
    })

    it('finishing replaces pages and links as a whole; failing keeps the last pages', async () => {
      const { store, propertyId } = await fresh()
      await store.beginCrawl(propertyId, AT)
      await store.finishCrawl(propertyId, [sitePage(B), sitePage(A, { h2s: ['Ä', 'B'], noindex: true })], [link(A, B, 'Leistungen'), link(B, A, 'Home', { inChrome: true })], later(1000))
      expect((await store.crawl(propertyId)).last).toEqual({ status: 'ok', startedAt: AT, finishedAt: later(1000), error: null })
      expect((await store.pages(propertyId)).map((p) => p.url)).toEqual([A, B])
      expect(await store.page(propertyId, A)).toEqual(sitePage(A, { h2s: ['Ä', 'B'], noindex: true }))
      expect(await store.page(propertyId, 'https://k.de/none')).toBeNull()
      expect(await store.links(propertyId, { to: B })).toEqual([link(A, B, 'Leistungen')])
      expect(await store.links(propertyId, { from: B })).toEqual([link(B, A, 'Home', { inChrome: true })])

      await store.beginCrawl(propertyId, later(2000))
      await store.finishCrawl(propertyId, [sitePage(A)], [], later(3000))
      expect((await store.pages(propertyId)).map((p) => p.url)).toEqual([A])
      expect(await store.links(propertyId)).toEqual([])

      await store.beginCrawl(propertyId, later(4000))
      await store.failCrawl(propertyId, 'sitemap.xml: HTTP 500', later(5000))
      expect((await store.crawl(propertyId)).last).toEqual({ status: 'failed', startedAt: later(4000), finishedAt: later(5000), error: 'sitemap.xml: HTTP 500' })
      expect((await store.pages(propertyId)).map((p) => p.url)).toEqual([A])
    })

    it('fails loud on an unknown property', async () => {
      const { store } = await fresh()
      const none = '00000000-0000-4000-8000-000000000000'
      await expect(store.requestCrawl(none, AT)).rejects.toThrow(/no property/)
      await expect(store.pages(none)).rejects.toThrow(/no property/)
    })
  })
}
