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

/** Code-point order, as Postgres sorts with COLLATE "C". */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** An in-memory DfsStore with the Postgres store's semantics (specs). */
export class InMemoryDfsStore implements DfsStore {
  conn: DfsConnection | null = null
  sett: DfsSettings = { ...DEFAULT_DFS_SETTINGS }
  sched: DfsSchedule = { ranksDay: null, geoWeek: null, collectAt: null, requested: [], runningSince: null, lastRuns: {} }
  readonly raw = new Map<string, unknown>()
  readonly spend: Array<{ endpoint: string; costUsd: number; chargedEur: number | null; at: Date }> = []
  readonly kw: KeywordRow[] = []
  readonly vol = new Map<number, MonthVolume[]>()
  readonly research: ResearchRow[] = []
  readonly researchKeywords = new Map<number, Set<number>>()
  readonly tasks: Array<SerpTaskRow & { postedAt: Date; collectedAt: Date | null }> = []
  readonly ranks: Array<Omit<RankRow, 'keyword'> & { taskId: string }> = []
  readonly questions: GeoQuestionRow[] = []
  readonly checks: Array<GeoCheckInput & { at: Date }> = []
  private seq = 0

  async connection() {
    return this.conn ? { ...this.conn } : null
  }
  async setConnection(c: DfsConnection) {
    this.conn = { ...c }
  }
  async deleteConnection() {
    const had = this.conn !== null
    this.conn = null
    return had
  }

  async settings() {
    return { ...this.sett, geoEngines: [...this.sett.geoEngines] }
  }
  async saveSettings(s: DfsSettings) {
    this.sett = { ...s, geoEngines: [...s.geoEngines] }
  }

  async schedule() {
    return { ...this.sched, requested: [...this.sched.requested], lastRuns: { ...this.sched.lastRuns } }
  }
  async requestJobs(jobs: DfsJob[]) {
    this.sched.requested = [...new Set([...this.sched.requested, ...jobs])]
  }
  async beginRun(at: Date) {
    if (this.sched.runningSince && this.sched.runningSince.getTime() >= at.getTime() - DFS_LEASE_STALE_MS) return false
    this.sched.runningSince = at
    return true
  }
  async finishRun(done: { ranksDay?: string; geoWeek?: string; collectAt?: Date; ran: DfsJob[]; outcomes: Partial<Record<DfsJob, RunRecord>> }) {
    this.sched = {
      ranksDay: done.ranksDay ?? this.sched.ranksDay,
      geoWeek: done.geoWeek ?? this.sched.geoWeek,
      collectAt: done.collectAt ?? this.sched.collectAt,
      requested: this.sched.requested.filter((j) => !done.ran.includes(j)),
      runningSince: null,
      lastRuns: { ...this.sched.lastRuns, ...done.outcomes },
    }
  }

  async rawGet(hash: string) {
    return this.raw.has(hash) ? structuredClone(this.raw.get(hash)) : null
  }
  async record(e: { hash: string | null; endpoint: string; response: unknown; costUsd: number; chargedEur: number | null; at: Date }) {
    this.spend.push({ endpoint: e.endpoint, costUsd: e.costUsd, chargedEur: e.chargedEur, at: e.at })
    if (e.hash !== null && !this.raw.has(e.hash)) this.raw.set(e.hash, structuredClone(e.response))
  }
  async spendSince(since: Date): Promise<Spend> {
    const lines = this.spend.filter((s) => s.at >= since)
    return {
      costUsd: lines.reduce((sum, s) => sum + s.costUsd, 0),
      ownUsd: lines.filter((s) => s.chargedEur === null).reduce((sum, s) => sum + s.costUsd, 0),
      chargedEur: lines.reduce((sum, s) => sum + (s.chargedEur ?? 0), 0),
    }
  }
  async spendByEndpoint(since: Date, until: Date | null): Promise<SpendLine[]> {
    const by = new Map<string, SpendLine>()
    for (const s of this.spend) {
      if (s.at < since || (until && s.at >= until)) continue
      const mode = s.chargedEur === null ? 'own' : 'managed'
      const key = `${s.endpoint}|${mode}`
      const l = by.get(key) ?? { endpoint: s.endpoint, mode, requests: 0, costUsd: 0, chargedEur: null }
      by.set(key, { ...l, requests: l.requests + 1, costUsd: l.costUsd + s.costUsd, chargedEur: s.chargedEur === null ? null : (l.chargedEur ?? 0) + s.chargedEur })
    }
    return [...by.values()].sort((a, b) => cmp(a.endpoint, b.endpoint) || cmp(a.mode, b.mode))
  }

