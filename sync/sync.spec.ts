import type { SearchAnalyticsRequest, SearchAnalyticsRow, SearchConsoleClient } from '../api/client'
import { describe, expect, it } from 'vitest'
import { SearchConsoleApiError } from '../api/client'
import { InMemorySearchConsoleStore } from '../memory-store'
import { ROW_LIMIT, SYNC_CHUNK_DAYS } from '../types'
import { daysBetween } from './days'
import { syncProperty, type SyncDeps } from './sync'

const NOW = new Date('2026-12-09T10:00:00Z') // Google's yesterday: 2026-12-08

/** A client that answers each day in the requested range with one page total and two query rows (which do not add up to it). */
function fakeClient(opts: { failWhen?: (req: SearchAnalyticsRequest) => boolean } = {}) {
  const requests: SearchAnalyticsRequest[] = []
  const client: SearchConsoleClient = {
    listSites: async () => [],
    listSitemaps: async () => [],
    searchAnalytics: async (_site, req) => {
      requests.push(req)
      if (opts.failWhen?.(req)) throw new SearchConsoleApiError('quota', 'Search Console quota reached: daily limit', 429, 'quotaExceeded')
      const row = (keys: Record<string, string>, clicks: number, impressions: number, position: number): SearchAnalyticsRow => ({
        keys: req.dimensions.map((d) => keys[d]),
        clicks,
        impressions,
        position,
      })
      const days = daysBetween(req.startDate, req.endDate)
      if (req.dimensions.includes('query'))
        return days.flatMap((day) => [
          row({ page: 'https://k.de/a', query: 'kindred', date: day, country: 'deu', device: 'MOBILE' }, 3, 30, 1.5),
          row({ page: 'https://k.de/a', query: 'kindred labs', date: day, country: 'deu', device: 'DESKTOP' }, 1, 20, 4),
        ])
      return days.map((day) => row({ page: 'https://k.de/a', date: day }, 10, 100, 2))
    },
  }
  return { client, requests }
}

async function fixture(opts: { failWhen?: (req: SearchAnalyticsRequest) => boolean; country?: boolean; device?: boolean } = {}) {
  const store = new InMemorySearchConsoleStore()
  const prop = await store.addProperty(
    { engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: { country: opts.country ?? false, device: opts.device ?? false } },
    NOW,
  )
  const fake = fakeClient(opts)
  let now = NOW
  const deps: SyncDeps = {
    now: () => now,
    store,
    clientFor: () => fake.client,
    bingClient: async () => {
      throw new Error('no Bing in this spec')
    },
  }
  return { store, prop, fake, deps, setNow: (t: Date) => (now = t) }
}

