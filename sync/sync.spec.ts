import type { SearchAnalyticsRequest, SearchAnalyticsRow, SearchConsoleClient } from '../api/client'
import { describe, expect, it } from 'vitest'
import { SearchConsoleApiError } from '../api/client'
import { InMemorySearchConsoleStore } from '../memory-store'
import { syncAll, syncProperty, type SyncDeps } from './sync'

const NOW = new Date('2026-12-09T10:00:00Z') // Google's yesterday: 2026-12-08

/** A client that answers each day with one page total and two query rows (which do not add up to it). */
function fakeClient(opts: { failOn?: string } = {}) {
  const requests: SearchAnalyticsRequest[] = []
  const client: SearchConsoleClient = {
    listSites: async () => [],
    listSitemaps: async () => [],
    searchAnalytics: async (_site, req) => {
      requests.push(req)
      if (req.startDate === opts.failOn) throw new SearchConsoleApiError('quota', 'Search Console quota reached: daily limit', 429, 'quotaExceeded')
      const day = req.startDate
      const row = (keys: Record<string, string>, clicks: number, impressions: number, position: number): SearchAnalyticsRow => ({
        keys: req.dimensions.map((d) => keys[d]),
        clicks,
        impressions,
        position,
      })
      if (req.dimensions.includes('query'))
        return [
          row({ page: 'https://k.de/a', query: 'kindred', date: day, country: 'deu', device: 'MOBILE' }, 3, 30, 1.5),
          row({ page: 'https://k.de/a', query: 'kindred labs', date: day, country: 'deu', device: 'DESKTOP' }, 1, 20, 4),
        ]
      return [row({ page: 'https://k.de/a', date: day }, 10, 100, 2)]
    },
  }
  return { client, requests }
}

async function fixture(opts: { failOn?: string; country?: boolean; device?: boolean } = {}) {
  const store = new InMemorySearchConsoleStore()
  const prop = await store.addProperty(
    { siteUrl: 'sc-domain:k.de', connectionId: 'conn-1', queryDimensions: { country: opts.country ?? false, device: opts.device ?? false } },
    NOW,
  )
  const fake = fakeClient(opts)
  let now = NOW
  const deps: SyncDeps = { now: () => now, store, clientFor: () => fake.client }
  return { store, prop, fake, deps, setNow: (t: Date) => (now = t) }
}

describe('Search Console sync', () => {
  it('first run backfills 16 months, one day at a time, oldest first, two requests per day', async () => {
    const f = await fixture()
    const out = await syncProperty(f.deps, f.prop.id)
    expect(out).toMatchObject({ status: 'synced', window: { kind: 'backfill', from: '2025-08-09', to: '2026-12-08' }, days: 487 })
    expect(f.fake.requests).toHaveLength(487 * 2)
    expect(f.fake.requests[0]).toEqual({ startDate: '2025-08-09', endDate: '2025-08-09', type: 'web', dataState: 'all', dimensions: ['page', 'date'] })
    expect(f.fake.requests[1].dimensions).toEqual(['page', 'query', 'date'])
    const p = (await f.store.property(f.prop.id))!
    expect(p).toMatchObject({ syncedFrom: '2025-08-09', syncedThrough: '2026-12-08', lastSync: { status: 'ok', error: null } })
  })

  it('the next day re-pulls only the last 3 days and replaces them (no double counting)', async () => {
    const f = await fixture()
    await syncProperty(f.deps, f.prop.id)
    f.fake.requests.length = 0
    f.setNow(new Date('2026-12-10T10:00:00Z'))
    const out = await syncProperty(f.deps, f.prop.id)
    expect(out).toMatchObject({ window: { kind: 'incremental', from: '2026-12-07', to: '2026-12-09' }, days: 3 })
    expect([...new Set(f.fake.requests.map((r) => r.startDate))]).toEqual(['2026-12-07', '2026-12-08', '2026-12-09'])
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

  it('a failure stops at that day, is recorded on the property and thrown; the next run resumes there', async () => {
    const f = await fixture({ failOn: '2026-01-01' })
    await expect(syncProperty(f.deps, f.prop.id)).rejects.toMatchObject({ kind: 'quota' })
    const p = (await f.store.property(f.prop.id))!
    expect(p).toMatchObject({ syncedThrough: '2025-12-31', lastSync: { status: 'failed', error: 'Search Console quota reached: daily limit' } })

    const g = fakeClient()
    const out = await syncProperty({ ...f.deps, clientFor: () => g.client }, f.prop.id)
    expect(out).toMatchObject({ window: { kind: 'incremental', from: '2026-01-01', to: '2026-12-08' } })
  })

  it('a property already syncing is busy (no second run); a stale running sync is taken over', async () => {
    const f = await fixture()
    expect(await f.store.beginSync(f.prop.id, NOW)).toBe(true)
    expect(await syncProperty(f.deps, f.prop.id)).toEqual({ status: 'busy', propertyId: f.prop.id })
    expect(f.fake.requests).toEqual([])
    f.setNow(new Date(NOW.getTime() + 3 * 60 * 60 * 1000))
    expect(await syncProperty(f.deps, f.prop.id)).toMatchObject({ status: 'synced' })
  })

  it('a row Google returns for another day than asked fails loud', async () => {
    const f = await fixture()
    const wrong: SearchConsoleClient = {
      ...f.fake.client,
      searchAnalytics: async (_s, req) => [{ keys: req.dimensions.map((d) => (d === 'date' ? '1999-01-01' : 'x')), clicks: 1, impressions: 1, position: 1 }],
    }
    await expect(syncProperty({ ...f.deps, clientFor: () => wrong }, f.prop.id)).rejects.toThrow(/row of 1999-01-01/)
  })

  it('syncAll runs every property; one failing does not stop the others', async () => {
    const f = await fixture({ failOn: '2025-08-09' })
    const other = await f.store.addProperty({ siteUrl: 'https://other.de/', connectionId: 'conn-2', queryDimensions: { country: false, device: false } }, NOW)
    const good = fakeClient()
    const deps: SyncDeps = { ...f.deps, clientFor: (p) => (p.id === other.id ? good.client : f.fake.client) }
    const out = await syncAll(deps)
    expect(out.map((o) => o.status)).toEqual(['failed', 'synced'])
    expect(out[0]).toMatchObject({ propertyId: f.prop.id, error: 'Search Console quota reached: daily limit' })
  })
})
