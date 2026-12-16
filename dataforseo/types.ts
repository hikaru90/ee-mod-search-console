/**
 * DataForSEO inside the SEO module (plan/phase-seo-modules.md §3.2, §3.3): the outside view of search,
 * either on the company's own DataForSEO account (mode `own`: its API login and password, sealed by the
 * host) or on eigenEnterprise's DataForSEO account (mode `managed`, decision S8: every request goes
 * through eigenEnterprise Cloud via the host's `hostedDataForSeoOf(ctx)` and is billed from the
 * company's prepaid credit at DataForSEO's price + the AI markup, in EUR). Ported from the
 * never-published hub module `company-modules/dataforseo` (core repo) and reshaped around what the owner
 * needs first (2026-12-15): "deciding for which [keywords] we want to rank and what the search volume
 * is", ranks second.
 *
 *  - Research: seed terms → keyword ideas with monthly search volume, cost per click, competition,
 *    difficulty and search intent (DataForSEO Labs keyword_ideas; seeds missing from the ideas get
 *    Google Ads search volume and Labs difficulty). Every keyword found is an `idea`.
 *  - Decide: a person marks a keyword `target` or `dismissed` (a human decision; no model decides).
 *    Targets get their numbers refreshed once a month and, when switched on, their rank checked daily.
 *  - GEO: questions asked of AI engines weekly (whether the target domain is cited), when switched on.
 *
 * Money: nothing is sent while no monthly limit is set; a paid request is refused once the month's
 * recorded spend reached it; answers are kept by request hash + period so a repeat is never paid twice.
 *
 * Shape (AGENTS.md "decision shape picks the engine"): no model anywhere. Search intent and difficulty
 * are DataForSEO's numbers, stored as they come; "on the target domain" is DNS-label structure.
 */

export const DFS_CREDENTIALS_SECRET = 'dataforseo-credentials'

/** DataForSEO's registry tools (dataforseo/tools.ts), in the search_console namespace. */
export const DFS_TOOL_NAMES = [
  'search_console.dataforseo_status',
  'search_console.dataforseo_connect',
  'search_console.dataforseo_use_managed',
  'search_console.dataforseo_disconnect',
  'search_console.dataforseo_settings_set',
  'search_console.dataforseo_spend',
  'search_console.dataforseo_prices',
  'search_console.dataforseo_run_now',
  'search_console.keyword_research',
  'search_console.keyword_researches',
  'search_console.keywords',
  'search_console.keywords_add',
  'search_console.keywords_decide',
  'search_console.keyword_rankings',
  'search_console.keyword_progress',
  'search_console.geo_questions',
  'search_console.geo_questions_set',
  'search_console.geo_results',
] as const

/**
 * Whose DataForSEO account answers: `own` = the company's API login (DataForSEO bills the company,
 * amounts in USD); `managed` = eigenEnterprise's account through the Cloud, billed from the credit (EUR as
 * charged). The money of a mode is its own: its limit, its spend.
 */
export const DFS_MODES = ['own', 'managed'] as const
export type DfsMode = (typeof DFS_MODES)[number]
export type DfsCurrency = 'USD' | 'EUR'
export const currencyOf = (mode: DfsMode): DfsCurrency => (mode === 'managed' ? 'EUR' : 'USD')

/** What a person decides about a keyword; research finds `idea`s. */
export const KEYWORD_STATUSES = ['idea', 'target', 'dismissed'] as const
export type KeywordStatus = (typeof KEYWORD_STATUSES)[number]

/** The AI engines a GEO question can be asked of, each one DataForSEO endpoint. */
export const GEO_ENGINES = ['chat_gpt_scraper', 'google_ai_overview', 'chat_gpt_responses'] as const
export type GeoEngine = (typeof GEO_ENGINES)[number]

/** SERP depth: DataForSEO bills per 10 results, so only multiples of 10. */
export const RANK_DEPTHS = [10, 20, 30, 50, 100] as const

/** The background jobs; run_now asks for some of them, the tick runs them. */
export const DFS_JOBS = ['collect', 'ranks', 'refresh', 'geo'] as const
export type DfsJob = (typeof DFS_JOBS)[number]