describe('Search Console sync', () => {
  it('first run backfills 16 months newest-first in 28-day chunks, two requests per chunk', async () => {
    const f = await fixture()
    const out = await syncProperty(f.deps, f.prop.id)
    expect(out).toMatchObject({ status: 'synced', window: { kind: 'backfill', from: '2025-08-09', to: '2026-12-08' }, days: 487 })
    const expectedChunks = Math.ceil(487 / SYNC_CHUNK_DAYS)
    expect(f.fake.requests).toHaveLength(expectedChunks * 2)
    // First chunk is the last 28 days (2026-11-11 .. 2026-12-08), so the default view has data immediately.
    expect(f.fake.requests[0]).toEqual({ startDate: '2026-11-11', endDate: '2026-12-08', type: 'web', dataState: 'all', dimensions: ['page', 'date'] })
    expect(f.fake.requests[1].dimensions).toEqual(['page', 'query', 'date'])
    // Last chunk reaches 16 months ago.
    expect(f.fake.requests.at(-2)).toMatchObject({ startDate: '2025-08-09', endDate: '2025-08-19' })
    const p = (await f.store.property(f.prop.id))!
    expect(p).toMatchObject({ syncedFrom: '2025-08-09', syncedThrough: '2026-12-08', lastSync: { status: 'ok', error: null } })
  })

  it('the next day re-pulls only the last 3 days in one chunk and replaces them (no double counting)', async () => {
    const f = await fixture()
    await syncProperty(f.deps, f.prop.id)
    f.fake.requests.length = 0
    f.setNow(new Date('2026-12-10T10:00:00Z'))
    const out = await syncProperty(f.deps, f.prop.id)
    expect(out).toMatchObject({ window: { kind: 'incremental', from: '2026-12-07', to: '2026-12-09' }, days: 3 })
    expect(f.fake.requests).toHaveLength(2)
    expect(f.fake.requests[0]).toMatchObject({ startDate: '2026-12-07', endDate: '2026-12-09' })
    const [sums] = await f.store.pageSums(f.prop.id, { from: '2026-12-08', to: '2026-12-08' })
    expect(sums).toEqual({ key: 'https://k.de/a', clicks: 10, impressions: 100, positionWeight: 200 })
  })

  it('page totals and query rows are stored separately: query rows do not have to add up', async () => {
    const f = await fixture()
    await syncProperty(f.deps, f.prop.id)
    const range = { from: '2026-12-08', to: '2026-12-08' }
    expect(await f.store.pageSums(f.prop.id, range)).toEqual([{ key: 'https://k.de/a', clicks: 10, impressions: 100, positionWeight: 200 }])
    const queries = await f.store.querySums(f.prop.id, range)
    expect(queries.reduce((s, q) => s + q.clicks, 0)).toBe(4)
  })

  it('country and device go into the query request and rows only when the property asks for them', async () => {
    const f = await fixture({ country: true, device: true })
    await syncProperty(f.deps, f.prop.id)
    expect(f.fake.requests[1].dimensions).toEqual(['page', 'query', 'date', 'country', 'device'])
    expect(f.fake.requests[0].dimensions).toEqual(['page', 'date'])
    const rows = f.store.queryRows.get(`${f.prop.id}|2026-12-08`)!
    expect(rows.map((r) => [r.country, r.device])).toEqual([
      ['deu', 'MOBILE'],
      ['deu', 'DESKTOP'],
    ])
    const plain = await fixture()
    await syncProperty(plain.deps, plain.prop.id)
    expect(plain.store.queryRows.get(`${plain.prop.id}|2026-12-08`)!.map((r) => [r.country, r.device])).toEqual([
      [null, null],
      [null, null],
    ])
  })

  it('a failure mid-backfill keeps the newest days stored and the next run resumes older history without gaps', async () => {
    // Chunk 1 is 2026-11-11..2026-12-08; fail on chunk 2 (2026-10-14..2026-11-10).
    const f = await fixture({ failWhen: (req) => req.endDate === '2026-11-10' })
    await expect(syncProperty(f.deps, f.prop.id)).rejects.toMatchObject({ kind: 'quota' })
    const p = (await f.store.property(f.prop.id))!
    expect(p).toMatchObject({
      syncedFrom: '2026-11-11',
      syncedThrough: '2026-12-08',
      lastSync: { status: 'failed', error: 'Search Console quota reached: daily limit' },
    })
    // Last 28 days are already queryable despite the failure on older history.
    expect(await f.store.pageSums(f.prop.id, { from: '2026-11-11', to: '2026-12-08' })).toHaveLength(1)

    const g = fakeClient()
    const out = await syncProperty({ ...f.deps, clientFor: () => g.client }, f.prop.id)
    expect(out).toMatchObject({ status: 'synced', window: { kind: 'backfill', from: '2025-08-09', to: '2026-12-08' } })
    // First refreshes the 3-day incremental window, then resumes backfill right at 2026-11-10.
    expect(g.requests[0]).toMatchObject({ startDate: '2026-12-06', endDate: '2026-12-08' })
    expect(g.requests[2]).toMatchObject({ startDate: '2026-10-14', endDate: '2026-11-10' })
    expect((await f.store.property(f.prop.id))!).toMatchObject({ syncedFrom: '2025-08-09', syncedThrough: '2026-12-08' })
  })

  it('bisects a multi-day chunk when Google returns ROW_LIMIT rows so large properties are never truncated', async () => {
    const f = await fixture()
    // Pre-populate up to 2026-12-05 so only 2026-12-06..2026-12-08 (3 days) is pulled.
    await f.store.replaceDay(f.prop.id, '2025-08-09', [], [])
    await f.store.replaceDay(f.prop.id, '2026-12-05', [], [])
    const seen: Array<{ from: string; to: string; dims: string[] }> = []
    const big: SearchConsoleClient = {
      listSites: async () => [],
      listSitemaps: async () => [],
      searchAnalytics: async (_s, req) => {
        seen.push({ from: req.startDate, to: req.endDate, dims: req.dimensions })
        // Saturate whenever a query covers more than 1 day.
        if (req.startDate < req.endDate && req.dimensions.includes('query'))
          return Array.from({ length: ROW_LIMIT }, (_, i) => ({
            keys: ['https://k.de/a', `q${i}`, req.startDate],
            clicks: 1,
            impressions: 1,
            position: 1,
          }))
        const days = daysBetween(req.startDate, req.endDate)
        return days.map((day) => ({
          keys: req.dimensions.map((d) => (d === 'date' ? day : d === 'page' ? 'https://k.de/a' : 'q')),
          clicks: 1,
          impressions: 10,
          position: 2,
        }))
      },
    }
    const out = await syncProperty({ ...f.deps, clientFor: () => big }, f.prop.id)
    expect(out).toMatchObject({ status: 'synced', days: 3 })
    // 3-day range (Dec 6..8) splits into [Dec 6] and [Dec 7..8], and [Dec 7..8] splits into [Dec 7] and [Dec 8].
    expect(seen.filter((r) => r.dims.includes('query')).map((r) => `${r.from}..${r.to}`)).toEqual([
      '2026-12-06..2026-12-08',
      '2026-12-06..2026-12-06',
      '2026-12-07..2026-12-08',
      '2026-12-07..2026-12-07',
      '2026-12-08..2026-12-08',
    ])
    expect(await f.store.pageSums(f.prop.id, { from: '2026-12-06', to: '2026-12-08' })).toEqual([
      { key: 'https://k.de/a', clicks: 3, impressions: 30, positionWeight: 60 },
    ])
  })

  it('a property already syncing is busy (no second run); a stale running sync is taken over', async () => {
    const f = await fixture()
    expect(await f.store.beginSync(f.prop.id, NOW)).toBe(true)
    expect(await syncProperty(f.deps, f.prop.id)).toEqual({ status: 'busy', propertyId: f.prop.id })
    expect(f.fake.requests).toEqual([])
    f.setNow(new Date(NOW.getTime() + 3 * 60 * 60 * 1000))
    expect(await syncProperty(f.deps, f.prop.id)).toMatchObject({ status: 'synced' })
  })

  it('a property whose connection cannot give a client fails that sync (recorded), it is not left running', async () => {
    const f = await fixture()
    const deps: SyncDeps = {
      ...f.deps,
      clientFor: () => {
        throw new Error('Search Console connection "x" is not google:<owner id>')
      },
    }
    await expect(syncProperty(deps, f.prop.id)).rejects.toThrow(/not google:<owner id>/)
    expect((await f.store.property(f.prop.id))!.lastSync).toMatchObject({ status: 'failed', error: 'Search Console connection "x" is not google:<owner id>' })
  })

  it('a row Google returns outside the requested range fails loud', async () => {
    const f = await fixture()
    const wrong: SearchConsoleClient = {
      ...f.fake.client,
      searchAnalytics: async (_s, req) => [{ keys: req.dimensions.map((d) => (d === 'date' ? '1999-01-01' : 'x')), clicks: 1, impressions: 1, position: 1 }],
    }
    await expect(syncProperty({ ...f.deps, clientFor: () => wrong }, f.prop.id)).rejects.toThrow(/row of 1999-01-01/)
  })
})
