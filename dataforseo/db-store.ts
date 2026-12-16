import type postgres from 'postgres'
import {
  DEFAULT_DFS_SETTINGS,
  DFS_LEASE_STALE_MS,
  type DfsConnection,
  type DfsJob,
  type DfsSchedule,
  type DfsSettings,
  type DfsStore,
  type GeoCheckInput,
  type GeoCheckRow,
  type GeoEngine,
  type GeoQuestionInput,
  type GeoQuestionRow,
  type KeywordFilter,
  type KeywordMetrics,
  type KeywordRow,
  type KeywordStatus,
  type MonthVolume,
  type Place,
  type RankRow,
  type ResearchRow,
  type RunRecord,
  type SerpTaskRow,
  type Spend,
  type SpendLine,
} from './types'

/**
 * The DfsStore over the module's own tables (migrations/0005_dataforseo.sql) on the module role's
 * connection (search_path = mod_search_console). Semantics: dataforseo/types.ts; spec:
 * dataforseo/store-contract.ts. Ids travel as int (bigserial cast), days as `date::text`, money as float8.
 */

type KeywordDbRow = {
  id: number
  keyword: string
  location_code: number
  language_code: string
  status: KeywordStatus
  decided_by: string | null
  decided_at: Date | null
  created_at: Date
  search_volume: number | null
  competition: string | null
  cpc: number | null
  keyword_difficulty: number | null
  main_intent: string | null
  metrics_at: Date | null
}

const KEYWORD_COLUMNS = `id::int, keyword, location_code, language_code, status, decided_by, decided_at, created_at,
  search_volume, competition, cpc, keyword_difficulty, main_intent, metrics_at`

const toKeyword = (r: KeywordDbRow): KeywordRow => ({
  id: r.id,
  keyword: r.keyword,
  locationCode: r.location_code,
  languageCode: r.language_code,
  status: r.status,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at,
  createdAt: r.created_at,
  searchVolume: r.search_volume,
  competition: r.competition,
  cpc: r.cpc,
  keywordDifficulty: r.keyword_difficulty,
  mainIntent: r.main_intent,
  metricsAt: r.metrics_at,
})

type ResearchDbRow = { id: number; seeds: string[]; location_code: number; language_code: string; requested_by: string; at: Date; found: number; cost_usd: number; charged_eur: number }
const toResearch = (r: ResearchDbRow): ResearchRow => ({
  id: r.id,
  seeds: r.seeds,
  locationCode: r.location_code,
  languageCode: r.language_code,
  requestedBy: r.requested_by,
  at: r.at,
  found: r.found,
  costUsd: r.cost_usd,
  chargedEur: r.charged_eur,
})

type QuestionDbRow = { id: number; question: string; location_code: number; language_code: string; active: boolean }
const toQuestion = (r: QuestionDbRow): GeoQuestionRow => ({ id: r.id, question: r.question, locationCode: r.location_code, languageCode: r.language_code, active: r.active })

export class PgDfsStore implements DfsStore {
  constructor(private readonly sql: postgres.Sql) {}

  async connection(): Promise<DfsConnection | null> {
    const [r] = await this.sql<{ mode: string; login: string | null; credentials_sealed: string | null; connected_by: string; connected_at: Date }[]>`
      SELECT mode, login, credentials_sealed, connected_by, connected_at FROM dfs_connection WHERE id = 1`
    if (!r) return null
    if (r.mode === 'managed') return { mode: 'managed', connectedBy: r.connected_by, connectedAt: r.connected_at }
    // The table's CHECK ties a login to `own`; anything else is a row this code does not know.
    if (r.mode !== 'own' || r.login === null || r.credentials_sealed === null) throw new Error(`dfs_connection: a row in mode ${r.mode} without its login`)
    return { mode: 'own', login: r.login, credentialsSealed: r.credentials_sealed, connectedBy: r.connected_by, connectedAt: r.connected_at }
  }

  async setConnection(c: DfsConnection) {
    const login = c.mode === 'own' ? c.login : null
    const sealed = c.mode === 'own' ? c.credentialsSealed : null
    await this.sql`
      INSERT INTO dfs_connection (id, mode, login, credentials_sealed, connected_by, connected_at)
      VALUES (1, ${c.mode}, ${login}, ${sealed}, ${c.connectedBy}, ${c.connectedAt})
      ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, login = EXCLUDED.login, credentials_sealed = EXCLUDED.credentials_sealed,
        connected_by = EXCLUDED.connected_by, connected_at = EXCLUDED.connected_at`
  }

