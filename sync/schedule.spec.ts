import type { SearchConsoleClient } from '../api/client'
import type { SyncDeps } from './sync'
import { describe, expect, it } from 'vitest'
import { InMemorySearchConsoleStore } from '../memory-store'
import { SYNC_STALE_MS, type SearchConsoleProperty } from '../types'
import { isDue, runDueSyncs } from './schedule'

const NOW = new Date('2026-12-09T10:00:00Z') // 02:00 in Google's Pacific day 2026-12-09
const H = 60 * 60 * 1000
const at = (ms: number) => new Date(NOW.getTime() + ms)

const prop = (over: Partial<SearchConsoleProperty> = {}): SearchConsoleProperty => ({
  id: 'p',
  siteUrl: 'sc-domain:k.de',
  engine: 'google',
  connectionId: 'google:u1',
  queryDimensions: { country: false, device: false },
  syncedFrom: null,
  syncedThrough: null,
  syncRequestedAt: null,
  lastSync: null,
  createdAt: NOW,
  ...over,
})
const sync = (status: 'running' | 'ok' | 'failed', startedAt: Date) => ({ status, startedAt, finishedAt: status === 'running' ? null : startedAt, error: status === 'failed' ? 'x' : null })

describe('Search Console sync schedule', () => {
  it('a property never synced is due (its backfill starts)', () => {
    expect(isDue(prop(), NOW)).toBe(true)
  })

  it('daily: due once Google’s day has turned since the last sync started, ok or failed', () => {
    // Synced at 01:00 Pacific today: not due again today.
    expect(isDue(prop({ lastSync: sync('ok', at(-1 * H)) }), NOW)).toBe(false)
    expect(isDue(prop({ lastSync: sync('failed', at(-1 * H)) }), NOW)).toBe(false)
    // Synced 23:00 Pacific yesterday: due.
    expect(isDue(prop({ lastSync: sync('ok', at(-3 * H)) }), NOW)).toBe(true)
    expect(isDue(prop({ lastSync: sync('failed', at(-3 * H)) }), NOW)).toBe(true)
  })

  it('asked for (sync_now): due at once; but never while a sync runs, unless that sync is stale', () => {
    expect(isDue(prop({ lastSync: sync('ok', at(-1 * H)), syncRequestedAt: NOW }), NOW)).toBe(true)
    expect(isDue(prop({ lastSync: sync('running', at(-1 * H)), syncRequestedAt: NOW }), NOW)).toBe(false)
    expect(isDue(prop({ lastSync: sync('running', at(-SYNC_STALE_MS - 1)) }), NOW)).toBe(true)
  })

  it('runDueSyncs syncs the due properties one after the other; one failing does not stop the others', async () => {
    const store = new InMemorySearchConsoleStore()
    const failing = await store.addProperty({ engine: 'google', siteUrl: 'https://a.de/', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, NOW)
    const good = await store.addProperty({ engine: 'google', siteUrl: 'https://b.de/', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, NOW)
    const done = await store.addProperty({ engine: 'google', siteUrl: 'https://c.de/', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, NOW)
    await store.beginSync(done.id, at(-1 * H))
    await store.finishSync(done.id, { status: 'ok' }, at(-1 * H))

    const empty: SearchConsoleClient = { listSites: async () => [], listSitemaps: async () => [], searchAnalytics: async () => [] }
    const broken: SearchConsoleClient = {
      ...empty,
      searchAnalytics: async () => {
        throw new Error('Search Console quota reached: daily limit')
      },
    }
    const deps: SyncDeps = { now: () => NOW, store, clientFor: (p) => (p.id === failing.id ? broken : empty), bingClient: async () => { throw new Error('no Bing in this spec') } }
    const out = await runDueSyncs(deps)
    expect(out.map((o) => [o.propertyId, o.status])).toEqual([
      [failing.id, 'failed'],
      [good.id, 'synced'],
    ])
    expect((await store.property(failing.id))!.lastSync).toMatchObject({ status: 'failed', error: 'Search Console quota reached: daily limit' })
    // Nothing is due any more today.
    expect(await runDueSyncs(deps)).toEqual([])
    // sync_now's request is picked up by the next pass, and cleared.
    await store.requestSync(done.id, NOW)
    expect((await runDueSyncs(deps)).map((o) => [o.propertyId, o.status])).toEqual([[done.id, 'synced']])
    expect((await store.property(done.id))!.syncRequestedAt).toBeNull()
  })
})