  async upsertKeywords(list: Array<Place & { keyword: string; metrics: KeywordMetrics | null }>, opts: { status: KeywordStatus; by: string | null; at: Date }) {
    const decided = opts.status !== 'idea'
    return list.map((k) => {
      let row = this.kw.find((x) => x.keyword === k.keyword && x.locationCode === k.locationCode && x.languageCode === k.languageCode)
      if (!row) {
        row = {
          id: ++this.seq,
          keyword: k.keyword,
          locationCode: k.locationCode,
          languageCode: k.languageCode,
          status: opts.status,
          decidedBy: decided ? opts.by : null,
          decidedAt: decided ? opts.at : null,
          createdAt: opts.at,
          searchVolume: null,
          competition: null,
          cpc: null,
          keywordDifficulty: null,
          mainIntent: null,
          metricsAt: null,
        }
        this.kw.push(row)
      } else if (decided && row.status !== opts.status) {
        row.status = opts.status
        row.decidedBy = opts.by
        row.decidedAt = opts.at
      }
      const m = k.metrics
      if (m) {
        row.searchVolume = m.searchVolume ?? row.searchVolume
        row.competition = m.competition ?? row.competition
        row.cpc = m.cpc ?? row.cpc
        row.keywordDifficulty = m.keywordDifficulty ?? row.keywordDifficulty
        row.mainIntent = m.mainIntent ?? row.mainIntent
        row.metricsAt = opts.at
        const months = new Map((this.vol.get(row.id) ?? []).map((v) => [`${v.year}-${v.month}`, v]))
        for (const v of m.months) months.set(`${v.year}-${v.month}`, { ...v })
        this.vol.set(row.id, [...months.values()].sort((a, b) => a.year - b.year || a.month - b.month))
      }
      return { ...row }
    })
  }

  async decide(ids: number[], status: KeywordStatus, by: string, at: Date) {
    const out: KeywordRow[] = []
    for (const id of ids) {
      const row = this.kw.find((x) => x.id === id)
      if (!row) continue
      if (row.status !== status) {
        row.status = status
        row.decidedBy = by
        row.decidedAt = at
      }
      out.push({ ...row })
    }
    return out
  }

  async keywords(f: KeywordFilter) {
    const inResearch = f.researchId !== undefined ? (this.researchKeywords.get(f.researchId) ?? new Set<number>()) : null
    const rows = this.kw
      .filter((k) => (!f.status || k.status === f.status) && (!f.ids || f.ids.includes(k.id)) && (!inResearch || inResearch.has(k.id)))
      .sort((a, b) => (b.searchVolume ?? -1) - (a.searchVolume ?? -1) || cmp(a.keyword, b.keyword) || a.id - b.id)
      .map((k) => ({ ...k }))
    return f.limit !== undefined ? rows.slice(0, f.limit) : rows
  }

  async months(keywordIds: number[]) {
    const out = new Map<number, MonthVolume[]>()
    for (const id of keywordIds) {
      const v = this.vol.get(id)
      if (v && v.length) out.set(id, v.map((x) => ({ ...x })))
    }
    return out
  }

  async targetsStale(since: Date) {
    return this.kw.filter((k) => k.status === 'target' && (k.metricsAt === null || k.metricsAt < since)).sort((a, b) => a.id - b.id).map((k) => ({ ...k }))
  }

