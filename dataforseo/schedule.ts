import { toolErrorCode, toolErrorDetails } from 'eigen-sdk/official'
import { collectRanks, postRanks, runGeo, type JobDeps } from './jobs'
import { refreshTargets } from './research'
import { COLLECT_EVERY_MS, DFS_JOBS, isoWeek, limitOf, monthStart, RETRY_AFTER_MS, utcDay, type DfsJob, type RunRecord } from './types'

/**
 * DataForSEO's part of the SEO module's tick (official.ts, every minute, outside any request). Nothing
 * runs without a DataForSEO connection (the company's own login or eigenEnterprise's account) or without the
 * monthly limit of its mode (USD own, EUR managed). Otherwise, in this order:
 *  - collect: ready SERP tasks, at most every 10 minutes while some are pending (free; the first one
 *    10 minutes after they were posted);
 *  - ranks: today's SERP tasks for the targets, once a UTC day, when rank tracking is on;
 *  - refresh: the targets' numbers, whenever a target has none from this month (a new one, or the 1st);
 *  - geo: the GEO questions, once an ISO week, when an AI engine is chosen;
 * plus whatever search_console.dataforseo_run_now asked for. A failed job waits an hour, whatever failed
 * (a used-up credit too: the Keywords tab offers "Buy credit"; run_now asks
 * at once). Both blue/green slots tick: one UPDATE (beginRun) decides which one runs.
 */

export type DfsOutcome = { job: DfsJob } & RunRecord

export async function runDueDataForSeo(d: JobDeps): Promise<DfsOutcome[]> {
  const connection = await d.store.connection()
  if (!connection) return []
  const settings = await d.store.settings()
  if (limitOf(settings, connection.mode) === null) return []
  const now = d.now()
  const sched = await d.store.schedule()
  const waiting = (job: DfsJob): boolean => {
    const r = sched.lastRuns[job]
    return r !== undefined && !r.ok && now.getTime() - Date.parse(r.finishedAt) < RETRY_AFTER_MS
  }
  const due = new Set<DfsJob>(sched.requested)
  if (!waiting('collect') && (sched.collectAt === null || now.getTime() - sched.collectAt.getTime() >= COLLECT_EVERY_MS) && (await d.store.pendingSerpTasks()).length > 0)
    due.add('collect')
  if (settings.trackRanks && sched.ranksDay !== utcDay(now) && !waiting('ranks')) due.add('ranks')
  if (!waiting('refresh') && (await d.store.targetsStale(monthStart(now))).length > 0) due.add('refresh')
  if (settings.geoEngines.length > 0 && sched.geoWeek !== isoWeek(now) && !waiting('geo')) due.add('geo')
  if (due.size === 0) return []
  if (!(await d.store.beginRun(now))) return []

  const outcomes: Partial<Record<DfsJob, RunRecord>> = {}
  const done: { ranksDay?: string; geoWeek?: string; collectAt?: Date } = {}
  const out: DfsOutcome[] = []
  try {
    for (const job of DFS_JOBS) {
      if (!due.has(job)) continue
      const startedAt = d.now().toISOString()
      let record: RunRecord
      try {
        const result =
          job === 'collect' ? await collectRanks(d) : job === 'ranks' ? await postRanks(d) : job === 'refresh' ? await refreshTargets(d) : await runGeo(d)
        record = { startedAt, finishedAt: d.now().toISOString(), ok: true, result: result as Record<string, unknown>, error: null, code: null }
        if (job === 'collect') done.collectAt = now
        // Tasks just posted take minutes: their collection waits the usual interval.
        if (job === 'ranks') {
          done.ranksDay = utcDay(now)
          done.collectAt = now
        }
        if (job === 'geo') done.geoWeek = isoWeek(now)
      } catch (err) {
        // The refusal's reason (out_of_credit, spending_limit_reached, …) is kept so the Keywords tab says what to do.
        const reason = toolErrorDetails(err)?.reason
        record = {
          startedAt,
          finishedAt: d.now().toISOString(),
          ok: false,
          result: null,
          error: err instanceof Error ? err.message : String(err),
          code: toolErrorCode(err),
          reason: typeof reason === 'string' ? reason : null,
        }
      }
      outcomes[job] = record
      out.push({ job, ...record })
    }
  } finally {
    await d.store.finishRun({ ...done, ran: [...due], outcomes })
  }
  return out
}