/** The rank engine every SERP task uses (Google organic, desktop). */
export const RANK_ENGINE = 'google_organic_desktop'

export const MAX_MONTHLY_LIMIT_USD = 10_000
export const MAX_MONTHLY_LIMIT_EUR = 10_000
/**
 * The monthly limit offered when a company switches to eigenEnterprise's data account (the admin confirms
 * or changes it; decision S6 still holds: nothing runs without one). €10 covers research, the monthly
 * refresh of a few hundred targets and daily ranks of about 100 targets at depth 10 with room to spare
 * (dataforseo/prices.ts), and stops a runaway GEO list early.
 */
export const DEFAULT_MANAGED_LIMIT_EUR = 10
export const MAX_SEEDS = 20
export const MAX_RESEARCH_IDEAS = 300
export const DEFAULT_RESEARCH_IDEAS = 100
export const MAX_KEYWORDS_PER_CALL = 1000
export const MAX_QUESTIONS = 100
export const KEYWORD_MAX_CHARS = 80
export const KEYWORD_MAX_WORDS = 10
export const QUESTION_MAX_CHARS = 250
/** A tick holding the lease longer than this is taken to have died. */
export const DFS_LEASE_STALE_MS = 2 * 60 * 60 * 1000
/** Ready SERP tasks are looked for at most this often (tasks_ready is free, but not a busy loop). */
export const COLLECT_EVERY_MS = 10 * 60 * 1000
/** A failed job waits this long before the tick tries it again (run_now asks at once). */
export const RETRY_AFTER_MS = 60 * 60 * 1000

/** Where research and tracking ask: a DataForSEO location code (2276 = Germany) and a language code (de). */
export type Place = { locationCode: number; languageCode: string }

export type DfsSettings = {
  /** The monthly limit on the company's own account (USD, as DataForSEO bills it); null: nothing runs in `own`. */
  monthlyLimitUsd: number | null
  /** The monthly limit on eigenEnterprise's account (EUR, as the credit is charged); null: nothing runs in `managed`. */
  monthlyLimitEur: number | null
  /** example.com: ranks and AI citations on it or a subdomain count as ours. */
  targetDomain: string | null
  locationCode: number | null
  languageCode: string | null
  trackRanks: boolean
  rankDepth: number
  geoEngines: GeoEngine[]
  /** The model LLM Responses asks (`gpt-4.1-mini`, …); chat_gpt_responses runs only with one. */
  llmResponsesModel: string | null
  updatedBy: string | null
  updatedAt: Date | null
}

export const DEFAULT_DFS_SETTINGS: DfsSettings = {
  monthlyLimitUsd: null,
  monthlyLimitEur: null,
  targetDomain: null,
  locationCode: null,
  languageCode: null,
  trackRanks: false,
  rankDepth: 10,
  geoEngines: [],
  llmResponsesModel: null,
  updatedBy: null,
  updatedAt: null,
}

/**
 * The DataForSEO connection: the company's own API login (shown) with its login + password sealed by the
 * host, or eigenEnterprise's account (no login stored; the host holds the box's token).
 */
export type DfsOwnConnection = { mode: 'own'; login: string; credentialsSealed: string; connectedBy: string; connectedAt: Date }
export type DfsManagedConnection = { mode: 'managed'; connectedBy: string; connectedAt: Date }
export type DfsConnection = DfsOwnConnection | DfsManagedConnection

/** The month's limit in the mode's own money (USD own, EUR managed). */
export const limitOf = (s: Pick<DfsSettings, 'monthlyLimitUsd' | 'monthlyLimitEur'>, mode: DfsMode): number | null =>
  mode === 'managed' ? s.monthlyLimitEur : s.monthlyLimitUsd

/**
 * `code`: the refusal's problem code; `reason`: its details' reason when it had one (spending_limit_reached,
 * out_of_credit, …), so the Keywords tab can say what to do (absent on runs recorded before 0.7.0).
 */
export type RunRecord = {
  startedAt: string
  finishedAt: string
  ok: boolean
  result: Record<string, unknown> | null
  error: string | null
  code: string | null
  reason?: string | null
}