  async addResearch(r: Omit<ResearchRow, 'id'>, keywordIds: number[]) {
    const row = { ...r, seeds: [...r.seeds], id: ++this.seq }
    this.research.push(row)
    this.researchKeywords.set(row.id, new Set(keywordIds))
    return { ...row }
  }
  async researches(limit: number) {
    return [...this.research].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id - a.id).slice(0, limit).map((r) => ({ ...r }))
  }

  async postedKeywordIds(day: string, engine: string) {
    return new Set(this.tasks.filter((t) => t.day === day && t.engine === engine).map((t) => t.keywordId))
  }
  async addSerpTasks(rows: SerpTaskRow[], at: Date) {
    for (const t of rows) {
      if (this.tasks.some((x) => x.id === t.id || (x.keywordId === t.keywordId && x.day === t.day && x.engine === t.engine)))
        throw new Error(`dfs_serp_task: duplicate ${t.id}`)
      this.tasks.push({ ...t, postedAt: at, collectedAt: null })
    }
  }
  async pendingSerpTasks() {
    return this.tasks.filter((t) => t.collectedAt === null).map(({ id, keywordId, day, engine, depth }) => ({ id, keywordId, day, engine, depth }))
  }
  async saveRank(task: SerpTaskRow, rank: { position: number | null; url: string | null }, at: Date) {
    const i = this.ranks.findIndex((r) => r.day === task.day && r.keywordId === task.keywordId && r.engine === task.engine)
    const row = { day: task.day, keywordId: task.keywordId, engine: task.engine, position: rank.position, url: rank.url, depth: task.depth, taskId: task.id }
    if (i >= 0) this.ranks[i] = row
    else this.ranks.push(row)
    const t = this.tasks.find((x) => x.id === task.id)
    if (t) t.collectedAt = at
  }
  private withKeyword(r: (typeof this.ranks)[number]): RankRow {
    const { taskId: _taskId, ...rest } = r
    return { ...rest, keyword: this.kw.find((k) => k.id === r.keywordId)?.keyword ?? '' }
  }
  async rankings(f: { keywordId?: number; from?: string; to?: string }) {
    return this.ranks
      .filter((r) => (f.keywordId === undefined || r.keywordId === f.keywordId) && (f.from === undefined || r.day >= f.from) && (f.to === undefined || r.day <= f.to))
      .map((r) => this.withKeyword(r))
      .sort((a, b) => cmp(b.day, a.day) || cmp(a.keyword, b.keyword) || cmp(a.engine, b.engine))
  }
  async latestRanks(keywordIds: number[]) {
    const out = new Map<number, RankRow>()
    for (const r of this.ranks) {
      if (!keywordIds.includes(r.keywordId)) continue
      const known = out.get(r.keywordId)
      if (!known || r.day > known.day) out.set(r.keywordId, this.withKeyword(r))
    }
    return out
  }

  async setGeoQuestions(list: GeoQuestionInput[], _at: Date) {
    for (const q of this.questions) q.active = false
    for (const q of list) {
      const known = this.questions.find((x) => x.question === q.question && x.locationCode === q.locationCode && x.languageCode === q.languageCode)
      if (known) known.active = true
      else this.questions.push({ ...q, id: ++this.seq, active: true })
    }
    return this.geoQuestions(true)
  }
  async geoQuestions(onlyActive: boolean) {
    return this.questions.filter((q) => !onlyActive || q.active).sort((a, b) => a.id - b.id).map((q) => ({ ...q }))
  }
  async geoCheckedIds(week: string, engine: GeoEngine) {
    return new Set(this.checks.filter((c) => c.week === week && c.engine === engine).map((c) => c.questionId))
  }
  async saveGeoCheck(row: GeoCheckInput, at: Date) {
    const i = this.checks.findIndex((c) => c.questionId === row.questionId && c.engine === row.engine && c.week === row.week)
    const next = { ...row, citedUrls: [...row.citedUrls], at }
    if (i >= 0) this.checks[i] = next
    else this.checks.push(next)
  }
  async geoResults(f: { week?: string; questionId?: number }): Promise<GeoCheckRow[]> {
    return this.checks
      .filter((c) => (f.week === undefined || c.week === f.week) && (f.questionId === undefined || c.questionId === f.questionId))
      .map((c) => ({ ...c, citedUrls: [...c.citedUrls], question: this.questions.find((q) => q.id === c.questionId)?.question ?? '' }))
      .sort((a, b) => cmp(b.week, a.week) || a.questionId - b.questionId || cmp(a.engine, b.engine))
  }
}