  async deleteConnection() {
    return (await this.sql`DELETE FROM dfs_connection WHERE id = 1 RETURNING id`).length === 1
  }

  async settings(): Promise<DfsSettings> {
    const [r] = await this.sql<
      {
        monthly_limit_usd: number | null
        monthly_limit_eur: number | null
        target_domain: string | null
        location_code: number | null
        language_code: string | null
        track_ranks: boolean
        rank_depth: number
        geo_engines: GeoEngine[]
        llm_responses_model: string | null
        updated_by: string | null
        updated_at: Date | null
      }[]
    >`SELECT monthly_limit_usd::float8, monthly_limit_eur::float8, target_domain, location_code, language_code, track_ranks, rank_depth, geo_engines,
        llm_responses_model, updated_by, updated_at FROM dfs_settings WHERE id = 1`
    if (!r) return { ...DEFAULT_DFS_SETTINGS }
    return {
      monthlyLimitUsd: r.monthly_limit_usd,
      monthlyLimitEur: r.monthly_limit_eur,
      targetDomain: r.target_domain,
      locationCode: r.location_code,
      languageCode: r.language_code,
      trackRanks: r.track_ranks,
      rankDepth: r.rank_depth,
      geoEngines: r.geo_engines,
      llmResponsesModel: r.llm_responses_model,
      updatedBy: r.updated_by,
      updatedAt: r.updated_at,
    }
  }

  async saveSettings(s: DfsSettings) {
    await this.sql`
      INSERT INTO dfs_settings (id, monthly_limit_usd, monthly_limit_eur, target_domain, location_code, language_code, track_ranks, rank_depth, geo_engines,
        llm_responses_model, updated_by, updated_at)
      VALUES (1, ${s.monthlyLimitUsd}, ${s.monthlyLimitEur}, ${s.targetDomain}, ${s.locationCode}, ${s.languageCode}, ${s.trackRanks}, ${s.rankDepth},
        ${this.sql.array(s.geoEngines)}::text[], ${s.llmResponsesModel}, ${s.updatedBy}, ${s.updatedAt})
      ON CONFLICT (id) DO UPDATE SET monthly_limit_usd = EXCLUDED.monthly_limit_usd, monthly_limit_eur = EXCLUDED.monthly_limit_eur, target_domain = EXCLUDED.target_domain,
        location_code = EXCLUDED.location_code, language_code = EXCLUDED.language_code, track_ranks = EXCLUDED.track_ranks,
        rank_depth = EXCLUDED.rank_depth, geo_engines = EXCLUDED.geo_engines, llm_responses_model = EXCLUDED.llm_responses_model,
        updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`
  }

  async schedule(): Promise<DfsSchedule> {
    const [r] = await this.sql<
      { ranks_day: string | null; geo_week: string | null; collect_at: Date | null; requested: DfsJob[]; running_since: Date | null; last_runs: Partial<Record<DfsJob, RunRecord>> }[]
    >`SELECT ranks_day::text, geo_week, collect_at, requested, running_since, last_runs FROM dfs_schedule WHERE id = 1`
    if (!r) return { ranksDay: null, geoWeek: null, collectAt: null, requested: [], runningSince: null, lastRuns: {} }
    return { ranksDay: r.ranks_day, geoWeek: r.geo_week, collectAt: r.collect_at, requested: r.requested, runningSince: r.running_since, lastRuns: r.last_runs }
  }

  async requestJobs(jobs: DfsJob[]) {
    await this.sql`
      INSERT INTO dfs_schedule (id) VALUES (1) ON CONFLICT (id) DO NOTHING`
    await this.sql`
      UPDATE dfs_schedule SET requested = ARRAY(SELECT DISTINCT unnest(requested || ${this.sql.array(jobs)}::text[])) WHERE id = 1`
  }

