import { describe, expect, it } from 'vitest'
import { DEFAULT_DFS_SETTINGS, DFS_LEASE_STALE_MS, monthStart, type DfsStore, type KeywordMetrics } from './types'

/**
 * The DfsStore semantics (dataforseo/types.ts), as one spec both implementations pass: the in-memory
 * store (dataforseo/memory-store.spec.ts) and the Postgres store as the module role (db-store.pg.spec.ts).
 * `fresh()` returns an empty store (default settings, empty schedule).
 */

const AT = new Date('2026-12-15T10:00:00.000Z')
const later = (ms: number) => new Date(AT.getTime() + ms)
const DE = { locationCode: 2276, languageCode: 'de' }
const metrics = (over: Partial<KeywordMetrics> = {}): KeywordMetrics => ({
  searchVolume: 1000,
  competition: 'LOW',
  cpc: 1.5,
  keywordDifficulty: 30,
  mainIntent: 'commercial',
  months: [
    { year: 2026, month: 10, searchVolume: 900 },
    { year: 2026, month: 11, searchVolume: 1100 },
  ],
  ...over,
})

export function describeDfsStore(name: string, fresh: () => Promise<DfsStore>): void {
  describe(`DfsStore contract: ${name}`, () => {
    it('keeps one connection: set replaces, delete removes (false the second time)', async () => {
      const s = await fresh()
      expect(await s.connection()).toBeNull()
      await s.setConnection({ mode: 'own', login: 'a@k.de', credentialsSealed: 'sealed-1', connectedBy: 'u1', connectedAt: AT })
      await s.setConnection({ mode: 'own', login: 'b@k.de', credentialsSealed: 'sealed-2', connectedBy: 'u2', connectedAt: later(1000) })
      expect(await s.connection()).toEqual({ mode: 'own', login: 'b@k.de', credentialsSealed: 'sealed-2', connectedBy: 'u2', connectedAt: later(1000) })
      expect(await s.deleteConnection()).toBe(true)
      expect(await s.deleteConnection()).toBe(false)
      expect(await s.connection()).toBeNull()
    })

    it('a managed connection replaces the own login (no login kept) and the own login replaces it again', async () => {
      const s = await fresh()
      await s.setConnection({ mode: 'own', login: 'a@k.de', credentialsSealed: 'sealed-1', connectedBy: 'u1', connectedAt: AT })
      await s.setConnection({ mode: 'managed', connectedBy: 'u2', connectedAt: later(1) })
      expect(await s.connection()).toEqual({ mode: 'managed', connectedBy: 'u2', connectedAt: later(1) })
      await s.setConnection({ mode: 'own', login: 'c@k.de', credentialsSealed: 'sealed-3', connectedBy: 'u3', connectedAt: later(2) })
      expect(await s.connection()).toEqual({ mode: 'own', login: 'c@k.de', credentialsSealed: 'sealed-3', connectedBy: 'u3', connectedAt: later(2) })
      await s.setConnection({ mode: 'managed', connectedBy: 'u2', connectedAt: later(3) })
      expect(await s.deleteConnection()).toBe(true)
      expect(await s.connection()).toBeNull()
    })

    it('starts on the default settings and saves the whole row', async () => {
      const s = await fresh()
      expect(await s.settings()).toEqual(DEFAULT_DFS_SETTINGS)
      const next = { ...DEFAULT_DFS_SETTINGS, monthlyLimitUsd: 25, monthlyLimitEur: 10, targetDomain: 'k.de', ...DE, trackRanks: true, rankDepth: 20, geoEngines: ['chat_gpt_scraper' as const], updatedBy: 'u1', updatedAt: AT }
      await s.saveSettings(next)
      expect(await s.settings()).toEqual(next)
    })

    it('lease: one tick at a time, a stale one is taken over; finishRun releases it and keeps periods, asks and outcomes', async () => {
      const s = await fresh()
      await s.requestJobs(['refresh', 'geo'])
      await s.requestJobs(['refresh'])
      expect((await s.schedule()).requested.sort()).toEqual(['geo', 'refresh'])
      expect(await s.beginRun(AT)).toBe(true)
      expect(await s.beginRun(later(60_000))).toBe(false)
      expect(await s.beginRun(later(DFS_LEASE_STALE_MS + 1))).toBe(true)
      const run = { startedAt: AT.toISOString(), finishedAt: AT.toISOString(), ok: true, result: { updated: 2 }, error: null, code: null }
      await s.finishRun({ ranksDay: '2026-12-15', ran: ['refresh'], outcomes: { refresh: run } })
      const sched = await s.schedule()
      expect(sched).toMatchObject({ ranksDay: '2026-12-15', geoWeek: null, collectAt: null, requested: ['geo'], runningSince: null })
      expect(sched.lastRuns.refresh).toEqual(run)
      await s.finishRun({ geoWeek: '2026-W51', collectAt: AT, ran: ['geo'], outcomes: {} })
      expect(await s.schedule()).toMatchObject({ ranksDay: '2026-12-15', geoWeek: '2026-W51', collectAt: AT, requested: [] })
      expect((await s.schedule()).lastRuns.refresh).toEqual(run)
    })

    it('records spend per request and keeps an answer only under its hash (first one wins)', async () => {
      const s = await fresh()
      await s.record({ hash: 'h1', endpoint: 'a', response: { n: 1 }, costUsd: 0.5, chargedEur: null, at: AT })
      await s.record({ hash: 'h1', endpoint: 'a', response: { n: 2 }, costUsd: 0.25, chargedEur: null, at: later(1) })
      await s.record({ hash: null, endpoint: 'b', response: { n: 3 }, costUsd: 0.1, chargedEur: null, at: new Date('2026-11-30T23:00:00Z') })
      expect(await s.rawGet('h1')).toEqual({ n: 1 })
      expect(await s.rawGet('nope')).toBeNull()
      const spent = await s.spendSince(monthStart(AT))
      expect(spent.costUsd).toBeCloseTo(0.75)
      expect(spent.ownUsd).toBeCloseTo(0.75)
      expect(spent.chargedEur).toBe(0)
      expect(await s.spendByEndpoint(monthStart(AT), null)).toEqual([{ endpoint: 'a', mode: 'own', requests: 2, costUsd: 0.75, chargedEur: null }])
      expect(await s.spendByEndpoint(new Date('2026-11-01T00:00:00Z'), monthStart(AT))).toEqual([{ endpoint: 'b', mode: 'own', requests: 1, costUsd: 0.1, chargedEur: null }])
    })

    it('spend charged to the credit (managed) is apart from the own account’s: per mode, by endpoint', async () => {
      const s = await fresh()
      await s.record({ hash: null, endpoint: 'a', response: {}, costUsd: 0.5, chargedEur: null, at: AT })
      await s.record({ hash: null, endpoint: 'a', response: {}, costUsd: 0.25, chargedEur: 0.28, at: later(1) })
      await s.record({ hash: null, endpoint: 'a', response: {}, costUsd: 0.25, chargedEur: 0.28, at: later(2) })
      await s.record({ hash: null, endpoint: 'b', response: {}, costUsd: 0, chargedEur: 0, at: later(3) })
      const spent = await s.spendSince(monthStart(AT))
      expect(spent.costUsd).toBeCloseTo(1)
      expect(spent.ownUsd).toBeCloseTo(0.5)
      expect(spent.chargedEur).toBeCloseTo(0.56)
      const lines = await s.spendByEndpoint(monthStart(AT), null)
      expect(lines.map((l) => [l.endpoint, l.mode, l.requests])).toEqual([
        ['a', 'managed', 2],
        ['a', 'own', 1],
        ['b', 'managed', 1],
      ])
      expect(lines[0]!.chargedEur).toBeCloseTo(0.56)
      expect(lines[1]!.chargedEur).toBeNull()
    })

    it('upserts keywords: research keeps a decision, a decision overrides; numbers replace, missing ones stay; months merge', async () => {
      const s = await fresh()
      const [a, b] = await s.upsertKeywords(
        [
          { ...DE, keyword: 'team chat', metrics: metrics() },
          { ...DE, keyword: 'slack alternative', metrics: null },
        ],
        { status: 'idea', by: 'u1', at: AT },
      )
      expect(a).toMatchObject({ keyword: 'team chat', status: 'idea', decidedBy: null, searchVolume: 1000, keywordDifficulty: 30, metricsAt: AT })
      expect(b).toMatchObject({ keyword: 'slack alternative', status: 'idea', searchVolume: null, metricsAt: null })
      await s.decide([a!.id], 'target', 'u2', later(1))
      const [again] = await s.upsertKeywords(
        [{ ...DE, keyword: 'team chat', metrics: metrics({ searchVolume: 1200, keywordDifficulty: null, months: [{ year: 2026, month: 11, searchVolume: 1300 }, { year: 2026, month: 12, searchVolume: 1200 }] }) }],
        { status: 'idea', by: 'u1', at: later(2) },
      )
      expect(again).toMatchObject({ id: a!.id, status: 'target', decidedBy: 'u2', searchVolume: 1200, keywordDifficulty: 30, metricsAt: later(2) })
      expect((await s.months([a!.id])).get(a!.id)).toEqual([
        { year: 2026, month: 10, searchVolume: 900 },
        { year: 2026, month: 11, searchVolume: 1300 },
        { year: 2026, month: 12, searchVolume: 1200 },
      ])
      const [targeted] = await s.upsertKeywords([{ ...DE, keyword: 'slack alternative', metrics: null }], { status: 'target', by: 'u3', at: later(3) })
      expect(targeted).toMatchObject({ id: b!.id, status: 'target', decidedBy: 'u3', decidedAt: later(3) })
      const [other] = await s.upsertKeywords([{ locationCode: 2840, languageCode: 'en', keyword: 'team chat', metrics: null }], { status: 'idea', by: null, at: AT })
      expect(other!.id).not.toBe(a!.id)
    })

    it('lists keywords by status, research and ids, the biggest volume first; decide ignores unknown ids', async () => {
      const s = await fresh()
      const rows = await s.upsertKeywords(
        [
          { ...DE, keyword: 'b small', metrics: metrics({ searchVolume: 10 }) },
          { ...DE, keyword: 'a none', metrics: null },
          { ...DE, keyword: 'c big', metrics: metrics({ searchVolume: 5000 }) },
        ],
        { status: 'idea', by: null, at: AT },
      )
      const r = await s.addResearch({ seeds: ['b small'], ...DE, requestedBy: 'u1', at: AT, found: 2, costUsd: 0.02, chargedEur: 0.0221 }, [rows[0]!.id, rows[2]!.id])
      expect((await s.keywords({})).map((k) => k.keyword)).toEqual(['c big', 'b small', 'a none'])
      expect((await s.keywords({ researchId: r.id })).map((k) => k.keyword)).toEqual(['c big', 'b small'])
      expect((await s.keywords({ limit: 1 })).map((k) => k.keyword)).toEqual(['c big'])
      const decided = await s.decide([rows[1]!.id, 999_999], 'dismissed', 'u1', AT)
      expect(decided.map((k) => k.keyword)).toEqual(['a none'])
      expect((await s.keywords({ status: 'dismissed' })).map((k) => k.keyword)).toEqual(['a none'])
      expect((await s.keywords({ ids: [rows[2]!.id] })).map((k) => k.keyword)).toEqual(['c big'])
      expect(await s.researches(5)).toEqual([{ ...r }])
      expect(r.chargedEur).toBeCloseTo(0.0221)
    })

    it('a decision already in force keeps who made it and when; a new one replaces both', async () => {
      const s = await fresh()
      const [k] = await s.upsertKeywords([{ ...DE, keyword: 'team chat', metrics: null }], { status: 'target', by: 'u1', at: AT })
      expect(await s.decide([k!.id], 'target', 'u2', later(1))).toMatchObject([{ status: 'target', decidedBy: 'u1', decidedAt: AT }])
      const [again] = await s.upsertKeywords([{ ...DE, keyword: 'team chat', metrics: null }], { status: 'target', by: 'u3', at: later(2) })
      expect(again).toMatchObject({ status: 'target', decidedBy: 'u1', decidedAt: AT })
      await s.decide([k!.id], 'dismissed', 'u2', later(3))
      await s.decide([k!.id], 'target', 'u3', later(4))
      expect((await s.keywords({ ids: [k!.id] }))[0]).toMatchObject({ status: 'target', decidedBy: 'u3', decidedAt: later(4) })
    })

    it('targetsStale: targets without numbers from this month', async () => {
      const s = await fresh()
      const [fresh1, old, none, idea] = await s.upsertKeywords(
        [
          { ...DE, keyword: 'fresh', metrics: metrics() },
          { ...DE, keyword: 'old', metrics: null },
          { ...DE, keyword: 'none', metrics: null },
          { ...DE, keyword: 'idea', metrics: null },
        ],
        { status: 'idea', by: null, at: AT },
      )
      await s.upsertKeywords([{ ...DE, keyword: 'old', metrics: metrics() }], { status: 'idea', by: null, at: new Date('2026-11-20T00:00:00Z') })
      await s.decide([fresh1!.id, old!.id, none!.id], 'target', 'u1', AT)
      expect((await s.targetsStale(monthStart(AT))).map((k) => k.keyword)).toEqual(['old', 'none'])
      expect(idea!.status).toBe('idea')
    })

    it('SERP tasks: posted per day × engine, pending until their rank is saved; latest rank per keyword', async () => {
      const s = await fresh()
      const [k] = await s.upsertKeywords([{ ...DE, keyword: 'team chat', metrics: null }], { status: 'target', by: 'u1', at: AT })
      const t1 = { id: '00000000-0000-0000-0000-000000000001', keywordId: k!.id, day: '2026-12-14', engine: 'google_organic_desktop', depth: 10 }
      const t2 = { ...t1, id: '00000000-0000-0000-0000-000000000002', day: '2026-12-15' }
      await s.addSerpTasks([t1, t2], AT)
      expect(await s.postedKeywordIds('2026-12-15', 'google_organic_desktop')).toEqual(new Set([k!.id]))
      expect((await s.pendingSerpTasks()).map((t) => t.id)).toEqual([t1.id, t2.id])
      await s.saveRank(t1, { position: 7, url: 'https://k.de/chat' }, AT)
      await s.saveRank(t2, { position: null, url: null }, later(1))
      expect(await s.pendingSerpTasks()).toEqual([])
      expect((await s.rankings({ keywordId: k!.id })).map((r) => [r.day, r.position])).toEqual([
        ['2026-12-15', null],
        ['2026-12-14', 7],
      ])
      expect((await s.rankings({ from: '2026-12-15' })).map((r) => r.day)).toEqual(['2026-12-15'])
      expect((await s.latestRanks([k!.id])).get(k!.id)).toMatchObject({ day: '2026-12-15', keyword: 'team chat', position: null, depth: 10 })
    })

    it('GEO: the active list becomes exactly the one set; checks are one per question × engine × week', async () => {
      const s = await fresh()
      const first = await s.setGeoQuestions([{ ...DE, question: 'best team chat?' }, { ...DE, question: 'slack alternative?' }], AT)
      const second = await s.setGeoQuestions([{ ...DE, question: 'slack alternative?' }], AT)
      expect(second.map((q) => q.question)).toEqual(['slack alternative?'])
      expect((await s.geoQuestions(false)).map((q) => [q.question, q.active])).toEqual([
        ['best team chat?', false],
        ['slack alternative?', true],
      ])
      const q = first[1]!
      const check = { questionId: q.id, engine: 'chat_gpt_scraper' as const, week: '2026-W51', status: 'answered' as const, model: 'gpt', mentioned: null, cited: true, citedUrls: ['https://k.de/'], answerExcerpt: 'Try …' }
      await s.saveGeoCheck(check, AT)
      await s.saveGeoCheck({ ...check, cited: false, citedUrls: [] }, later(1))
      expect(await s.geoCheckedIds('2026-W51', 'chat_gpt_scraper')).toEqual(new Set([q.id]))
      expect(await s.geoResults({})).toEqual([{ ...check, cited: false, citedUrls: [], question: 'slack alternative?', at: later(1) }])
    })
  })
}
