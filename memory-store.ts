import { addRow, emptySums } from './metrics'
import {
  SYNC_STALE_MS,
  type AddPropertyInput,
  type Day,
  type DayRange,
  type KeyedSums,
  type PageDayRow,
  type PageRecord,
  type QueryDayRow,
  type SearchConsoleProperty,
  type SearchConsoleStore,
  type Sums,
  type BingConnection,
} from './types'

/** Code-point order, as Postgres sorts with COLLATE "C". */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** An in-memory SearchConsoleStore with the Postgres store's semantics (specs). */
export class InMemorySearchConsoleStore implements SearchConsoleStore {
  readonly props: SearchConsoleProperty[] = []
  readonly pageRows = new Map<string, PageDayRow[]>() // `${propertyId}|${day}`
  readonly queryRows = new Map<string, QueryDayRow[]>()
  readonly pageIndex = new Map<string, Map<string, PageRecord>>() // propertyId → url → record
  private seq = 0
  bing: BingConnection | null = null

  private prop(id: string): SearchConsoleProperty {
    const p = this.props.find((x) => x.id === id)
    if (!p) throw new Error(`No Search Console property ${id}`)
    return p
  }

  private copy(p: SearchConsoleProperty): SearchConsoleProperty {
    return { ...p, queryDimensions: { ...p.queryDimensions }, lastSync: p.lastSync ? { ...p.lastSync } : null }
  }
  async properties() {
    return [...this.props].sort((a, b) => cmp(a.siteUrl, b.siteUrl)).map((p) => this.copy(p))
  }
  async property(id: string) {
    const p = this.props.find((x) => x.id === id)
    return p ? this.copy(p) : null
  }
  async addProperty(input: AddPropertyInput, at: Date) {
    // Any engine: the old UNIQUE (site_url) still holds (migrations/0002_bing.sql).
    if (this.props.some((p) => p.siteUrl === input.siteUrl)) throw new Error(`Search Console property ${input.siteUrl} is already added`)
    const p: SearchConsoleProperty = {
      id: `prop-${++this.seq}`,
      engine: input.engine,
      siteUrl: input.siteUrl,
      connectionId: input.connectionId,
      queryDimensions: { ...input.queryDimensions },
      syncedFrom: null,
      syncedThrough: null,
      syncRequestedAt: null,
      lastSync: null,
      createdAt: at,
    }
    this.props.push(p)
    return this.copy(p)
  }
  async requestSync(propertyId: string, at: Date) {
    const p = this.prop(propertyId)
    if (p.syncRequestedAt === null) p.syncRequestedAt = at
  }
  async beginSync(propertyId: string, at: Date) {
    // No await before the write: two concurrent calls cannot both take it.
    const p = this.prop(propertyId)
    const s = p.lastSync
    if (s && s.status === 'running' && at.getTime() - s.startedAt.getTime() < SYNC_STALE_MS) return false
    p.lastSync = { status: 'running', startedAt: at, finishedAt: null, error: null }
    p.syncRequestedAt = null
    return true
  }
  async replaceDay(propertyId: string, day: Day, pages: PageDayRow[], queries: QueryDayRow[]) {
    const p = this.prop(propertyId)
    for (const r of [...pages, ...queries]) if (r.day !== day) throw new Error(`Row of ${r.day} given to replaceDay(${day})`)
    const key = `${propertyId}|${day}`
    this.pageRows.set(key, pages.map((r) => ({ ...r })))
    this.queryRows.set(key, queries.map((r) => ({ ...r })))
    const index = this.pageIndex.get(propertyId) ?? new Map<string, PageRecord>()
    this.pageIndex.set(propertyId, index)
    for (const url of new Set([...pages.map((r) => r.page), ...queries.map((r) => r.page)])) {
      const known = index.get(url)
      if (!known) index.set(url, { url, firstSeen: day, websitePageId: null })
      else if (day < known.firstSeen) known.firstSeen = day
    }
    if (p.syncedFrom === null || day < p.syncedFrom) p.syncedFrom = day
    if (p.syncedThrough === null || day > p.syncedThrough) p.syncedThrough = day
  }
  async finishSync(propertyId: string, outcome: { status: 'ok' } | { status: 'failed'; error: string }, at: Date) {
    const p = this.prop(propertyId)
    if (!p.lastSync) throw new Error(`Search Console property ${propertyId} has no sync to finish`)
    p.lastSync = { ...p.lastSync, status: outcome.status, finishedAt: at, error: outcome.status === 'failed' ? outcome.error : null }
  }

  private rowsIn<T extends { day: Day }>(rows: Map<string, T[]>, propertyId: string, range: DayRange): T[] {
    const out: T[] = []
    for (const [key, list] of rows) {
      const [pid, day] = key.split('|')
      if (pid === propertyId && day >= range.from && day <= range.to) out.push(...list)
    }
    return out
  }

  private sumBy<T extends { clicks: number; impressions: number; position: number }>(rows: T[], keyOf: (r: T) => string): KeyedSums[] {
    const sums = new Map<string, Sums>()
    for (const r of rows) sums.set(keyOf(r), addRow(sums.get(keyOf(r)) ?? emptySums(), r))
    return [...sums].map(([key, s]) => ({ key, ...s }))
  }

  async pageSums(propertyId: string, range: DayRange, filter?: { page?: string }) {
    const rows = this.rowsIn(this.pageRows, propertyId, range).filter((r) => filter?.page === undefined || r.page === filter.page)
    return this.sumBy(rows, (r) => r.page)
  }
  async pageSeries(propertyId: string, page: string, range: DayRange) {
    const rows = this.rowsIn(this.pageRows, propertyId, range).filter((r) => r.page === page)
    return this.sumBy(rows, (r) => r.day).sort((a, b) => cmp(a.key, b.key))
  }
  async querySums(propertyId: string, range: DayRange, filter?: { page?: string }) {
    const rows = this.rowsIn(this.queryRows, propertyId, range).filter((r) => filter?.page === undefined || r.page === filter.page)
    return this.sumBy(rows, (r) => r.query)
  }
  async queryPageSums(propertyId: string, range: DayRange, query: string) {
    const rows = this.rowsIn(this.queryRows, propertyId, range).filter((r) => r.query === query)
    return this.sumBy(rows, (r) => r.page)
  }
  async querySeries(propertyId: string, queries: string[], range: DayRange) {
    const wanted = new Set(queries)
    const rows = this.rowsIn(this.queryRows, propertyId, range).filter((r) => wanted.has(r.query))
    return this.sumBy(rows, (r) => `${r.query}\u0000${r.day}`)
      .map(({ key, ...sums }) => {
        const [query, day] = key.split('\u0000') as [string, Day]
        return { query, day, ...sums }
      })
      .sort((a, b) => cmp(a.query, b.query) || cmp(a.day, b.day))
  }
  async pages(propertyId: string) {
    return [...(this.pageIndex.get(propertyId)?.values() ?? [])].map((r) => ({ ...r })).sort((a, b) => cmp(a.url, b.url))
  }
  async bingConnection() {
    return this.bing ? { ...this.bing } : null
  }
  async setBingConnection(c: BingConnection) {
    this.bing = { ...c }
  }
  async deleteBingConnection() {
    const had = this.bing !== null
    this.bing = null
    return had
  }
}
