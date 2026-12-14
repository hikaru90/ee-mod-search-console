import type postgres from 'postgres'
import type { KeywordPlanRecord, PlanPatch, PlanStatus, PlanStore, PlanSummary } from './types'

/**
 * The PlanStore over the module's own table (migrations/0004_keyword_plans.sql) on the module role's
 * connection (search_path = mod_search_console). Semantics: plans/types.ts; spec: plans/store-contract.ts.
 * The jsonb parts travel as they are (postgres.js parses jsonb; ISO strings inside stay strings).
 */

type Row = {
  id: string
  property_id: string
  keyword: string
  status: PlanStatus
  requested_by: string
  created_at: Date
  updated_at: Date
  started_at: Date | null
  finished_at: Date | null
  error: string | null
  plan?: KeywordPlanRecord['plan']
  verdict: KeywordPlanRecord['verdict']
  change?: KeywordPlanRecord['change']
  change_gap: KeywordPlanRecord['changeGap']
  applied: KeywordPlanRecord['applied']
  undo: KeywordPlanRecord['undo']
  recheck_at: Date | null
  recheck: KeywordPlanRecord['recheck']
  has_change?: boolean
}

const LIGHT = `id::text, property_id::text, keyword, status, requested_by, created_at, updated_at, started_at, finished_at, error,
  verdict, change_gap, applied, undo, recheck_at, recheck, change IS NOT NULL AS has_change`
const FULL = `id::text, property_id::text, keyword, status, requested_by, created_at, updated_at, started_at, finished_at, error,
  plan, verdict, change, change_gap, applied, undo, recheck_at, recheck`

const base = (r: Row) => ({
  id: r.id,
  propertyId: r.property_id,
  keyword: r.keyword,
  status: r.status,
  requestedBy: r.requested_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  error: r.error,
  verdict: r.verdict,
  changeGap: r.change_gap,
  applied: r.applied,
  undo: r.undo,
  recheckAt: r.recheck_at,
  recheck: r.recheck,
})
const toRecord = (r: Row): KeywordPlanRecord => ({ ...base(r), plan: r.plan ?? null, change: r.change ?? null })
const toSummary = (r: Row): PlanSummary => ({ ...base(r), hasChange: r.has_change === true })

/** Patch field → column; jsonb ones are sent as JSON. */
const COLUMNS: Record<keyof PlanPatch, { column: string; json: boolean }> = {
  status: { column: 'status', json: false },
  startedAt: { column: 'started_at', json: false },
  finishedAt: { column: 'finished_at', json: false },
  error: { column: 'error', json: false },
  plan: { column: 'plan', json: true },
  verdict: { column: 'verdict', json: true },
  change: { column: 'change', json: true },
  changeGap: { column: 'change_gap', json: true },
  applied: { column: 'applied', json: true },
  undo: { column: 'undo', json: true },
  recheckAt: { column: 'recheck_at', json: false },
  recheck: { column: 'recheck', json: true },
}

export class PgPlanStore implements PlanStore {
  constructor(private readonly sql: postgres.Sql) {}

  private async mustExist(id: string): Promise<void> {
    const [row] = await this.sql<{ id: string }[]>`SELECT id::text FROM keyword_plan WHERE id = ${id}`
    if (!row) throw new Error(`search-console: no keyword plan ${id}`)
  }

  async create(input: { propertyId: string; keyword: string; requestedBy: string }, at: Date) {
    const [p] = await this.sql<{ id: string }[]>`SELECT id::text FROM property WHERE id = ${input.propertyId}`
    if (!p) throw new Error(`search-console: no property ${input.propertyId}`)
    const rows = await this.sql.unsafe<Row[]>(
      `INSERT INTO keyword_plan (property_id, keyword, status, requested_by, created_at, updated_at) VALUES ($1, $2, 'queued', $3, $4, $4) RETURNING ${FULL}`,
      [input.propertyId, input.keyword, input.requestedBy, at],
    )
    return toRecord(rows[0]!)
  }

  async get(id: string) {
    const [r] = await this.sql.unsafe<Row[]>(`SELECT ${FULL} FROM keyword_plan WHERE id = $1`, [id])
    return r ? toRecord(r) : null
  }

  async list(propertyId: string, limit: number) {
    const rows = await this.sql.unsafe<Row[]>(`SELECT ${LIGHT} FROM keyword_plan WHERE property_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [propertyId, limit])
    return rows.map(toSummary)
  }

  async inStatus(statuses: readonly PlanStatus[]) {
    const rows = await this.sql.unsafe<Row[]>(`SELECT ${LIGHT} FROM keyword_plan WHERE status = ANY($1::text[]) ORDER BY created_at, id`, [[...statuses]])
    return rows.map(toSummary)
  }

  async update(id: string, patch: PlanPatch, at: Date, expect?: readonly PlanStatus[]) {
    const sets: string[] = []
    const params: unknown[] = []
    for (const [key, value] of Object.entries(patch) as [keyof PlanPatch, unknown][]) {
      if (value === undefined) continue
      const c = COLUMNS[key]
      // A jsonb parameter: postgres.js serializes the value itself (the column's type), so it goes as it is.
      params.push(value)
      sets.push(`${c.column} = $${params.length}${c.json ? '::jsonb' : ''}`)
    }
    params.push(at)
    sets.push(`updated_at = $${params.length}`)
    params.push(id)
    let where = `id = $${params.length}`
    if (expect) {
      params.push([...expect])
      where += ` AND status = ANY($${params.length}::text[])`
    }
    const rows = await this.sql.unsafe<Row[]>(`UPDATE keyword_plan SET ${sets.join(', ')} WHERE ${where} RETURNING ${FULL}`, params as postgres.ParameterOrJSON<never>[])
    if (rows.length === 1) return toRecord(rows[0]!)
    await this.mustExist(id)
    return null
  }

  async deploys() {
    const rows = await this.sql.unsafe<Row[]>(
      `SELECT ${LIGHT} FROM keyword_plan
       WHERE applied->'deploy'->>'state' IN ('queued', 'running') OR undo->'deploy'->>'state' IN ('queued', 'running')
       ORDER BY created_at, id`,
    )
    return rows.map(toSummary)
  }

  async claimDeploy(id: string, which: 'applied' | 'undo', at: Date) {
    // `which` is one of two literals: never input.
    const column = which === 'applied' ? 'applied' : 'undo'
    const rows = await this.sql.unsafe(
      `UPDATE keyword_plan
       SET ${column} = jsonb_set(jsonb_set(${column}, '{deploy,state}', '"running"'), '{deploy,startedAt}', to_jsonb($1::text)), updated_at = $2
       WHERE id = $3 AND ${column}->'deploy'->>'state' = 'queued'
       RETURNING id`,
      [at.toISOString(), at, id],
    )
    if (rows.length === 1) return true
    await this.mustExist(id)
    return false
  }

  async rechecksDue(at: Date) {
    const rows = await this.sql.unsafe<Row[]>(
      `SELECT ${LIGHT} FROM keyword_plan WHERE status = 'applied' AND recheck IS NULL AND recheck_at <= $1 ORDER BY created_at, id`,
      [at],
    )
    return rows.map(toSummary)
  }
}