  async beginRun(at: Date) {
    const stale = new Date(at.getTime() - DFS_LEASE_STALE_MS)
    const rows = await this.sql`
      UPDATE dfs_schedule SET running_since = ${at}
      WHERE id = 1 AND (running_since IS NULL OR running_since < ${stale}) RETURNING id`
    return rows.length === 1
  }

  async finishRun(done: { ranksDay?: string; geoWeek?: string; collectAt?: Date; ran: DfsJob[]; outcomes: Partial<Record<DfsJob, RunRecord>> }) {
    await this.sql`
      UPDATE dfs_schedule SET
        running_since = NULL,
        ranks_day = COALESCE(${done.ranksDay ?? null}::date, ranks_day),
        geo_week = COALESCE(${done.geoWeek ?? null}::text, geo_week),
        collect_at = COALESCE(${done.collectAt ?? null}::timestamptz, collect_at),
        requested = ARRAY(SELECT unnest(requested) EXCEPT SELECT unnest(${this.sql.array(done.ran)}::text[])),
        last_runs = last_runs || ${this.sql.json(done.outcomes as postgres.JSONValue)}::jsonb
      WHERE id = 1`
  }

  async rawGet(hash: string) {
    const [r] = await this.sql<{ response: unknown }[]>`SELECT response FROM dfs_raw WHERE hash = ${hash}`
    return r ? r.response : null
  }

  async record(e: { hash: string | null; endpoint: string; response: unknown; costUsd: number; chargedEur: number | null; at: Date }) {
    await this.sql.begin(async (tx) => {
      await tx`INSERT INTO dfs_spend (endpoint, cost_usd, charged_eur, at) VALUES (${e.endpoint}, ${e.costUsd}, ${e.chargedEur}, ${e.at})`
      if (e.hash !== null) {
        await tx`
          INSERT INTO dfs_raw (hash, endpoint, response, cost_usd, at)
          VALUES (${e.hash}, ${e.endpoint}, ${tx.json(e.response as postgres.JSONValue)}, ${e.costUsd}, ${e.at})
          ON CONFLICT (hash) DO NOTHING`
      }
    })
  }

  async spendSince(since: Date): Promise<Spend> {
    const [r] = await this.sql<Spend[]>`
      SELECT COALESCE(sum(cost_usd), 0)::float8 AS "costUsd",
        COALESCE(sum(cost_usd) FILTER (WHERE charged_eur IS NULL), 0)::float8 AS "ownUsd",
        COALESCE(sum(charged_eur), 0)::float8 AS "chargedEur"
      FROM dfs_spend WHERE at >= ${since}`
    if (!r) throw new Error('dfs_spend: the sum returned no row')
    return { costUsd: r.costUsd, ownUsd: r.ownUsd, chargedEur: r.chargedEur }
  }

  async spendByEndpoint(since: Date, until: Date | null): Promise<SpendLine[]> {
    return this.sql<SpendLine[]>`
      SELECT endpoint, CASE WHEN charged_eur IS NULL THEN 'own' ELSE 'managed' END AS mode, count(*)::int AS requests,
        sum(cost_usd)::float8 AS "costUsd", sum(charged_eur)::float8 AS "chargedEur"
      FROM dfs_spend WHERE at >= ${since} ${until ? this.sql`AND at < ${until}` : this.sql``}
      GROUP BY 1, 2 ORDER BY endpoint COLLATE "C", 2`.then((rows) => rows.map((r) => ({ ...r })))
  }

