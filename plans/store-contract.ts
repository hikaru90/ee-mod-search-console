import { describe, expect, it } from 'vitest'
import type { Committed, PlanStore, SiteChange } from './types'

/**
 * The PlanStore semantics (plans/types.ts), one spec both implementations pass: in memory
 * (plans/memory-store.spec.ts) and Postgres as the module role (db-store.pg.spec.ts).
 * `fresh()` returns an empty store and the ids of two properties that exist in it.
 */

const AT = new Date('2026-12-14T10:00:00.000Z')
const later = (ms: number) => new Date(AT.getTime() + ms)

const CHANGE: SiteChange = {
  app: 'site',
  repo: 'k/site',
  branch: 'main',
  rev: 'a'.repeat(40),
  files: [{ path: 'src/lib/content/alternatives.js', before: 'export const a = "Ä"\n', after: 'export const a = "Ü"\n' }],
  summary: 'Title for the keyword',
  notDone: [],
}

export const committed = (over: Partial<Committed> = {}): Committed => ({
  app: 'site',
  repo: 'k/site',
  branch: 'main',
  parent: 'a'.repeat(40),
  commit: 'b'.repeat(40),
  url: `https://github.com/k/site/commit/${'b'.repeat(40)}`,
  by: 'u-ada',
  at: AT.toISOString(),
  deploy: { state: 'queued', queuedAt: AT.toISOString(), startedAt: null, endedAt: null, commit: null, error: null, code: null },
  ...over,
})

