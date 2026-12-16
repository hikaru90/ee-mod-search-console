import { addSums, emptySums, finalize, type Metrics } from '../metrics'
import { addDays, dayIn } from '../sync/days'
import { lastCompleteDay } from '../sync/window'
import { GOOGLE_DAY_TIME_ZONE, REPULL_DAYS, type Day, type DayRange, type QueryDaySums, type Sums } from '../types'
import type { RankRow } from './types'

/**
 * How each target keyword is doing since the company decided to rank for it (owner 2026-12-16: "the seo
 * tool has to keep track of the improvements for target keywords"). Numbers only, nothing judged:
 *
 *  - Search Console, exactly that query across the site: the 28 days before the day it became a target
 *    (before) against the latest 28 settled days (now: Google still changes the last REPULL_DAYS), and
 *    the change (now − before). `now` waits until its 28 days all lie after that day, so a comparison never
 *    mixes days before and after the decision; the weekly line shows the way there meanwhile.
 *  - DataForSEO's rank (targets with rank tracking on): the first one checked since it became a target,
 *    the latest and the best.
 *  - Week by week from four weeks before the decision (the grid starts on the first day of `before`, so
 *    weeks 1–4 are exactly the before window): Search Console's numbers of each fully settled week and
 *    the last rank checked in it.
 *  - The keyword plans made for it and when their change went live (plans/), so a step shows next to
 *    what followed it.
 *
 * Everything is read from stored rows: Search Console's days (kept by the module beyond Google's 16
 * months) and the ranks; nothing is stored for it, so it never drifts from them.
 */

export const PROGRESS_WINDOW_DAYS = 28
/** The weekly line keeps the newest weeks only (a year and a bit). */
export const PROGRESS_MAX_WEEKS = 60

export type RankPoint = { day: string; position: number | null; url: string | null; depth: number }
export type Window = DayRange & { metrics: Metrics }
export type ProgressChange = {
  clicks: number
  impressions: number
  /** now − before; null when either window has no impressions. */
  ctr: number | null
  /** now − before: negative = moved up (closer to 1); null when either window has no impressions. */
  position: number | null
}
export type ProgressWeek = DayRange & {
  /** Search Console's numbers for the week; null while the week is not settled and synced yet, or no Google property. */
  google: Metrics | null
  /** The last rank checked in the week; null when none was. */
  rank: { day: string; position: number | null; depth: number } | null
}
export type ProgressPlan = { id: string; status: string; createdAt: string; liveAt: string | null }

export type KeywordProgress = {
  /** The day (Google's day, as Search Console counts) the keyword became a target. */
  targetedDay: Day
  google: {
    /** The 28 days before targetedDay; null when the property's numbers do not reach back that far. */
    before: Window | null
    /** The latest 28 settled days; null until they all lie after targetedDay (`comparableFrom`). */
    now: Window | null
    change: ProgressChange | null
    /** The first day whose numbers can end a `now` window that lies wholly after targetedDay. */
    comparableFrom: Day
  } | null
  rank: { first: RankPoint | null; latest: RankPoint | null; best: RankPoint | null }
  weeks: ProgressWeek[]
  plans: ProgressPlan[]
}

/** What the property's stored numbers cover: synced days, and the last one that is settled and synced. */
export type Coverage = { syncedFrom: Day | null; settledThrough: Day | null }

/** The last day Search Console's numbers are settled (Google re-reports the last REPULL_DAYS) and synced. */
export function settledThrough(now: Date, syncedThrough: Day | null): Day | null {
  if (syncedThrough === null) return null
  const settled = addDays(lastCompleteDay(now), -REPULL_DAYS)
  return syncedThrough < settled ? syncedThrough : settled
}

/** The day a target was decided, as Google counts days. */
export const targetedDayOf = (decidedAt: Date): Day => dayIn(decidedAt, GOOGLE_DAY_TIME_ZONE)

/** The weekly grid from four weeks before the decision to the week holding `today`, the newest PROGRESS_MAX_WEEKS. */
export function progressWeeks(targetedDay: Day, today: Day): DayRange[] {
  const out: DayRange[] = []
  for (let from = addDays(targetedDay, -PROGRESS_WINDOW_DAYS); from <= today; from = addDays(from, 7)) out.push({ from, to: addDays(from, 6) })
  return out.slice(-PROGRESS_MAX_WEEKS)
}

const inRange = (day: string, r: DayRange): boolean => day >= r.from && day <= r.to

function sumIn(days: QueryDaySums[], r: DayRange): Sums {
  return days.filter((d) => inRange(d.day, r)).reduce<Sums>((acc, d) => addSums(acc, d), emptySums())
}

const point = (r: RankRow): RankPoint => ({ day: r.day, position: r.position, url: r.url, depth: r.depth })

/**
 * One target's progress. `days`: Search Console's rows of exactly its query per day (null: no Google
 * property); `ranks`: its ranks (any order); `plans`: the keyword plans made for it.
 */
export function keywordProgress(input: {
  decidedAt: Date
  now: Date
  coverage: Coverage | null
  days: QueryDaySums[] | null
  ranks: RankRow[]
  plans: ProgressPlan[]
}): KeywordProgress {
  const targetedDay = targetedDayOf(input.decidedAt)
  const today = dayIn(input.now, 'UTC')

  let google: KeywordProgress['google'] = null
  const settled = input.coverage?.settledThrough ?? null
  if (input.coverage && input.days) {
    const days = input.days
    const beforeRange = { from: addDays(targetedDay, -PROGRESS_WINDOW_DAYS), to: addDays(targetedDay, -1) }
    const syncedFrom = input.coverage.syncedFrom
    const before = syncedFrom !== null && syncedFrom <= beforeRange.from ? { ...beforeRange, metrics: finalize(sumIn(days, beforeRange)) } : null
    const nowRange = settled === null ? null : { from: addDays(settled, -(PROGRESS_WINDOW_DAYS - 1)), to: settled }
    const now = nowRange && nowRange.from > targetedDay ? { ...nowRange, metrics: finalize(sumIn(days, nowRange)) } : null
    const delta = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b)
    google = {
      before,
      now,
      change:
        before && now
          ? {
              clicks: now.metrics.clicks - before.metrics.clicks,
              impressions: now.metrics.impressions - before.metrics.impressions,
              ctr: delta(now.metrics.ctr, before.metrics.ctr),
              position: delta(now.metrics.position, before.metrics.position),
            }
          : null,
      comparableFrom: addDays(targetedDay, PROGRESS_WINDOW_DAYS),
    }
  }

  const since = [...input.ranks].filter((r) => r.day >= targetedDay).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  const found = since.filter((r) => r.position !== null)
  const best = found.reduce<RankRow | null>((b, r) => (b === null || r.position! < b.position! ? r : b), null)

  const weeks = progressWeeks(targetedDay, today).map((w) => {
    const last = since.filter((r) => inRange(r.day, w)).at(-1) ?? null
    return {
      ...w,
      google: input.days && settled !== null && w.to <= settled && (input.coverage?.syncedFrom ?? w.from) <= w.from ? finalize(sumIn(input.days, w)) : null,
      rank: last ? { day: last.day, position: last.position, depth: last.depth } : null,
    }
  })

  return {
    targetedDay,
    google,
    rank: { first: since[0] ? point(since[0]) : null, latest: since.at(-1) ? point(since.at(-1)!) : null, best: best ? point(best) : null },
    weeks,
    plans: input.plans,
  }
}