  async upsertKeywords(list: Array<Place & { keyword: string; metrics: KeywordMetrics | null }>, opts: { status: KeywordStatus; by: string | null; at: Date }) {
    const decided = opts.status !== 'idea'
    return this.sql.begin(async (tx) => {
      const out: KeywordRow[] = []
      for (const k of list) {
        const m = k.metrics
        const [r] = await tx.unsafe<KeywordDbRow[]>(
          `INSERT INTO dfs_keyword (keyword, location_code, language_code, status, decided_by, decided_at, created_at,
             search_volume, competition, cpc, keyword_difficulty, main_intent, metrics_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (keyword, location_code, language_code) DO UPDATE SET
             status = CASE WHEN $14::boolean THEN EXCLUDED.status ELSE dfs_keyword.status END,
             decided_by = CASE WHEN $14::boolean AND dfs_keyword.status <> EXCLUDED.status THEN EXCLUDED.decided_by ELSE dfs_keyword.decided_by END,
             decided_at = CASE WHEN $14::boolean AND dfs_keyword.status <> EXCLUDED.status THEN EXCLUDED.decided_at ELSE dfs_keyword.decided_at END,
             search_volume = COALESCE(EXCLUDED.search_volume, dfs_keyword.search_volume),
             competition = COALESCE(EXCLUDED.competition, dfs_keyword.competition),
             cpc = COALESCE(EXCLUDED.cpc, dfs_keyword.cpc),
             keyword_difficulty = COALESCE(EXCLUDED.keyword_difficulty, dfs_keyword.keyword_difficulty),
             main_intent = COALESCE(EXCLUDED.main_intent, dfs_keyword.main_intent),
             metrics_at = COALESCE(EXCLUDED.metrics_at, dfs_keyword.metrics_at)
           RETURNING ${KEYWORD_COLUMNS}`,
          [
            k.keyword,
            k.locationCode,
            k.languageCode,
            opts.status,
            decided ? opts.by : null,
            decided ? opts.at : null,
            opts.at,
            m?.searchVolume ?? null,
            m?.competition ?? null,
            m?.cpc ?? null,
            m?.keywordDifficulty ?? null,
            m?.mainIntent ?? null,
            m ? opts.at : null,
            decided,
          ] as never[],
        )
        if (!r) throw new Error(`dfs_keyword: storing "${k.keyword}" returned no row`)
        for (const v of m?.months ?? []) {
          await tx`
            INSERT INTO dfs_volume (keyword_id, year, month, search_volume) VALUES (${r.id}, ${v.year}, ${v.month}, ${v.searchVolume})
            ON CONFLICT (keyword_id, year, month) DO UPDATE SET search_volume = EXCLUDED.search_volume`
        }
        out.push(toKeyword(r))
      }
      return out
    })
  }

  async decide(ids: number[], status: KeywordStatus, by: string, at: Date) {
    if (ids.length === 0) return []
    const rows = await this.sql.unsafe<KeywordDbRow[]>(
      // A decision already in force keeps who made it and when (the target's progress counts from then).
      `UPDATE dfs_keyword SET status = $1,
         decided_by = CASE WHEN status = $1 THEN decided_by ELSE $2 END,
         decided_at = CASE WHEN status = $1 THEN decided_at ELSE $3 END
       WHERE id = ANY($4::bigint[]) RETURNING ${KEYWORD_COLUMNS}`,
      [status, by, at, ids] as never[],
    )
    return rows.map(toKeyword).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  }

  async keywords(f: KeywordFilter) {
    const where: string[] = []
    const params: unknown[] = []
    if (f.status) where.push(`status = $${params.push(f.status)}`)
    if (f.ids) where.push(`id = ANY($${params.push(f.ids)}::bigint[])`)
    if (f.researchId !== undefined) where.push(`id IN (SELECT keyword_id FROM dfs_research_keyword WHERE research_id = $${params.push(f.researchId)})`)
    const limit = f.limit !== undefined ? ` LIMIT $${params.push(f.limit)}` : ''
    const rows = await this.sql.unsafe<KeywordDbRow[]>(
      `SELECT ${KEYWORD_COLUMNS} FROM dfs_keyword ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY search_volume DESC NULLS LAST, keyword COLLATE "C", id${limit}`,
      params as never[],
    )
    return rows.map(toKeyword)
  }

  async months(keywordIds: number[]) {
    const out = new Map<number, MonthVolume[]>()
    if (keywordIds.length === 0) return out
    const rows = await this.sql.unsafe<{ keyword_id: number; year: number; month: number; search_volume: number | null }[]>(
      `SELECT keyword_id::int, year, month, search_volume FROM dfs_volume WHERE keyword_id = ANY($1::bigint[]) ORDER BY keyword_id, year, month`,
      [keywordIds] as never[],
    )
    for (const r of rows) out.set(r.keyword_id, [...(out.get(r.keyword_id) ?? []), { year: r.year, month: r.month, searchVolume: r.search_volume }])
    return out
  }

