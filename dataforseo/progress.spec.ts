import { describe, expect, it } from 'vitest'
import type { QueryDaySums } from '../types'
import { keywordProgress, progressWeeks, PROGRESS_MAX_WEEKS, settledThrough, targetedDayOf } from './progress'
import type { RankRow } from './types'

/** dataforseo/progress.ts: a target keyword's numbers before it became one and since, from stored rows only. */

const day = (d: string, clicks: number, impressions: number, position: number): QueryDaySums => ({ query: 'team chat', day: d, clicks, impressions, positionWeight: position * impressions })
const rank = (d: string, position: number | null): RankRow => ({ day: d, keywordId: 1, keyword: 'team chat', engine: 'google_organic_desktop', position, url: position === null ? null : 'https://k.de/chat', depth: 30 })

// Targeted at 10:00 in Google's day (America/Los_Angeles) on 2026-11-20.
const DECIDED = new Date('2026-11-20T18:00:00Z')
const DAYS = [day('2026-11-01', 1, 100, 20), day('2026-12-20', 10, 200, 6)]
const RANKS = [rank('2026-11-19', 50), rank('2026-11-21', 30), rank('2026-12-01', null), rank('2026-12-20', 8)]

describe('target keyword progress', () => {
  it('the targeted day is Google’s day; settled = the last complete day minus the re-pulled days, never past what is synced', () => {
    expect(targetedDayOf(new Date('2026-11-21T05:00:00Z'))).toBe('2026-11-20')
    expect(settledThrough(new Date('2026-12-16T10:00:00Z'), '2026-12-15')).toBe('2026-12-12')
    expect(settledThrough(new Date('2026-12-16T10:00:00Z'), '2026-12-10')).toBe('2026-12-10')
    expect(settledThrough(new Date('2026-12-16T10:00:00Z'), null)).toBeNull()
  })

  it('weeks start four weeks before the targeted day (weeks 1–4 are the before window) and run to the week holding today', () => {
    const w = progressWeeks('2026-11-20', '2027-01-10')
    expect(w[0]).toEqual({ from: '2026-10-23', to: '2026-10-29' })
    expect(w[3]).toEqual({ from: '2026-11-13', to: '2026-11-19' })
    expect(w[4]).toEqual({ from: '2026-11-20', to: '2026-11-26' })
    expect(w.at(-1)).toEqual({ from: '2027-01-08', to: '2027-01-14' })
    expect(w).toHaveLength(12)
    expect(progressWeeks('2024-01-01', '2027-01-10')).toHaveLength(PROGRESS_MAX_WEEKS)
  })

  it('compares the 28 days before with the latest 28 settled days, once those lie wholly after the targeted day', () => {
    const early = keywordProgress({
      decidedAt: DECIDED,
      now: new Date('2026-12-16T10:00:00Z'),
      coverage: { syncedFrom: '2025-08-01', settledThrough: '2026-12-12' },
      days: DAYS,
      ranks: RANKS,
      plans: [],
    })
    expect(early.targetedDay).toBe('2026-11-20')
    expect(early.google).toEqual({
      before: { from: '2026-10-23', to: '2026-11-19', metrics: { clicks: 1, impressions: 100, ctr: 0.01, position: 20 } },
      now: null,
      change: null,
      comparableFrom: '2026-12-18',
    })

    const later = keywordProgress({
      decidedAt: DECIDED,
      now: new Date('2027-01-10T20:00:00Z'),
      coverage: { syncedFrom: '2025-08-01', settledThrough: '2027-01-06' },
      days: DAYS,
      ranks: RANKS,
      plans: [{ id: 'p1', status: 'applied', createdAt: '2026-11-25T10:00:00.000Z', liveAt: '2026-11-26T09:00:00.000Z' }],
    })
    expect(later.google?.now).toEqual({ from: '2026-12-10', to: '2027-01-06', metrics: { clicks: 10, impressions: 200, ctr: 0.05, position: 6 } })
    expect(later.google?.change).toMatchObject({ clicks: 9, impressions: 100, position: -14 })
    expect(later.google?.change?.ctr).toBeCloseTo(0.04)
    // Ranks since the targeted day only: first, latest, best (a check that found none is not the best).
    expect(later.rank).toEqual({
      first: { day: '2026-11-21', position: 30, url: 'https://k.de/chat', depth: 30 },
      latest: { day: '2026-12-20', position: 8, url: 'https://k.de/chat', depth: 30 },
      best: { day: '2026-12-20', position: 8, url: 'https://k.de/chat', depth: 30 },
    })
    // Weekly: settled weeks carry Search Console's numbers (an empty week is zeros), the open week none.
    expect(later.weeks[1]).toEqual({ from: '2026-10-30', to: '2026-11-05', google: { clicks: 1, impressions: 100, ctr: 0.01, position: 20 }, rank: null })
    expect(later.weeks[4]).toEqual({ from: '2026-11-20', to: '2026-11-26', google: { clicks: 0, impressions: 0, ctr: null, position: null }, rank: { day: '2026-11-21', position: 30, depth: 30 } })
    expect(later.weeks[8]).toMatchObject({ from: '2026-12-18', to: '2026-12-24', google: { clicks: 10, impressions: 200 }, rank: { day: '2026-12-20', position: 8 } })
    expect(later.weeks.at(-1)).toMatchObject({ from: '2027-01-08', google: null, rank: null })
    expect(later.plans).toEqual([{ id: 'p1', status: 'applied', createdAt: '2026-11-25T10:00:00.000Z', liveAt: '2026-11-26T09:00:00.000Z' }])
  })

  it('no before window when the property’s numbers start later; no Search Console part without a property', () => {
    const late = keywordProgress({ decidedAt: DECIDED, now: new Date('2027-01-10T20:00:00Z'), coverage: { syncedFrom: '2026-11-01', settledThrough: '2027-01-06' }, days: DAYS, ranks: [], plans: [] })
    expect(late.google?.before).toBeNull()
    expect(late.google?.change).toBeNull()
    expect(late.google?.now?.metrics.clicks).toBe(10)
    expect(late.weeks[0]!.google).toBeNull()

    const none = keywordProgress({ decidedAt: DECIDED, now: new Date('2027-01-10T20:00:00Z'), coverage: null, days: null, ranks: RANKS, plans: [] })
    expect(none.google).toBeNull()
    expect(none.weeks.every((w) => w.google === null)).toBe(true)
    expect(none.rank.latest?.position).toBe(8)
  })
})
