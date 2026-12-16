import { describe, expect, it } from 'vitest'
import { SYNC_STALE_MS, type PageDayRow, type QueryDayRow, type SearchConsoleStore } from './types'

/**
 * The SearchConsoleStore semantics (types.ts), as one spec both implementations pass: the in-memory
 * store (memory-store.spec.ts) and the Postgres store as the module role (db-store.pg.spec.ts).
 * `fresh()` returns an empty store.
 */

const AT = new Date('2026-12-09T10:00:00.000Z')
const later = (ms: number) => new Date(AT.getTime() + ms)
const dims = { country: true, device: false }
const A = 'https://k.de/a'
const B = 'https://k.de/b'

const pr = (day: string, page: string, clicks: number, impressions: number, position: number): PageDayRow => ({ day, page, clicks, impressions, position })
const qr = (day: string, page: string, query: string, clicks: number, impressions: number, position: number, country: string | null = null): QueryDayRow => ({
  day,
  page,
  query,
  country,
  device: null,
  clicks,
  impressions,
  position,
})

export function describeSearchConsoleStore(name: string, fresh: () => Promise<SearchConsoleStore>): void {
  describe(`SearchConsoleStore contract: ${name}`, () => {
    it('adds properties (sorted by site), refuses a site twice, reads one back', async () => {
      const s = await fresh()
      const b = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:b.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:a.de', connectionId: 'google:u2', queryDimensions: { country: false, device: true } }, AT)
      expect(b).toEqual({
        id: b.id,
        engine: 'google',
        siteUrl: 'sc-domain:b.de',
        connectionId: 'google:u1',
        queryDimensions: dims,
        syncedFrom: null,
        syncedThrough: null,
        syncRequestedAt: null,
        lastSync: null,
        createdAt: AT,
      })
      expect((await s.properties()).map((p) => p.siteUrl)).toEqual(['sc-domain:a.de', 'sc-domain:b.de'])
      expect(await s.property(b.id)).toEqual(b)
      await expect(s.addProperty({ engine: 'google', siteUrl: 'sc-domain:b.de', connectionId: 'google:u3', queryDimensions: dims }, AT)).rejects.toThrow(/already added/)
    })

    it('a sync request is kept until a sync begins; a running sync blocks another until it is stale', async () => {
      const s = await fresh()
      const p = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      await s.requestSync(p.id, AT)
      await s.requestSync(p.id, later(1000)) // the earlier request is kept
      expect((await s.property(p.id))!.syncRequestedAt).toEqual(AT)

      expect(await s.beginSync(p.id, later(2000))).toBe(true)
      expect(await s.property(p.id)).toMatchObject({ syncRequestedAt: null, lastSync: { status: 'running', startedAt: later(2000), finishedAt: null, error: null } })
      // Asked again while running: the request waits, the second begin is refused.
      await s.requestSync(p.id, later(3000))
      expect(await s.beginSync(p.id, later(4000))).toBe(false)
      expect((await s.property(p.id))!.syncRequestedAt).toEqual(later(3000))
      // A running sync older than SYNC_STALE_MS is taken over.
      expect(await s.beginSync(p.id, later(2000 + SYNC_STALE_MS + 1))).toBe(true)

      await s.finishSync(p.id, { status: 'failed', error: 'quota' }, later(SYNC_STALE_MS + 5000))
      expect((await s.property(p.id))!.lastSync).toEqual({
        status: 'failed',
        startedAt: later(2000 + SYNC_STALE_MS + 1),
        finishedAt: later(SYNC_STALE_MS + 5000),
        error: 'quota',
      })
      expect(await s.beginSync(p.id, later(SYNC_STALE_MS + 6000))).toBe(true)
      await s.finishSync(p.id, { status: 'ok' }, later(SYNC_STALE_MS + 7000))
      expect((await s.property(p.id))!.lastSync).toMatchObject({ status: 'ok', error: null })
    })

    it('fails loud on an unknown property and on finishing a sync that never began', async () => {
      const s = await fresh()
      const unknown = '00000000-0000-4000-8000-000000000000'
      await expect(s.requestSync(unknown, AT)).rejects.toThrow(/No Search Console property/)
      await expect(s.beginSync(unknown, AT)).rejects.toThrow(/No Search Console property/)
      const p = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      await expect(s.finishSync(p.id, { status: 'ok' }, AT)).rejects.toThrow(/no sync to finish/)
      expect(await s.property(unknown)).toBeNull()
    })

    it('replaceDay replaces both daily tables of that day, widens the stored range, keeps first-seen days', async () => {
      const s = await fresh()
      const p = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      const other = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:o.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      await s.replaceDay(other.id, '2026-12-01', [pr('2026-12-01', A, 99, 999, 1)], [qr('2026-12-01', A, 'x', 99, 999, 1)])

      await s.replaceDay(p.id, '2026-12-05', [pr('2026-12-05', A, 10, 100, 5), pr('2026-12-05', B, 4, 40, 2)], [
        qr('2026-12-05', A, 'kindred', 6, 60, 4, 'deu'),
        qr('2026-12-05', A, 'kindred', 2, 20, 1, 'aut'),
        qr('2026-12-05', B, 'labs', 4, 40, 2, 'deu'),
      ])
      await s.replaceDay(p.id, '2026-12-03', [pr('2026-12-03', A, 1, 10, 9)], [qr('2026-12-03', A, 'kindred', 1, 10, 9, 'deu')])
      expect(await s.property(p.id)).toMatchObject({ syncedFrom: '2026-12-03', syncedThrough: '2026-12-05' })
      expect(await s.pages(p.id)).toEqual([
        { url: A, firstSeen: '2026-12-03', websitePageId: null },
        { url: B, firstSeen: '2026-12-05', websitePageId: null },
      ])

      const all = { from: '2026-12-01', to: '2026-12-31' }
      const byKey = <T extends { key: string }>(rows: T[]) => [...rows].sort((x, y) => (x.key < y.key ? -1 : 1))
      // Σclicks, Σimpressions, Σ(position × impressions).
      expect(byKey(await s.pageSums(p.id, all))).toEqual([
        { key: A, clicks: 11, impressions: 110, positionWeight: 500 + 90 },
        { key: B, clicks: 4, impressions: 40, positionWeight: 80 },
      ])
      expect(await s.pageSums(p.id, all, { page: B })).toEqual([{ key: B, clicks: 4, impressions: 40, positionWeight: 80 }])
      expect(byKey(await s.querySums(p.id, all))).toEqual([
        { key: 'kindred', clicks: 9, impressions: 90, positionWeight: 240 + 20 + 90 },
        { key: 'labs', clicks: 4, impressions: 40, positionWeight: 80 },
      ])
      expect(await s.querySums(p.id, all, { page: B })).toEqual([{ key: 'labs', clicks: 4, impressions: 40, positionWeight: 80 }])
      // One query per page, across countries; another query is not counted.
      expect(await s.queryPageSums(p.id, all, 'kindred')).toEqual([{ key: A, clicks: 9, impressions: 90, positionWeight: 240 + 20 + 90 }])
      expect(await s.queryPageSums(p.id, all, 'Kindred')).toEqual([])
      expect(await s.pageSeries(p.id, A, all)).toEqual([
        { key: '2026-12-03', clicks: 1, impressions: 10, positionWeight: 90 },
        { key: '2026-12-05', clicks: 10, impressions: 100, positionWeight: 500 },
      ])
      // The range bounds are inclusive.
      expect(await s.pageSeries(p.id, A, { from: '2026-12-04', to: '2026-12-05' })).toEqual([
        { key: '2026-12-05', clicks: 10, impressions: 100, positionWeight: 500 },
      ])
      // Queries per day, across pages and countries; compared exactly; another property's rows never count.
      expect(await s.querySeries(p.id, ['labs', 'kindred', 'Kindred', 'x'], all)).toEqual([
        { query: 'kindred', day: '2026-12-03', clicks: 1, impressions: 10, positionWeight: 90 },
        { query: 'kindred', day: '2026-12-05', clicks: 8, impressions: 80, positionWeight: 240 + 20 },
        { query: 'labs', day: '2026-12-05', clicks: 4, impressions: 40, positionWeight: 80 },
      ])
      expect(await s.querySeries(p.id, ['kindred'], { from: '2026-12-04', to: '2026-12-05' })).toEqual([
        { query: 'kindred', day: '2026-12-05', clicks: 8, impressions: 80, positionWeight: 240 + 20 },
      ])
      expect(await s.querySeries(p.id, [], all)).toEqual([])

      // Re-pulling a day replaces it: no double counting, a query gone from Google is gone here.
      await s.replaceDay(p.id, '2026-12-05', [pr('2026-12-05', A, 12, 110, 4)], [qr('2026-12-05', A, 'kindred', 7, 70, 3, 'deu')])
      expect(byKey(await s.pageSums(p.id, all))).toEqual([{ key: A, clicks: 13, impressions: 120, positionWeight: 440 + 90 }])
      expect(byKey(await s.querySums(p.id, all))).toEqual([{ key: 'kindred', clicks: 8, impressions: 80, positionWeight: 210 + 90 }])
      // B stays a known page (first seen that day) though the day no longer has it.
      expect((await s.pages(p.id)).map((x) => x.url)).toEqual([A, B])
      // An empty day empties that day.
      await s.replaceDay(p.id, '2026-12-03', [], [])
      expect(await s.pageSeries(p.id, A, all)).toEqual([{ key: '2026-12-05', clicks: 12, impressions: 110, positionWeight: 440 }])
      // The other property is untouched.
      expect(await s.pageSums(other.id, all)).toEqual([{ key: A, clicks: 99, impressions: 999, positionWeight: 999 }])
    })

    it('replaceDay refuses a row of another day and changes nothing', async () => {
      const s = await fresh()
      const p = await s.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: dims }, AT)
      await s.replaceDay(p.id, '2026-12-05', [pr('2026-12-05', A, 10, 100, 5)], [])
      await expect(s.replaceDay(p.id, '2026-12-05', [pr('2026-12-05', A, 1, 1, 1)], [qr('2026-12-04', A, 'x', 1, 1, 1)])).rejects.toThrow(
        /Row of 2026-12-04 given to replaceDay\(2026-12-05\)/,
      )
      expect(await s.pageSums(p.id, { from: '2026-12-05', to: '2026-12-05' })).toEqual([{ key: A, clicks: 10, impressions: 100, positionWeight: 500 }])
    })

    it('a Bing property is told apart by engine; a site URL taken by the other engine is refused (old unique site_url)', async () => {
      const s = await fresh()
      const b = await s.addProperty({ engine: 'bing', siteUrl: 'https://k.de/', connectionId: 'bing:u1', queryDimensions: { country: false, device: false } }, AT)
      expect(b).toMatchObject({ engine: 'bing', siteUrl: 'https://k.de/', connectionId: 'bing:u1' })
      expect((await s.property(b.id))!.engine).toBe('bing')
      await expect(
        s.addProperty({ engine: 'google', siteUrl: 'https://k.de/', connectionId: 'google:u1', queryDimensions: dims }, AT),
      ).rejects.toThrow(/already added/)
    })

    it('keeps one Bing connection: set replaces, delete reports whether there was one', async () => {
      const s = await fresh()
      expect(await s.bingConnection()).toBeNull()
      await s.setBingConnection({ apiKeySealed: 'sealed-1', connectedBy: 'u1', connectedAt: AT })
      await s.setBingConnection({ apiKeySealed: 'sealed-2', connectedBy: 'u2', connectedAt: later(1000) })
      expect(await s.bingConnection()).toEqual({ apiKeySealed: 'sealed-2', connectedBy: 'u2', connectedAt: later(1000) })
      expect(await s.deleteBingConnection()).toBe(true)
      expect(await s.deleteBingConnection()).toBe(false)
      expect(await s.bingConnection()).toBeNull()
    })
  })
}