  async targetsStale(since: Date) {
    const rows = await this.sql.unsafe<KeywordDbRow[]>(
      `SELECT ${KEYWORD_COLUMNS} FROM dfs_keyword WHERE status = 'target' AND (metrics_at IS NULL OR metrics_at < $1) ORDER BY id`,
      [since] as never[],
    )
    return rows.map(toKeyword)
  }

  async addResearch(r: Omit<ResearchRow, 'id'>, keywordIds: number[]) {
    return this.sql.begin(async (tx) => {
      const [row] = await tx<ResearchDbRow[]>`
        INSERT INTO dfs_research (seeds, location_code, language_code, requested_by, at, found, cost_usd, charged_eur)
        VALUES (${tx.array(r.seeds)}::text[], ${r.locationCode}, ${r.languageCode}, ${r.requestedBy}, ${r.at}, ${r.found}, ${r.costUsd}, ${r.chargedEur})
        RETURNING id::int, seeds, location_code, language_code, requested_by, at, found, cost_usd, charged_eur`
      if (!row) throw new Error('dfs_research: insert returned no row')
      const links = [...new Set(keywordIds)].map((keyword_id) => ({ research_id: row.id, keyword_id }))
      if (links.length > 0) await tx`INSERT INTO dfs_research_keyword ${tx(links)}`
      return toResearch(row)
    })
  }

  async researches(limit: number) {
    const rows = await this.sql<ResearchDbRow[]>`
      SELECT id::int, seeds, location_code, language_code, requested_by, at, found, cost_usd, charged_eur
      FROM dfs_research ORDER BY at DESC, id DESC LIMIT ${limit}`
    return rows.map(toResearch)
  }

  async postedKeywordIds(day: string, engine: string) {
    const rows = await this.sql<{ keyword_id: number }[]>`SELECT keyword_id::int FROM dfs_serp_task WHERE day = ${day}::date AND engine = ${engine}`
    return new Set(rows.map((r) => r.keyword_id))
  }

  async addSerpTasks(rows: SerpTaskRow[], at: Date) {
    if (rows.length === 0) return
    await this.sql.begin(async (tx) => {
      for (const t of rows) {
        await tx`
          INSERT INTO dfs_serp_task (id, keyword_id, day, engine, depth, posted_at)
          VALUES (${t.id}, ${t.keywordId}, ${t.day}::date, ${t.engine}, ${t.depth}, ${at})`
      }
    })
  }

  async pendingSerpTasks() {
    return this.sql<SerpTaskRow[]>`
      SELECT id, keyword_id::int AS "keywordId", day::text, engine, depth FROM dfs_serp_task WHERE collected_at IS NULL ORDER BY posted_at, id`.then((rows) =>
      rows.map((r) => ({ ...r })),
    )
  }

  async saveRank(task: SerpTaskRow, rank: { position: number | null; url: string | null }, at: Date) {
    await this.sql.begin(async (tx) => {
      await tx`
        INSERT INTO dfs_rank (day, keyword_id, engine, position, url, depth, task_id)
        VALUES (${task.day}::date, ${task.keywordId}, ${task.engine}, ${rank.position}, ${rank.url}, ${task.depth}, ${task.id})
        ON CONFLICT (day, keyword_id, engine) DO UPDATE SET position = EXCLUDED.position, url = EXCLUDED.url, depth = EXCLUDED.depth, task_id = EXCLUDED.task_id`
      await tx`UPDATE dfs_serp_task SET collected_at = ${at} WHERE id = ${task.id}`
    })
  }

  async rankings(f: { keywordId?: number; from?: string; to?: string }) {
    return this.sql<RankRow[]>`
      SELECT r.day::text, r.keyword_id::int AS "keywordId", k.keyword, r.engine, r.position, r.url, r.depth
      FROM dfs_rank r JOIN dfs_keyword k ON k.id = r.keyword_id
      WHERE TRUE
        ${f.keywordId !== undefined ? this.sql`AND r.keyword_id = ${f.keywordId}` : this.sql``}
        ${f.from !== undefined ? this.sql`AND r.day >= ${f.from}::date` : this.sql``}
        ${f.to !== undefined ? this.sql`AND r.day <= ${f.to}::date` : this.sql``}
      ORDER BY r.day DESC, k.keyword COLLATE "C", r.engine`.then((rows) => rows.map((r) => ({ ...r })))
  }

