import { BACKFILL_MONTHS, GOOGLE_DAY_TIME_ZONE, REPULL_DAYS, type Day, type DayRange } from '../types'
import { addDays, addMonths, dayIn } from './days'

/**
 * Which days a sync pulls, and in what order.
 *
 * - The last day is Google's yesterday (Search Console days are Pacific time; today is never complete).
 * - First run (nothing stored yet): the whole 16 months Google keeps, newest first, so the default
 *   28-day view has numbers after the first chunk while older history fills in behind it.
 * - Every later run: first the incremental/catch-up window (from the day after the last stored day,
 *   at least the last REPULL_DAYS days, oldest first so syncedThrough advances without leaving a gap),
 *   then any remaining older backfill (from oldest up to syncedFrom - 1, newest first so syncedFrom
 *   moves backwards without leaving a gap).
 * - Never earlier than Google's 16 months: a property offline for longer resumes at Google's oldest day.
 */

/** Google's yesterday at `now`. */
export const lastCompleteDay = (now: Date): Day => addDays(dayIn(now, GOOGLE_DAY_TIME_ZONE), -1)

/** The oldest day Google still has when `end` is the newest. */
export const oldestKeptDay = (end: Day): Day => addDays(addMonths(end, -BACKFILL_MONTHS), 1)

export type SyncOrder = 'newest-first' | 'oldest-first'
export type SyncWindow = DayRange & { kind: 'backfill' | 'incremental' }
export type SyncSegment = SyncWindow & { order: SyncOrder }

export function syncWindows(now: Date, syncedFrom: Day | null, syncedThrough: Day | null): SyncSegment[] {
  const to = lastCompleteDay(now)
  const oldest = oldestKeptDay(to)
  if (syncedFrom === null || syncedThrough === null) return [{ kind: 'backfill', from: oldest, to, order: 'newest-first' }]
  const next = addDays(syncedThrough, 1)
  const repull = addDays(to, -(REPULL_DAYS - 1))
  const from = next < repull ? next : repull
  const out: SyncSegment[] = [{ kind: 'incremental', from: from < oldest ? oldest : from, to, order: 'oldest-first' }]
  if (syncedFrom > oldest) out.push({ kind: 'backfill', from: oldest, to: addDays(syncedFrom, -1), order: 'newest-first' })
  return out
}

/** Splits an inclusive day range into contiguous chunks of at most `chunkDays`, in `order`. */
export function chunkRange(from: Day, to: Day, chunkDays: number, order: SyncOrder): DayRange[] {
  if (from > to) return []
  const out: DayRange[] = []
  if (order === 'newest-first') {
    let end = to
    while (end >= from) {
      const start = addDays(end, -(chunkDays - 1))
      const clamped = start < from ? from : start
      out.push({ from: clamped, to: end })
      end = addDays(clamped, -1)
    }
    return out
  }
  let start = from
  while (start <= to) {
    const end = addDays(start, chunkDays - 1)
    const clamped = end > to ? to : end
    out.push({ from: start, to: clamped })
    start = addDays(clamped, 1)
  }
  return out
}
