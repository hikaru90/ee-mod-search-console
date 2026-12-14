import { CRAWL_STALE_MS, type SiteCrawl, type SiteLink, type SitePage, type SiteStore } from './types'

/** The SiteStore in memory (specs); same semantics as site/db-store.ts (site/store-contract.ts). */
export class InMemorySiteStore implements SiteStore {
  private crawls = new Map<string, SiteCrawl>()
  private pageRows = new Map<string, SitePage[]>()
  private linkRows = new Map<string, SiteLink[]>()

  constructor(private readonly knownProperty: (id: string) => boolean = () => true) {}

  private must(id: string): void {
    if (!this.knownProperty(id)) throw new Error(`search-console: no property ${id}`)
  }

  async crawl(propertyId: string): Promise<SiteCrawl> {
    this.must(propertyId)
    const c = this.crawls.get(propertyId)
    return c ? { ...c, last: c.last ? { ...c.last } : null } : { propertyId, requestedAt: null, last: null }
  }
  async requestCrawl(propertyId: string, at: Date) {
    const c = await this.crawl(propertyId)
    this.crawls.set(propertyId, { ...c, requestedAt: c.requestedAt ?? at })
  }
  async dueCrawls(at: Date) {
    return [...this.crawls.values()]
      .filter((c) => c.requestedAt !== null && !(c.last?.status === 'running' && at.getTime() - c.last.startedAt.getTime() < CRAWL_STALE_MS))
      .sort((a, b) => a.requestedAt!.getTime() - b.requestedAt!.getTime())
      .map((c) => c.propertyId)
  }
  async beginCrawl(propertyId: string, at: Date) {
    const c = await this.crawl(propertyId)
    if (c.last?.status === 'running' && at.getTime() - c.last.startedAt.getTime() < CRAWL_STALE_MS) return false
    this.crawls.set(propertyId, { propertyId, requestedAt: null, last: { status: 'running', startedAt: at, finishedAt: null, error: null } })
    return true
  }
  async finishCrawl(propertyId: string, pages: SitePage[], links: SiteLink[], at: Date) {
    const c = await this.crawl(propertyId)
    if (!c.last) throw new Error(`search-console: no reading of ${propertyId} was begun`)
    this.pageRows.set(propertyId, pages.map((p) => ({ ...p, h2s: [...p.h2s] })))
    this.linkRows.set(propertyId, links.map((l) => ({ ...l })))
    this.crawls.set(propertyId, { ...c, last: { ...c.last, status: 'ok', finishedAt: at, error: null } })
  }
  async failCrawl(propertyId: string, error: string, at: Date) {
    const c = await this.crawl(propertyId)
    if (!c.last) throw new Error(`search-console: no reading of ${propertyId} was begun`)
    this.crawls.set(propertyId, { ...c, last: { ...c.last, status: 'failed', finishedAt: at, error } })
  }
  async pages(propertyId: string) {
    this.must(propertyId)
    return [...(this.pageRows.get(propertyId) ?? [])].map((p) => ({ ...p, h2s: [...p.h2s] })).sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
  }
  async page(propertyId: string, url: string) {
    return (await this.pages(propertyId)).find((p) => p.url === url) ?? null
  }
  async links(propertyId: string, filter?: { from?: string; to?: string }) {
    this.must(propertyId)
    return (this.linkRows.get(propertyId) ?? [])
      .filter((l) => (filter?.from === undefined || l.fromUrl === filter.from) && (filter?.to === undefined || l.toUrl === filter.to))
      .map((l) => ({ ...l }))
  }
}