  async latestRanks(keywordIds: number[]) {
    const out = new Map<number, RankRow>()
    if (keywordIds.length === 0) return out
    const rows = await this.sql.unsafe<RankRow[]>(
      `SELECT DISTINCT ON (r.keyword_id) r.day::text, r.keyword_id::int AS "keywordId", k.keyword, r.engine, r.position, r.url, r.depth
       FROM dfs_rank r JOIN dfs_keyword k ON k.id = r.keyword_id
       WHERE r.keyword_id = ANY($1::bigint[]) ORDER BY r.keyword_id, r.day DESC`,
      [keywordIds] as never[],
    )
    for (const r of rows) out.set(r.keywordId, { ...r })
    return out
  }

  async setGeoQuestions(list: GeoQuestionInput[], at: Date) {
    return this.sql.begin(async (tx) => {
      await tx`UPDATE dfs_geo_question SET active = false`
      for (const q of list) {
        await tx`
          INSERT INTO dfs_geo_question (question, location_code, language_code, active, created_at)
          VALUES (${q.question}, ${q.locationCode}, ${q.languageCode}, true, ${at})
          ON CONFLICT (question, location_code, language_code) DO UPDATE SET active = true`
      }
      const rows = await tx<QuestionDbRow[]>`
        SELECT id::int, question, location_code, language_code, active FROM dfs_geo_question WHERE active ORDER BY id`
      return rows.map(toQuestion)
    })
  }

  async geoQuestions(onlyActive: boolean) {
    const rows = await this.sql<QuestionDbRow[]>`
      SELECT id::int, question, location_code, language_code, active FROM dfs_geo_question
      ${onlyActive ? this.sql`WHERE active` : this.sql``} ORDER BY id`
    return rows.map(toQuestion)
  }

  async geoCheckedIds(week: string, engine: GeoEngine) {
    const rows = await this.sql<{ question_id: number }[]>`SELECT question_id::int FROM dfs_geo_check WHERE week = ${week} AND engine = ${engine}`
    return new Set(rows.map((r) => r.question_id))
  }

  async saveGeoCheck(c: GeoCheckInput, at: Date) {
    await this.sql`
      INSERT INTO dfs_geo_check (question_id, engine, week, status, model, mentioned, cited, cited_urls, answer_excerpt, at)
      VALUES (${c.questionId}, ${c.engine}, ${c.week}, ${c.status}, ${c.model}, ${c.mentioned}, ${c.cited}, ${this.sql.json(c.citedUrls)}, ${c.answerExcerpt}, ${at})
      ON CONFLICT (question_id, engine, week) DO UPDATE SET status = EXCLUDED.status, model = EXCLUDED.model, mentioned = EXCLUDED.mentioned,
        cited = EXCLUDED.cited, cited_urls = EXCLUDED.cited_urls, answer_excerpt = EXCLUDED.answer_excerpt, at = EXCLUDED.at`
  }

  async geoResults(f: { week?: string; questionId?: number }): Promise<GeoCheckRow[]> {
    const rows = await this.sql<
      { question_id: number; question: string; engine: GeoEngine; week: string; status: 'answered' | 'no_data'; model: string | null; mentioned: boolean | null; cited: boolean | null; cited_urls: string[]; answer_excerpt: string | null; at: Date }[]
    >`
      SELECT c.question_id::int, q.question, c.engine, c.week, c.status, c.model, c.mentioned, c.cited, c.cited_urls, c.answer_excerpt, c.at
      FROM dfs_geo_check c JOIN dfs_geo_question q ON q.id = c.question_id
      WHERE TRUE
        ${f.week !== undefined ? this.sql`AND c.week = ${f.week}` : this.sql``}
        ${f.questionId !== undefined ? this.sql`AND c.question_id = ${f.questionId}` : this.sql``}
      ORDER BY c.week DESC, c.question_id, c.engine`
    return rows.map((r) => ({
      questionId: r.question_id,
      question: r.question,
      engine: r.engine,
      week: r.week,
      status: r.status,
      model: r.model,
      mentioned: r.mentioned,
      cited: r.cited,
      citedUrls: r.cited_urls,
      answerExcerpt: r.answer_excerpt,
      at: r.at,
    }))
  }
}