export function describePlanStore(name: string, fresh: () => Promise<{ store: PlanStore; propertyId: string; otherPropertyId: string }>): void {
  describe(`PlanStore contract: ${name}`, () => {
    it('creates queued plans, reads one back, lists a property’s newest first without the heavy parts', async () => {
      const { store, propertyId, otherPropertyId } = await fresh()
      const a = await store.create({ propertyId, keyword: 'google workspace alternative', requestedBy: 'u-ada' }, AT)
      expect(a).toEqual({
        id: a.id,
        propertyId,
        keyword: 'google workspace alternative',
        status: 'queued',
        requestedBy: 'u-ada',
        createdAt: AT,
        updatedAt: AT,
        startedAt: null,
        finishedAt: null,
        error: null,
        plan: null,
        verdict: null,
        change: null,
        changeGap: null,
        applied: null,
        undo: null,
        recheckAt: null,
        recheck: null,
      })
      const b = await store.create({ propertyId, keyword: 'b', requestedBy: 'u-ada' }, later(1000))
      await store.create({ propertyId: otherPropertyId, keyword: 'c', requestedBy: 'u-ada' }, later(2000))
      expect(await store.get(a.id)).toEqual(a)
      expect(await store.get('00000000-0000-4000-8000-000000000000')).toBeNull()
      await store.update(b.id, { change: CHANGE }, later(3000))
      const listed = await store.list(propertyId, 10)
      expect(listed.map((x) => [x.keyword, x.hasChange])).toEqual([
        ['b', true],
        ['google workspace alternative', false],
      ])
      expect(listed[0]).not.toHaveProperty('change')
      expect(listed[0]).not.toHaveProperty('plan')
      expect((await store.list(propertyId, 1)).map((x) => x.keyword)).toEqual(['b'])
      await expect(store.create({ propertyId: '00000000-0000-4000-8000-000000000000', keyword: 'x', requestedBy: 'u' }, AT)).rejects.toThrow(/no property/)
    })

    it('update sets only the fields given, keeps jsonb parts as they were written, and guards on the status', async () => {
      const { store, propertyId } = await fresh()
      const p = await store.create({ propertyId, keyword: 'k', requestedBy: 'u-ada' }, AT)
      const planning = await store.update(p.id, { status: 'planning', startedAt: later(1000) }, later(1000), ['queued', 'reading_site'])
      expect(planning).toMatchObject({ status: 'planning', startedAt: later(1000), updatedAt: later(1000), error: null })
      // Another pass came second: nothing changes.
      expect(await store.update(p.id, { status: 'planning', startedAt: later(2000) }, later(2000), ['queued', 'reading_site'])).toBeNull()
      expect((await store.get(p.id))!.startedAt).toEqual(later(1000))

      const ready = await store.update(
        p.id,
        { status: 'ready', finishedAt: later(3000), change: CHANGE, changeGap: null, verdict: null },
        later(3000),
        ['planning'],
      )
      expect(ready!.change).toEqual(CHANGE)
      expect(await store.update(p.id, { changeGap: { reason: 'no_app', hosts: ['k.de', 'www.k.de'], apps: [] } }, later(4000))).toMatchObject({
        changeGap: { reason: 'no_app', hosts: ['k.de', 'www.k.de'], apps: [] },
        change: CHANGE,
      })
      expect(await store.update(p.id, { error: 'boom', status: 'failed' }, later(5000))).toMatchObject({ status: 'failed', error: 'boom' })
      await expect(store.update('00000000-0000-4000-8000-000000000000', { status: 'failed' }, AT)).rejects.toThrow(/no keyword plan/)
      await expect(store.update('00000000-0000-4000-8000-000000000000', { status: 'failed' }, AT, ['queued'])).rejects.toThrow(/no keyword plan/)
    })

    it('inStatus lists every property’s plans in those statuses, oldest first', async () => {
      const { store, propertyId, otherPropertyId } = await fresh()
      const a = await store.create({ propertyId, keyword: 'a', requestedBy: 'u' }, AT)
      const b = await store.create({ propertyId: otherPropertyId, keyword: 'b', requestedBy: 'u' }, later(1000))
      const c = await store.create({ propertyId, keyword: 'c', requestedBy: 'u' }, later(2000))
      await store.update(b.id, { status: 'reading_site' }, later(3000))
      await store.update(c.id, { status: 'ready' }, later(3000))
      expect((await store.inStatus(['queued', 'reading_site'])).map((x) => x.id)).toEqual([a.id, b.id])
      expect((await store.inStatus(['ready'])).map((x) => x.id)).toEqual([c.id])
    })

    it('deploys: queued and running Apply/Undo deploys; claiming takes a queued one once', async () => {
      const { store, propertyId } = await fresh()
      const a = await store.create({ propertyId, keyword: 'a', requestedBy: 'u' }, AT)
      const b = await store.create({ propertyId, keyword: 'b', requestedBy: 'u' }, later(1000))
      expect(await store.deploys()).toEqual([])
      await store.update(a.id, { status: 'applied', applied: committed() }, later(2000))
      const live = committed({ deploy: { ...committed().deploy, state: 'live', startedAt: AT.toISOString(), endedAt: AT.toISOString(), commit: 'b'.repeat(40) } })
      await store.update(b.id, { status: 'undone', applied: live, undo: committed() }, later(2000))
      expect((await store.deploys()).map((x) => x.id)).toEqual([a.id, b.id])

      expect(await store.claimDeploy(a.id, 'applied', later(3000))).toBe(true)
      expect(await store.claimDeploy(a.id, 'applied', later(3000))).toBe(false)
      expect((await store.get(a.id))!.applied!.deploy).toMatchObject({ state: 'running', startedAt: later(3000).toISOString() })
      expect(await store.claimDeploy(b.id, 'applied', later(3000))).toBe(false) // live, not queued
      expect(await store.claimDeploy(b.id, 'undo', later(3000))).toBe(true)
      expect((await store.deploys()).map((x) => x.id)).toEqual([a.id, b.id]) // running ones are still open
      await expect(store.claimDeploy('00000000-0000-4000-8000-000000000000', 'applied', AT)).rejects.toThrow(/no keyword plan/)
    })

    it('rechecksDue: applied plans past their re-check time that have none yet', async () => {
      const { store, propertyId } = await fresh()
      const a = await store.create({ propertyId, keyword: 'a', requestedBy: 'u' }, AT)
      const b = await store.create({ propertyId, keyword: 'b', requestedBy: 'u' }, later(1000))
      await store.update(a.id, { status: 'applied', recheckAt: later(10_000) }, AT)
      await store.update(b.id, { status: 'undone', recheckAt: later(10_000) }, AT)
      expect(await store.rechecksDue(later(9_999))).toEqual([])
      expect((await store.rechecksDue(later(10_000))).map((x) => x.id)).toEqual([a.id])
      const range = { from: '2026-11-01', to: '2026-11-28' }
      const m = { clicks: 1, impressions: 10, ctr: 0.1, position: 12.5 }
      await store.update(a.id, { recheck: { at: AT.toISOString(), before: range, after: range, keyword: { before: m, after: m }, page: null } }, AT)
      expect(await store.rechecksDue(later(20_000))).toEqual([])
    })
  })
}