export type DfsSchedule = {
  ranksDay: string | null
  geoWeek: string | null
  collectAt: Date | null
  requested: DfsJob[]
  runningSince: Date | null
  lastRuns: Partial<Record<DfsJob, RunRecord>>
}

/** A keyword's numbers as DataForSEO reported them (null: not reported). */
export type KeywordMetrics = {
  searchVolume: number | null
  /** LOW | MEDIUM | HIGH (competition for ads). */
  competition: string | null
  cpc: number | null
  keywordDifficulty: number | null
  mainIntent: string | null
  months: MonthVolume[]
}

export type MonthVolume = { year: number; month: number; searchVolume: number | null }

export type KeywordRow = Place & {
  id: number
  keyword: string
  status: KeywordStatus
  decidedBy: string | null
  decidedAt: Date | null
  createdAt: Date
  searchVolume: number | null
  competition: string | null
  cpc: number | null
  keywordDifficulty: number | null
  mainIntent: string | null
  metricsAt: Date | null
}

export type KeywordFilter = { status?: KeywordStatus; researchId?: number; ids?: number[]; limit?: number }

/** `costUsd`: DataForSEO's price of what the research sent; `chargedEur`: what it took from the credit (0 on the company's own account). */
export type ResearchRow = Place & { id: number; seeds: string[]; requestedBy: string; at: Date; found: number; costUsd: number; chargedEur: number }

export type SerpTaskRow = { id: string; keywordId: number; day: string; engine: string; depth: number }

export type RankRow = { day: string; keywordId: number; keyword: string; engine: string; position: number | null; url: string | null; depth: number }

export type GeoQuestionRow = Place & { id: number; question: string; active: boolean }
export type GeoQuestionInput = Place & { question: string }

export type GeoCheckInput = {
  questionId: number
  engine: GeoEngine
  week: string
  status: 'answered' | 'no_data'
  model: string | null
  mentioned: boolean | null
  cited: boolean | null
  citedUrls: string[]
  answerExcerpt: string | null
}
export type GeoCheckRow = GeoCheckInput & { question: string; at: Date }

/** Requests of one endpoint in one mode: DataForSEO's price (USD) and, managed, what the credit was charged (EUR; null own). */
export type SpendLine = { endpoint: string; mode: DfsMode; requests: number; costUsd: number; chargedEur: number | null }

/** Spend since a day: DataForSEO's price of every request, the part the company's own account paid (USD), the credit charged (EUR). */
export type Spend = { costUsd: number; ownUsd: number; chargedEur: number }

/** What a mode's limit is measured against: own USD, or the credit charged. */
export const spentOf = (s: Spend, mode: DfsMode): number => (mode === 'managed' ? s.chargedEur : s.ownUsd)

/**
 * DataForSEO's storage in the module's own tables (migrations/0005_dataforseo.sql). The Postgres
 * implementation (dataforseo/db-store.ts) and the in-memory one (dataforseo/memory-store.ts) pass the
 * one spec dataforseo/store-contract.ts.
 */
