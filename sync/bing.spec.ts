import type { BingClient, BingStatsRow } from '../api/bing'
import { describe, expect, it } from 'vitest'
import { BingApiError } from '../api/bing'
import { InMemorySearchConsoleStore } from '../memory-store'
import { pullBing } from './bing'
import { syncProperty, type SyncDeps } from './sync'

const NOW = new Date('2026-12-09T10:00:00Z')
const A = 'https://k.de/a'
const B = 'https://k.de/b'
const row = (key: string, day: string, clicks: number, impressions: number, pos: number): BingStatsRow => ({
  key,
  day,
  clicks,
  impressions,
  avgClickPosition: pos,
  avgImpressionPosition: pos,
})

function fakeBing(opts: { fail?: boolean } = {}) {
  const calls: string[] = []
  const client: BingClient = {
    userSites: async () => [{ siteUrl: 'https://k.de/', verified: true }],
    queryStats: async () => [],
    pageStats: async (site) => {
      calls.push(`pages ${site}`)
      if (opts.fail) throw new BingApiError('auth', 'Bing refused the API key', 401)
      // Weekly buckets, as Bing gives them; A twice on one day (combined).
      return [row(A, '2026-11-01', 5, 50, 3), row(A, '2026-11-01', 1, 50, 5), row(B, '2026-11-08', 2, 10, 8)]
    },
    pageQueryStats: async (_site, page) => {
      calls.push(`queries ${page}`)
      return page === A ? [row('kindred', '2026-11-01', 4, 60, 2)] : []
    },
  }
  return { client, calls }
}

describe('Bing pull', () => {
  it('stores rows on the day Bing gives (never split), page totals from GetPageStats, queries per page', async () => {
    const byDay = await pullBing(fakeBing().client, 'https://k.de/')
    expect([...byDay.keys()]).toEqual(['2026-11-01', '2026-11-08'])
    expect(byDay.get('2026-11-01')).toEqual({
      pages: [{ day: '2026-11-01', page: A, clicks: 6, impressions: 100, position: 4 }],
      queries: [{ day: '2026-11-01', page: A, query: 'kindred', country: null, device: null, clicks: 4, impressions: 60, position: 2 }],
    })
    expect(byDay.get('2026-11-08')!.pages).toEqual([{ day: '2026-11-08', page: B, clicks: 2, impressions: 10, position: 8 }])
  })
})

describe('Bing sync', () => {
  async function fixture(fail = false) {
    const store = new InMemorySearchConsoleStore()
    const prop = await store.addProperty({ engine: 'bing', siteUrl: 'https://k.de/', connectionId: 'bing:u1', queryDimensions: { country: false, device: false } }, NOW)
    const fake = fakeBing({ fail })
    const deps: SyncDeps = {
      now: () => NOW,
      store,
      clientFor: () => {
        throw new Error('a Bing property never uses the Google client')
      },
      bingClient: async () => fake.client,
    }
    return { store, prop, fake, deps }
  }

  it('first run stores everything Bing keeps; a second run replaces the same days (no double counting)', async () => {
    const f = await fixture()
    const out = await syncProperty(f.deps, f.prop.id)
    expect(out).toMatchObject({ status: 'synced', window: { kind: 'backfill', from: '2026-11-01', to: '2026-11-08' }, days: 2, pageRows: 2, queryRows: 1 })
    await syncProperty(f.deps, f.prop.id)
    expect(await f.store.pageSums(f.prop.id, { from: '2026-11-01', to: '2026-11-30' })).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: A, clicks: 6, impressions: 100 })]),
    )
    expect(await f.store.property(f.prop.id)).toMatchObject({ syncedFrom: '2026-11-01', syncedThrough: '2026-11-08', lastSync: { status: 'ok' } })
  })

  it('a refused key is recorded on the property and thrown', async () => {
    const f = await fixture(true)
    await expect(syncProperty(f.deps, f.prop.id)).rejects.toThrow(/refused the API key/)
    expect(await f.store.property(f.prop.id)).toMatchObject({ lastSync: { status: 'failed', error: 'Bing refused the API key' } })
  })

  it('not connected: the sync fails loud', async () => {
    const f = await fixture()
    f.deps.bingClient = async () => {
      throw new Error('Bing Webmaster Tools is not connected')
    }
    await expect(syncProperty(f.deps, f.prop.id)).rejects.toThrow(/not connected/)
  })
})
