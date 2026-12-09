import { GOOGLE_DAY_TIME_ZONE, SYNC_STALE_MS, type SearchConsoleProperty } from '../types'
import { dayIn } from './days'
import { syncProperty, type SyncDeps, type SyncOutcome } from './sync'

/**
 * When syncs run: only in the background, never inside a request. The module's tick (official.ts
 * start(), every SYNC_TICK_MS, outside any request) runs `runDueSyncs`; search_console.sync_now only
 * records a request on the property (store.requestSync), which the next tick picks up.
 *
 * A property is due when
 *  - it was never synced (a property just added starts its 16-month backfill), or
 *  - someone asked (sync_now), or
 *  - no sync started yet on Google's current day (the daily run; a failed sync is tried again the
 *    next day, or at once with sync_now);
 * and no sync of it is running (a running sync older than SYNC_STALE_MS counts as dead).
 */

export function isDue(p: SearchConsoleProperty, now: Date): boolean {
  const s = p.lastSync
  if (s?.status === 'running' && now.getTime() - s.startedAt.getTime() < SYNC_STALE_MS) return false
  if (s === null || p.syncRequestedAt !== null) return true
  return dayIn(s.startedAt, GOOGLE_DAY_TIME_ZONE) < dayIn(now, GOOGLE_DAY_TIME_ZONE)
}

export type DueOutcome = SyncOutcome | { status: 'failed'; propertyId: string; error: string }

/**
 * One background pass: every due property, one after the other. One property's failure does not
 * stop the others; it is recorded on that property (search_console.status shows it) and returned.
 */
export async function runDueSyncs(deps: SyncDeps): Promise<DueOutcome[]> {
  const out: DueOutcome[] = []
  for (const p of await deps.store.properties()) {
    if (!isDue(p, deps.now())) continue
    try {
      out.push(await syncProperty(deps, p.id))
    } catch (err) {
      out.push({ status: 'failed', propertyId: p.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}