export type DfsStore = {
  connection(): Promise<DfsConnection | null>
  setConnection(c: DfsConnection): Promise<void>
  /** false when there was none. Everything stored stays. */
  deleteConnection(): Promise<boolean>

  settings(): Promise<DfsSettings>
  /** Writes the whole settings row (validated by the caller). */
  saveSettings(s: DfsSettings): Promise<void>

  schedule(): Promise<DfsSchedule>
  /** Adds jobs to the asked-for list (run_now). */
  requestJobs(jobs: DfsJob[]): Promise<void>
  /** Takes the lease: false when another tick holds it (running, not stale). */
  beginRun(at: Date): Promise<boolean>
  /** Releases the lease and writes what the run did: periods done, asked-for jobs it ran, outcomes. */
  finishRun(done: { ranksDay?: string; geoWeek?: string; collectAt?: Date; ran: DfsJob[]; outcomes: Partial<Record<DfsJob, RunRecord>> }): Promise<void>

  rawGet(hash: string): Promise<unknown | null>
  /**
   * One request's cost in dfs_spend (`chargedEur`: what the credit was charged, managed; null = the company's
   * own account paid it), and its answer in dfs_raw when it has a hash.
   */
  record(entry: { hash: string | null; endpoint: string; response: unknown; costUsd: number; chargedEur: number | null; at: Date }): Promise<void>
  spendSince(since: Date): Promise<Spend>
  /** Spend in [since, until) by endpoint and mode, ordered by endpoint then mode (until null: up to now). */
  spendByEndpoint(since: Date, until: Date | null): Promise<SpendLine[]>

  /**
   * Stores keywords with their numbers: a new one gets `status`; a known one keeps its status unless
   * `status` is target or dismissed (a person's decision; one already in force keeps its decidedBy and
   * decidedAt, so a target's progress keeps counting from when it became one), and its numbers are replaced by the
   * reported ones (null fields stay as they were). Months replace the keyword's stored months of the same
   * year and month. Returns the rows in input order.
   */
  upsertKeywords(list: Array<Place & { keyword: string; metrics: KeywordMetrics | null }>, opts: { status: KeywordStatus; by: string | null; at: Date }): Promise<KeywordRow[]>
  /**
   * Sets status (target / dismissed / idea) on these ids; returns their rows. Unknown ids are ignored. A row
   * already in that status keeps its decidedBy and decidedAt (targeted since stays when it is marked target again).
   */
  decide(ids: number[], status: KeywordStatus, by: string, at: Date): Promise<KeywordRow[]>
  /** Keywords, the biggest search volume first (null last), then by keyword. */
  keywords(filter: KeywordFilter): Promise<KeywordRow[]>
  /** Months per keyword, oldest first. */
  months(keywordIds: number[]): Promise<Map<number, MonthVolume[]>>
  /** Targets whose numbers are older than `since` (or never fetched). */
  targetsStale(since: Date): Promise<KeywordRow[]>

  addResearch(r: Omit<ResearchRow, 'id'>, keywordIds: number[]): Promise<ResearchRow>
  researches(limit: number): Promise<ResearchRow[]>

  /** Keyword ids with a SERP task posted for `day` × `engine`. */
  postedKeywordIds(day: string, engine: string): Promise<Set<number>>
  addSerpTasks(rows: SerpTaskRow[], at: Date): Promise<void>
  pendingSerpTasks(): Promise<SerpTaskRow[]>
  /** Saves a rank and marks its task collected, together. */
  saveRank(task: SerpTaskRow, rank: { position: number | null; url: string | null }, at: Date): Promise<void>
  rankings(filter: { keywordId?: number; from?: string; to?: string }): Promise<RankRow[]>
  /** The newest rank per keyword. */
  latestRanks(keywordIds: number[]): Promise<Map<number, RankRow>>

  /** The active question list becomes exactly `list` (others are kept, inactive); returns it. */
  setGeoQuestions(list: GeoQuestionInput[], at: Date): Promise<GeoQuestionRow[]>
  geoQuestions(onlyActive: boolean): Promise<GeoQuestionRow[]>
  geoCheckedIds(week: string, engine: GeoEngine): Promise<Set<number>>
  saveGeoCheck(row: GeoCheckInput, at: Date): Promise<void>
  /** Newest week first, then question, then engine. */
  geoResults(filter: { week?: string; questionId?: number }): Promise<GeoCheckRow[]>
}

/** Start of the UTC month of `d`. */
export function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
}

/** `YYYY-MM-DD` (UTC). */
export const utcDay = (d: Date): string => d.toISOString().slice(0, 10)

/** `YYYY-MM` (UTC). */
export const utcMonth = (d: Date): string => d.toISOString().slice(0, 7)

/** ISO 8601 week, `YYYY-Www` (UTC). */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const dow = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - dow)
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** True when `host` is the target domain or one of its subdomains (DNS labels, not text search). */
export function onDomain(host: string | null | undefined, target: string): boolean {
  if (!host) return false
  const h = host.toLowerCase().replace(/\.$/, '')
  return h === target || h.endsWith(`.${target}`)
}

/** The host of a URL, or null when it is not one. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}
