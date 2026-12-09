import { BACKFILL_MONTHS, GOOGLE_DAY_TIME_ZONE, REPULL_DAYS, type Day, type DayRange } from '../types'
import { addDays, addMonths, dayIn } from './days'

/**
 * Which days a sync pulls.
 *
 * - The last day is Google's yesterday (Search Console days are Pacific time; today is never complete).
 * - First run (nothing stored yet): the whole 16 months Google keeps, ending yesterday.
 * - Every later run: from the day after the last stored day, but at least the last REPULL_DAYS days
 *   (Google still changes them), so a missed run catches up and the newest days settle.
 * - Never earlier than Google's 16 months: a property offline for longer resumes at Google's oldest day.
 */

/** Google's yesterday at `now`. */
export const lastCompleteDay = (now: Date): Day => addDays(dayIn(now, GOOGLE_DAY_TIME_ZONE), -1)

/** The oldest day Google still has when `end` is the newest. */
export const oldestKeptDay = (end: Day): Day => addDays(addMonths(end, -BACKFILL_MONTHS), 1)

export type SyncWindow = DayRange & { kind: 'backfill' | 'incremental' }

export function syncWindow(now: Date, syncedThrough: Day | null): SyncWindow {
  const to = lastCompleteDay(now)
  const oldest = oldestKeptDay(to)
  if (syncedThrough === null) return { kind: 'backfill', from: oldest, to }
  const next = addDays(syncedThrough, 1)
  const repull = addDays(to, -(REPULL_DAYS - 1))
  const from = next < repull ? next : repull
  return { kind: 'incremental', from: from < oldest ? oldest : from, to }
}
