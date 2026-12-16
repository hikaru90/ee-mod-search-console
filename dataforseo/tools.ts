import { z } from 'zod'
import { toolRefusal, type HostedDataForSeo, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { normalizeKeyword } from '../keyword-plan/plan'
import { finalize } from '../metrics'
import type { PlanStore } from '../plans/types'
import { metricsSchema, rangeSchema } from '../schemas'
import { addDays } from '../sync/days'
import { lastCompleteDay } from '../sync/window'
import { SEARCH_CONSOLE_MODULE_ID, type QueryDaySums, type SearchConsoleProperty, type SearchConsoleStore, type Sums } from '../types'
import { accountOf, DataForSeoError, type Credentials, type DataForSeoClient } from './api'
import type { DfsGateway } from './gateway'
import { refusalOf } from './managed'
import { keywordProgress, PROGRESS_WINDOW_DAYS, settledThrough } from './progress'
import { chargeRate, DFS_PRICES_USD, geoMonthUsd, numbersUsd, PRICES_CHECKED, PRICES_SOURCE, ranksMonthUsd, researchUsd } from './prices'
import { research } from './research'
import {
  DEFAULT_MANAGED_LIMIT_EUR,
  DEFAULT_RESEARCH_IDEAS,
  DFS_JOBS,
  DFS_MODES,
  DFS_TOOL_NAMES,
  GEO_ENGINES,
  KEYWORD_MAX_CHARS,
  KEYWORD_MAX_WORDS,
  KEYWORD_STATUSES,
  limitOf,
  MAX_KEYWORDS_PER_CALL,
  MAX_MONTHLY_LIMIT_EUR,
  MAX_MONTHLY_LIMIT_USD,
  MAX_QUESTIONS,
  MAX_RESEARCH_IDEAS,
  MAX_SEEDS,
  monthStart,
  utcDay,
  QUESTION_MAX_CHARS,
  RANK_DEPTHS,
  type DfsSettings,
  type DfsStore,
  type KeywordRow,
  type Place,
} from './types'

/**
 * DataForSEO's registry tools in the SEO module (dataforseo/types.ts). The Keywords tab and the
 * DataForSEO part of the SEO settings are clients of exactly these, so the CLI, MCP and the agent do
 * the same. Reads are for members; connecting (the company's own login, or eigenEnterprise's account paid
 * from the credit), settings, research (paid) and deciding which keywords the company targets are for admins.
 */

export { DFS_TOOL_NAMES }

export type DfsDeps = {
  now: () => Date
  dfs: DfsStore
  /** Every paid or cached DataForSEO request (the connection's mode; spending guard; answer cache). */
  gateway: DfsGateway
  /** eigenEnterprise's DataForSEO account through the host (`hostedDataForSeoOf(ctx)`): whether it is available and at what price. */
  hosted: () => HostedDataForSeo
  /** A client on a login not stored yet (dataforseo_connect checks it with it). */
  clientWith: (c: Credentials) => DataForSeoClient
  /** Seals the login and password for the module's table (host ctx.secrets); never stored in plaintext. */
  sealCredentials: (c: Credentials) => Promise<string>
  /** Search Console's numbers, shown next to each keyword (what the site already gets for it on Google). */
  search: Pick<SearchConsoleStore, 'properties' | 'querySums' | 'querySeries'>
  /** The keyword plans (plans/), shown with each target's progress. */
  plans: Pick<PlanStore, 'list'>
}

const ROLES = { roles: ['admin', 'member'] }
const ADMIN = { roles: ['admin'] }
/** Search Console's numbers next to a keyword: the last 28 complete days. */
const SEARCH_DAYS = 28

const none = z.object({}).strict()
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/
/** A host name: labels of letters, digits and "-", joined by dots, at least two labels. */
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/
const MODEL = /^[a-z0-9][a-z0-9.:-]{0,79}$/

const locationCode = z.number().int().min(1).describe('A DataForSEO location code: 2276 = Germany, 2040 = Austria, 2756 = Switzerland, 2840 = United States, 2826 = United Kingdom.')
const languageCode = z.string().regex(LANGUAGE).describe('A DataForSEO language code: de, en, …')
const keywordText = z
  .string()
  .transform(normalizeKeyword)
  .refine((k) => k.length > 0 && k.length <= KEYWORD_MAX_CHARS, `A keyword has 1–${KEYWORD_MAX_CHARS} characters.`)
  .refine((k) => k.split(' ').length <= KEYWORD_MAX_WORDS, `A keyword has at most ${KEYWORD_MAX_WORDS} words.`)

const connectInput = z
  .object({
    login: z.string().trim().min(1).describe('The DataForSEO API login (app.dataforseo.com → API Access).'),
    password: z.string().trim().min(1).describe('The DataForSEO API password (API Access; not the account password).'),
  })
  .strict()
const useManagedInput = z
  .object({
    monthlyLimitEur: z
      .number()
      .positive()
      .max(MAX_MONTHLY_LIMIT_EUR)
      .optional()
      .describe(`The most the credit may be charged for DataForSEO per month, in EUR. Default: the limit already set, else €${DEFAULT_MANAGED_LIMIT_EUR}.`),
  })
  .strict()
const settingsInput = z
  .object({
    monthlyLimitUsd: z.number().positive().max(MAX_MONTHLY_LIMIT_USD).nullable().optional().describe('On the company’s own DataForSEO login: the most DataForSEO may cost per month, in USD. null: nothing is sent.'),
    monthlyLimitEur: z
      .number()
      .positive()
      .max(MAX_MONTHLY_LIMIT_EUR)
      .nullable()
      .optional()
      .describe('On eigenEnterprise’s data account: the most the credit may be charged for DataForSEO per month, in EUR as charged. null: nothing is sent.'),
    targetDomain: z.string().nullable().optional().describe('The domain whose ranks and AI citations count as ours (example.com, no https://); subdomains count too.'),
    locationCode: locationCode.nullable().optional(),
    languageCode: languageCode.nullable().optional(),
    trackRanks: z.boolean().optional().describe('Check the targets’ Google rank daily (about $0.0006 per keyword and day at depth 10).'),
    rankDepth: z
      .number()
      .int()
      .refine((n) => (RANK_DEPTHS as readonly number[]).includes(n), `rankDepth is one of ${RANK_DEPTHS.join(', ')}.`)
      .optional()
      .describe(`How many results the rank check reads: ${RANK_DEPTHS.join(', ')} (DataForSEO bills per 10).`),
    geoEngines: z.array(z.enum(GEO_ENGINES)).optional().describe('The AI engines the weekly GEO run asks; [] = no GEO run.'),
    llmResponsesModel: z.string().regex(MODEL).nullable().optional().describe('The model chat_gpt_responses asks (gpt-4.1-mini, …).'),
  })
  .strict()
const researchInput = z
  .object({
    seeds: z.array(keywordText).min(1).max(MAX_SEEDS).describe(`1–${MAX_SEEDS} search terms to find keywords around, as people type them.`),
    locationCode: locationCode.optional().describe('Where to research; default: the DataForSEO settings’ location.'),
    languageCode: languageCode.optional().describe('Default: the DataForSEO settings’ language.'),
    limit: z.number().int().min(1).max(MAX_RESEARCH_IDEAS).default(DEFAULT_RESEARCH_IDEAS).describe('How many ideas (the biggest search volume first); DataForSEO prices each.'),
  })
  .strict()
const siteInput = z.string().min(1).optional().describe('The Google property whose Search Console numbers to show next to each keyword (e.g. sc-domain:example.com). Needed only when more than one Google property is added.')
const keywordsInput = z
  .object({
    status: z.enum([...KEYWORD_STATUSES, 'all']).default('all').describe('idea (found by research), target (decided to rank for), dismissed, or all.'),
    researchId: z.number().int().optional().describe('Only the keywords one research found (search_console.keyword_researches).'),
    siteUrl: siteInput,
    limit: z.number().int().min(1).max(MAX_KEYWORDS_PER_CALL).default(200),
  })
  .strict()
const addInput = z
  .object({
    keywords: z.array(keywordText).min(1).max(MAX_KEYWORDS_PER_CALL).describe('Keywords to target, as people type them. Their numbers arrive within the hour.'),
    locationCode: locationCode.optional(),
    languageCode: languageCode.optional(),
  })
  .strict()
const decideInput = z
  .object({
    ids: z.array(z.number().int()).min(1).max(MAX_KEYWORDS_PER_CALL).describe('Keyword ids (search_console.keywords).'),
    status: z.enum(KEYWORD_STATUSES).describe('target: rank for it; dismissed: not for us; idea: undecided again.'),
  })
  .strict()
const DAY = /^\d{4}-\d{2}-\d{2}$/
const rankingsInput = z.object({ keywordId: z.number().int().optional(), from: z.string().regex(DAY).optional(), to: z.string().regex(DAY).optional() }).strict()
const questionsSetInput = z
  .object({
    questions: z
      .array(
        z
          .object({
            question: z.string().transform((q) => q.trim().replace(/\s+/g, ' ')).pipe(z.string().min(1).max(QUESTION_MAX_CHARS)),
            locationCode: locationCode.optional(),
            languageCode: languageCode.optional(),
          })
          .strict(),
      )
      .max(MAX_QUESTIONS)
      .describe('The whole active list: questions not in it stop being asked (their answers stay).'),
  })
  .strict()
const geoResultsInput = z.object({ week: z.string().regex(/^\d{4}-W\d{2}$/).optional(), questionId: z.number().int().optional() }).strict()
const spendInput = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('YYYY-MM; default this month.') }).strict()
const runNowInput = z.object({ jobs: z.array(z.enum(DFS_JOBS)).min(1).describe('collect (ready rank checks), ranks (today’s rank checks), refresh (the targets’ numbers), geo (this week’s AI answers).') }).strict()

const iso = (d: Date | null) => (d ? d.toISOString() : null)

const settingsOut = z.object({
  monthlyLimitUsd: z.number().nullable(),
  monthlyLimitEur: z.number().nullable(),
  targetDomain: z.string().nullable(),
  locationCode: z.number().nullable(),
  languageCode: z.string().nullable(),
  trackRanks: z.boolean(),
  rankDepth: z.number(),
  geoEngines: z.array(z.enum(GEO_ENGINES)),
  llmResponsesModel: z.string().nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
})
const settingsView = (s: DfsSettings) => ({ ...s, updatedAt: iso(s.updatedAt) })
const runOut = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  ok: z.boolean(),
  error: z.string().nullable(),
  code: z.string().nullable(),
  /** The refusal's reason: out_of_credit (buy credit, Settings → AI), spending_limit_reached, … */
  reason: z.string().nullable(),
})
const statusOutput = z.object({
  connected: z.boolean(),
  /** own: the company's DataForSEO login (USD); managed: eigenEnterprise's data account, billed from the credit (EUR); null: not connected. */
  mode: z.enum(DFS_MODES).nullable(),
  /** The own login (null managed: no login is stored, and no balance is read). */
  login: z.string().nullable(),
  connectedBy: z.string().nullable(),
  connectedAt: z.string().nullable(),
  settings: settingsOut,
  /** This month on the company's own account (USD, as DataForSEO bills it). */
  monthToDateUsd: z.number(),
  /** This month on eigenEnterprise's data account (EUR, as the credit was charged). */
  monthToDateEur: z.number(),
  /** Targets (their numbers refresh monthly, their ranks daily with trackRanks) and GEO questions asked weekly: what the month's estimate counts. */
  targets: z.number(),
  activeQuestions: z.number(),
  /** What still keeps DataForSEO from running: connect, limit, place (research), domain (ranks/GEO). */
  missing: z.array(z.enum(['connection', 'monthly_limit', 'place', 'target_domain'])),
  lastRuns: z.record(z.string(), runOut),
  requested: z.array(z.string()),
})
const monthOut = z.object({ year: z.number(), month: z.number(), searchVolume: z.number().nullable() })
const keywordOut = z.object({
  id: z.number(),
  keyword: z.string(),
  locationCode: z.number(),
  languageCode: z.string(),
  status: z.enum(KEYWORD_STATUSES),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  searchVolume: z.number().nullable(),
  competition: z.string().nullable(),
  cpc: z.number().nullable(),
  keywordDifficulty: z.number().nullable(),
  mainIntent: z.string().nullable(),
  metricsAt: z.string().nullable(),
  months: z.array(monthOut),
  rank: z.object({ day: z.string(), position: z.number().nullable(), url: z.string().nullable(), depth: z.number() }).nullable(),
  /** Search Console's numbers for exactly this query over the last 28 days (null: no Google property to read). */
  google: metricsSchema.nullable(),
})
const rankPointOut = z.object({ day: z.string(), position: z.number().nullable(), url: z.string().nullable(), depth: z.number() })
const windowOut = rangeSchema.extend({ metrics: metricsSchema })
const progressOut = z.object({
  id: z.number(),
  keyword: z.string(),
  locationCode: z.number(),
  languageCode: z.string(),
  searchVolume: z.number().nullable(),
  targetedBy: z.string().nullable(),
  targetedAt: z.string(),
  /** The day it became a target, as Google counts days. */
  targetedDay: z.string(),
  /** Search Console, exactly that query across the site (null: no Google property to read). */
  google: z
    .object({
      /** The 28 days before targetedDay (null: the property's numbers do not reach back that far). */
      before: windowOut.nullable(),
      /** The latest 28 settled days (null until they all lie after targetedDay: comparableFrom). */
      now: windowOut.nullable(),
      /** now − before; position negative = moved up. */
      change: z.object({ clicks: z.number(), impressions: z.number(), ctr: z.number().nullable(), position: z.number().nullable() }).nullable(),
      comparableFrom: z.string(),
    })
    .nullable(),
  /** DataForSEO's ranks since it became a target (rank tracking on): the first checked, the latest, the best. */
  rank: z.object({ first: rankPointOut.nullable(), latest: rankPointOut.nullable(), best: rankPointOut.nullable() }),
  /** Week by week from four weeks before it became a target (the newest 60 weeks). */
  weeks: z.array(rangeSchema.extend({ google: metricsSchema.nullable(), rank: z.object({ day: z.string(), position: z.number().nullable(), depth: z.number() }).nullable() })),
  /** The keyword plans made for it on the Google property, oldest first, and when their change went live. */
  plans: z.array(z.object({ id: z.string(), status: z.string(), createdAt: z.string(), liveAt: z.string().nullable() })),
})
const progressInput = z
  .object({
    ids: z.array(z.number().int().min(1)).min(1).max(MAX_KEYWORDS_PER_CALL).optional().describe('Only these targets (ids from search_console.keywords); default: every target.'),
    siteUrl: siteInput,
  })
  .strict()
const progressOutput = z.object({
  /** The Google property read, and the last day whose numbers are settled and synced (null: none synced yet). */
  searchConsole: z.object({ siteUrl: z.string(), settledThrough: z.string().nullable() }).nullable(),
  keywords: z.array(progressOut),
})
const researchOut = z.object({
  id: z.number(),
  seeds: z.array(z.string()),
  locationCode: z.number(),
  languageCode: z.string(),
  requestedBy: z.string(),
  at: z.string(),
  found: z.number(),
  costUsd: z.number(),
  /** What the research took from the credit (eigenEnterprise's data account); 0 on the company's own login. */
  chargedEur: z.number(),
})
const keywordsOutput = z.object({ searchConsole: z.object({ siteUrl: z.string(), from: z.string(), to: z.string() }).nullable(), keywords: z.array(keywordOut) })
const questionOut = z.object({ id: z.number(), question: z.string(), locationCode: z.number(), languageCode: z.string(), active: z.boolean() })

/** What the Keywords tab reads. */
export type DfsStatus = z.infer<typeof statusOutput>
export type KeywordItem = z.infer<typeof keywordOut>
export type ResearchItem = z.infer<typeof researchOut>
export type ProgressItem = z.infer<typeof progressOut>
export type ProgressView = z.infer<typeof progressOutput>
export type GeoQuestionItem = z.infer<typeof questionOut>

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6

function personOf(ctx: ToolContext): string {
  if (ctx.principal.kind !== 'human' && ctx.principal.kind !== 'agent') throw toolRefusal('no_person', 'This principal acts for no one.')
  return ctx.principal.id
}

async function placeOf(d: DfsDeps, input: { locationCode?: number; languageCode?: string }): Promise<Place> {
  const s = await d.dfs.settings()
  const locationCode = input.locationCode ?? s.locationCode
  const languageCode = input.languageCode ?? s.languageCode
  if (locationCode === null || languageCode === null)
    throw toolRefusal('not_configured', 'Say where to look: a location and language (locationCode, languageCode), or set them once in the DataForSEO settings.')
  return { locationCode, languageCode }
}

async function mustBeConnected(d: DfsDeps): Promise<void> {
  if (!(await d.dfs.connection()))
    throw toolRefusal('not_configured', 'DataForSEO is not connected yet (SEO settings → DataForSEO, or search_console.dataforseo_use_managed / search_console.dataforseo_connect).')
}

/** A DataForSEO refusal of the stored login reads as what to do, not as a crash. */
async function viaDataForSeo<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof DataForSeoError && err.auth) throw toolRefusal('invalid_input', `DataForSEO refused the API login and password (app.dataforseo.com → API Access): ${err.message}`)
    throw err
  }
}

/** The Google property whose numbers go next to the keywords: the one named, else the only one; null when none fits. */
async function googleProperty(d: DfsDeps, siteUrl: string | undefined): Promise<SearchConsoleProperty | null> {
  const google = (await d.search.properties()).filter((p) => p.engine === 'google')
  if (siteUrl !== undefined) {
    const p = google.find((x) => x.siteUrl === siteUrl)
    if (!p) throw toolRefusal('invalid_input', `No Google property ${siteUrl}. Added: ${google.map((x) => x.siteUrl).join(', ') || 'none'}.`)
    return p
  }
  return google.length === 1 ? google[0]! : null
}

async function keywordsView(d: DfsDeps, rows: KeywordRow[], siteUrl: string | undefined) {
  const ids = rows.map((k) => k.id)
  const [months, ranks, property] = await Promise.all([d.dfs.months(ids), d.dfs.latestRanks(ids), googleProperty(d, siteUrl)])
  let range: { from: string; to: string } | null = null
  const sums = new Map<string, Sums>()
  if (property) {
    const to = lastCompleteDay(d.now())
    range = { from: addDays(to, -(SEARCH_DAYS - 1)), to }
    for (const s of await d.search.querySums(property.id, range)) sums.set(s.key, s)
  }
  return {
    searchConsole: property && range ? { siteUrl: property.siteUrl, ...range } : null,
    keywords: rows.map((k) => {
      const r = ranks.get(k.id)
      const s = sums.get(k.keyword)
      return {
        id: k.id,
        keyword: k.keyword,
        locationCode: k.locationCode,
        languageCode: k.languageCode,
        status: k.status,
        decidedBy: k.decidedBy,
        decidedAt: iso(k.decidedAt),
        searchVolume: k.searchVolume,
        competition: k.competition,
        cpc: k.cpc,
        keywordDifficulty: k.keywordDifficulty,
        mainIntent: k.mainIntent,
        metricsAt: iso(k.metricsAt),
        months: months.get(k.id) ?? [],
        rank: r ? { day: r.day, position: r.position, url: r.url, depth: r.depth } : null,
        google: property ? finalize(s ?? { clicks: 0, impressions: 0, positionWeight: 0 }) : null,
      }
    }),
  }
}

/** How long the plans list reaches back per property (newest first); progress shows the ones of its targets. */
const PROGRESS_PLANS = 500

/** Every target's progress (dataforseo/progress.ts): one read of their query days, one of their ranks, one of the plans. */
async function progressView(d: DfsDeps, rows: KeywordRow[], siteUrl: string | undefined): Promise<ProgressView> {
  const now = d.now()
  const property = await googleProperty(d, siteUrl)
  const targeted = rows.map((k) => ({ k, decidedAt: k.decidedAt ?? k.createdAt }))
  const earliest = targeted.reduce<Date | null>((e, t) => (e === null || t.decidedAt < e ? t.decidedAt : e), null)
  const settled = property ? settledThrough(now, property.syncedThrough) : null
  const coverage = property ? { syncedFrom: property.syncedFrom, settledThrough: settled } : null

  const byQuery = new Map<string, QueryDaySums[]>()
  if (property && earliest && settled !== null) {
    const from = addDays(utcDay(earliest), -(PROGRESS_WINDOW_DAYS + 1))
    if (from <= settled)
      for (const r of await d.search.querySeries(property.id, [...new Set(rows.map((k) => k.keyword))], { from, to: settled })) byQuery.set(r.query, [...(byQuery.get(r.query) ?? []), r])
  }
  const ranks = earliest ? await d.dfs.rankings({ from: addDays(utcDay(earliest), -1) }) : []
  const plans = property ? await d.plans.list(property.id, PROGRESS_PLANS) : []

  return {
    searchConsole: property ? { siteUrl: property.siteUrl, settledThrough: settled } : null,
    keywords: targeted.map(({ k, decidedAt }) => {
      const p = keywordProgress({
        decidedAt,
        now,
        coverage,
        days: property ? (byQuery.get(k.keyword) ?? []) : null,
        ranks: ranks.filter((r) => r.keywordId === k.id),
        plans: plans
          .filter((x) => normalizeKeyword(x.keyword) === k.keyword)
          .map((x) => ({
            id: x.id,
            status: x.status,
            createdAt: x.createdAt.toISOString(),
            liveAt: x.applied?.deploy.state === 'live' ? x.applied.deploy.endedAt : null,
          }))
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
      })
      return {
        id: k.id,
        keyword: k.keyword,
        locationCode: k.locationCode,
        languageCode: k.languageCode,
        searchVolume: k.searchVolume,
        targetedBy: k.decidedBy,
        targetedAt: decidedAt.toISOString(),
        ...p,
      }
    }),
  }
}

const researchView = (r: { id: number; seeds: string[]; locationCode: number; languageCode: string; requestedBy: string; at: Date; found: number; costUsd: number; chargedEur: number }) => ({
  ...r,
  at: r.at.toISOString(),
})

const availabilityOut = z.discriminatedUnion('available', [
  z.object({ available: z.literal(true), markup: z.number(), usdToEur: z.number() }),
  z.object({ available: z.literal(false), code: z.string(), reason: z.string() }),
])
const availabilityView = (a: Awaited<ReturnType<HostedDataForSeo['available']>>) =>
  a.ok ? { available: true as const, markup: a.markup, usdToEur: a.usdToEur } : { available: false as const, code: a.code, reason: a.reason }

const estimatesOut = z.object({
  currency: z.enum(['USD', 'EUR']),
  /** One research of 100 ideas, and at most (when the ideas leave a seed out and its numbers are fetched too). */
  research100: z.object({ ideas: z.number(), most: z.number() }),
  /** The numbers (volume, CPC, competition, difficulty) of 100 keywords added as targets: once now, then once a month. */
  numbers100: z.number(),
  /** A month of daily rank checks per target at the settings’ depth. */
  rankPerTargetMonth: z.number(),
  /** A month of weekly checks of one question, per AI engine. */
  geoPerQuestionMonth: z.record(z.enum(GEO_ENGINES), z.number()),
})
const pricesOutput = z.object({
  mode: z.enum(DFS_MODES).nullable(),
  /** eigenEnterprise's data account: available (its markup on DataForSEO's price and today's USD→EUR rate), or why not. */
  managed: availabilityOut,
  /** DataForSEO's documented prices in USD, as checked on `checked` at `source`. */
  pricesUsd: z.record(z.string(), z.number()),
  checked: z.string(),
  source: z.string(),
  /** What things cost in the connection's mode (null: not connected, or managed while the Cloud gives no price). */
  estimates: estimatesOut.nullable(),
})
export type DfsPrices = z.infer<typeof pricesOutput>

const MANAGED_PRICE = 'billed from your credit at DataForSEO’s price + 20%'

export function createDataForSeoTools(deps: () => Promise<DfsDeps>): ToolDescriptor[] {
  return [
    {
      name: 'search_console.dataforseo_status',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'DataForSEO in SEO: whether it is connected and how (mode: own = the company’s own DataForSEO login, billed by DataForSEO in USD; managed = eigenEnterprise’s data account, billed from the credit in EUR; and by whom), its settings (the monthly spending limit of each mode, target domain, default location and language, rank tracking, GEO engines), this month’s spend so far in each mode, the number of targets and active GEO questions, what still keeps it from running (missing: the limit of the connection’s mode), and each background job’s last run (with the refusal’s reason, e.g. out_of_credit).',
      auditClass: 'read',
      inputSchema: none,
      outputSchema: statusOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        none.parse(input)
        const d = await deps()
        const [c, s, sched, spent, targets, questions] = await Promise.all([
          d.dfs.connection(),
          d.dfs.settings(),
          d.dfs.schedule(),
          d.dfs.spendSince(monthStart(d.now())),
          d.dfs.keywords({ status: 'target' }),
          d.dfs.geoQuestions(true),
        ])
        const missing: Array<'connection' | 'monthly_limit' | 'place' | 'target_domain'> = []
        if (!c) missing.push('connection')
        // Connected: the limit of its mode; not yet: either limit (the mode decides which one counts).
        if (c ? limitOf(s, c.mode) === null : s.monthlyLimitUsd === null && s.monthlyLimitEur === null) missing.push('monthly_limit')
        if (s.locationCode === null || s.languageCode === null) missing.push('place')
        if (s.targetDomain === null && (s.trackRanks || s.geoEngines.length > 0)) missing.push('target_domain')
        const lastRuns = Object.fromEntries(
          Object.entries(sched.lastRuns).map(([job, r]) => [job, { startedAt: r!.startedAt, finishedAt: r!.finishedAt, ok: r!.ok, error: r!.error, code: r!.code, reason: r!.reason ?? null }]),
        )
        return {
          connected: c !== null,
          mode: c?.mode ?? null,
          login: c?.mode === 'own' ? c.login : null,
          connectedBy: c?.connectedBy ?? null,
          connectedAt: iso(c?.connectedAt ?? null),
          settings: settingsView(s),
          monthToDateUsd: round6(spent.ownUsd),
          monthToDateEur: round6(spent.chargedEur),
          targets: targets.length,
          activeQuestions: questions.length,
          missing,
          lastRuns,
          requested: sched.requested,
        }
      },
    },
    {
      name: 'search_console.dataforseo_connect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Connect the company’s own DataForSEO account (mode own: DataForSEO bills the company per request, in USD): its API login and password from app.dataforseo.com → API Access. They are checked with DataForSEO first (free; a login it refuses is refused here), then stored sealed (never in plaintext; replaces an earlier login, and ends the use of eigenEnterprise’s data account). Returns the account balance. Nothing is sent for money until a monthly limit is set (search_console.dataforseo_settings_set monthlyLimitUsd). On self-hosted servers this is the only way; on eigenEnterprise’s hosting search_console.dataforseo_use_managed needs no account of your own.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: () => 'Connected DataForSEO',
      inputSchema: connectInput,
      outputSchema: z.object({ connected: z.literal(true), login: z.string(), balanceUsd: z.number().nullable() }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = connectInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const account = await viaDataForSeo(() => accountOf(d.clientWith(i)))
        await d.dfs.setConnection({ mode: 'own', login: i.login, credentialsSealed: await d.sealCredentials(i), connectedBy: by, connectedAt: d.now() })
        return { connected: true as const, login: i.login, balanceUsd: account.balanceUsd }
      },
    },
    {
      name: 'search_console.dataforseo_use_managed',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary: `Use eigenEnterprise’s data account for DataForSEO instead of a login of the company’s own (on eigenEnterprise’s hosting; mode managed): every DataForSEO request is then ${MANAGED_PRICE} (the AI markup; the same prepaid credit AI draws from, Settings → AI), amounts in EUR as charged. Asks eigenEnterprise Cloud first and refuses with its reason when it is not available (not on eigenEnterprise’s hosting, a plan without SEO, credit used up, an unpaid invoice, …). Replaces the company’s own DataForSEO login if one is stored (it is removed; search_console.dataforseo_connect brings one back). Sets the monthly limit for this mode, in EUR (monthlyLimitEur; when not given, the limit already set stays, else €${DEFAULT_MANAGED_LIMIT_EUR}): nothing more is sent once the month’s charges reach it. Estimates per action: search_console.dataforseo_prices.`,
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (_input: unknown, output: unknown) => {
        const limit = (output as { monthlyLimitEur?: number } | undefined)?.monthlyLimitEur
        return `Switched DataForSEO to eigenEnterprise’s data account (billed from the credit${limit === undefined ? '' : `, limit €${limit} a month`})`
      },
      inputSchema: useManagedInput,
      outputSchema: z.object({ mode: z.literal('managed'), markup: z.number(), usdToEur: z.number(), monthlyLimitEur: z.number() }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = useManagedInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const offer = await d.hosted().available()
        if (!offer.ok) throw refusalOf(offer)
        const settings = await d.dfs.settings()
        const monthlyLimitEur = i.monthlyLimitEur ?? settings.monthlyLimitEur ?? DEFAULT_MANAGED_LIMIT_EUR
        await d.dfs.saveSettings({ ...settings, monthlyLimitEur, updatedBy: by, updatedAt: d.now() })
        await d.dfs.setConnection({ mode: 'managed', connectedBy: by, connectedAt: d.now() })
        return { mode: 'managed' as const, markup: offer.markup, usdToEur: offer.usdToEur, monthlyLimitEur }
      },
    },
    {
      name: 'search_console.dataforseo_disconnect',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Stop using DataForSEO, in either mode: the company’s own sealed login is deleted, or eigenEnterprise’s data account is no longer used (nothing more is billed from the credit); nothing more is sent. Keywords, numbers, ranks, AI answers and spend already stored stay.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Disconnected DataForSEO',
      inputSchema: none,
      outputSchema: z.object({ disconnected: z.boolean() }),
      permission: ADMIN,
      handler: async (_ctx, input) => {
        none.parse(input)
        const d = await deps()
        return { disconnected: await d.dfs.deleteConnection() }
      },
    },
    {
      name: 'search_console.dataforseo_settings_set',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Change DataForSEO’s settings (only the fields given): monthlyLimitUsd (the company’s own login, USD) and monthlyLimitEur (eigenEnterprise’s data account, EUR as charged from the credit) — nothing is sent while the limit of the connection’s mode is null —, targetDomain (example.com: ranks and AI citations on it count as ours), the default locationCode + languageCode for research and new keywords, trackRanks (daily Google rank of each target), rankDepth, geoEngines (weekly AI answers: chat_gpt_scraper, google_ai_overview, chat_gpt_responses) and llmResponsesModel (needed by chat_gpt_responses).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Changed the DataForSEO settings',
      inputSchema: settingsInput,
      outputSchema: z.object({ settings: settingsOut }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = settingsInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const next = { ...(await d.dfs.settings()) }
        if (i.monthlyLimitUsd !== undefined) next.monthlyLimitUsd = i.monthlyLimitUsd
        if (i.monthlyLimitEur !== undefined) next.monthlyLimitEur = i.monthlyLimitEur
        if (i.targetDomain !== undefined) {
          const v = i.targetDomain === null ? null : i.targetDomain.trim().toLowerCase().replace(/\.$/, '')
          if (v !== null && !HOST.test(v)) throw toolRefusal('invalid_input', `targetDomain must be a domain like example.com (no https://, no path), got "${i.targetDomain}"`)
          next.targetDomain = v
        }
        if (i.locationCode !== undefined) next.locationCode = i.locationCode
        if (i.languageCode !== undefined) next.languageCode = i.languageCode
        if ((next.locationCode === null) !== (next.languageCode === null)) throw toolRefusal('invalid_input', 'locationCode and languageCode are set together (or both cleared).')
        if (i.trackRanks !== undefined) next.trackRanks = i.trackRanks
        if (i.rankDepth !== undefined) next.rankDepth = i.rankDepth
        if (i.geoEngines !== undefined) next.geoEngines = [...new Set(i.geoEngines)]
        if (i.llmResponsesModel !== undefined) next.llmResponsesModel = i.llmResponsesModel
        if (next.geoEngines.includes('chat_gpt_responses') && next.llmResponsesModel === null)
          throw toolRefusal('invalid_input', 'chat_gpt_responses needs llmResponsesModel (the model LLM Responses asks, e.g. gpt-4.1-mini).')
        next.updatedBy = by
        next.updatedAt = d.now()
        await d.dfs.saveSettings(next)
        return { settings: settingsView(next) }
      },
    },
    {
      name: 'search_console.dataforseo_spend',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'What DataForSEO cost in a month (default this month), per endpoint and mode, next to each mode’s monthly limit: on the company’s own login in USD as DataForSEO reported it (totalUsd, limitUsd), on eigenEnterprise’s data account in EUR as the credit was charged (totalEur, limitEur). mode: the connection’s mode now (null: not connected).',
      auditClass: 'read',
      inputSchema: spendInput,
      outputSchema: z.object({
        month: z.string(),
        mode: z.enum(DFS_MODES).nullable(),
        totalUsd: z.number(),
        limitUsd: z.number().nullable(),
        totalEur: z.number(),
        limitEur: z.number().nullable(),
        byEndpoint: z.array(z.object({ endpoint: z.string(), mode: z.enum(DFS_MODES), requests: z.number(), costUsd: z.number(), chargedEur: z.number().nullable() })),
      }),
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = spendInput.parse(input)
        const d = await deps()
        let since = monthStart(d.now())
        let until: Date | null = null
        if (i.month) {
          const [y, m] = i.month.split('-').map(Number) as [number, number]
          since = new Date(Date.UTC(y, m - 1, 1))
          until = new Date(Date.UTC(y, m, 1))
        }
        const [lines, settings, c] = await Promise.all([d.dfs.spendByEndpoint(since, until), d.dfs.settings(), d.dfs.connection()])
        return {
          month: since.toISOString().slice(0, 7),
          mode: c?.mode ?? null,
          totalUsd: round6(lines.filter((l) => l.mode === 'own').reduce((sum, l) => sum + l.costUsd, 0)),
          limitUsd: settings.monthlyLimitUsd,
          totalEur: round6(lines.reduce((sum, l) => sum + (l.chargedEur ?? 0), 0)),
          limitEur: settings.monthlyLimitEur,
          byEndpoint: lines.map((l) => ({ ...l, costUsd: round6(l.costUsd), chargedEur: l.chargedEur === null ? null : round6(l.chargedEur) })),
        }
      },
    },
    {
      name: 'search_console.dataforseo_prices',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary: `What DataForSEO requests cost here, before they are sent: DataForSEO’s documented prices in USD (pricesUsd, checked ${PRICES_CHECKED}), whether eigenEnterprise’s data account is available for this company (managed: its markup on DataForSEO’s price and today’s USD→EUR rate, or the reason it is not, e.g. not on eigenEnterprise’s hosting), and estimates in the connection’s money (own: USD as DataForSEO bills; managed: EUR as the credit is charged, ${MANAGED_PRICE}): one research of 100 ideas, the numbers of 100 targets, a month of daily ranks per target, a month of weekly AI checks per question and engine. Asks eigenEnterprise Cloud (free).`,
      auditClass: 'read',
      inputSchema: none,
      outputSchema: pricesOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        none.parse(input)
        const d = await deps()
        const [c, s, offer] = await Promise.all([d.dfs.connection(), d.dfs.settings(), d.hosted().available()])
        const rate = c ? chargeRate(c.mode, offer.ok ? offer : null) : null
        const at = (usd: number) => (rate ? round6(usd * rate.factor) : 0)
        return {
          mode: c?.mode ?? null,
          managed: availabilityView(offer),
          pricesUsd: { ...DFS_PRICES_USD },
          checked: PRICES_CHECKED,
          source: PRICES_SOURCE,
          estimates: rate
            ? {
                currency: rate.currency,
                research100: { ideas: at(researchUsd(100, 0).ideas), most: at(researchUsd(100, MAX_SEEDS).most) },
                numbers100: at(numbersUsd(100)),
                rankPerTargetMonth: at(ranksMonthUsd(1, s.rankDepth)),
                geoPerQuestionMonth: Object.fromEntries(GEO_ENGINES.map((e) => [e, at(geoMonthUsd(1, [e]))])) as Record<(typeof GEO_ENGINES)[number], number>,
              }
            : null,
        }
      },
    },
    {
      name: 'search_console.dataforseo_run_now',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Ask for DataForSEO background jobs now instead of on their schedule: collect (rank checks DataForSEO finished), ranks (today’s rank checks of the targets), refresh (the targets’ search volume, cost per click, competition and difficulty), geo (this week’s AI answers). They run within a minute; follow them with search_console.dataforseo_status (lastRuns).',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (input: { jobs?: string[] }) => `Asked DataForSEO for ${(input.jobs ?? []).join(', ')}`,
      inputSchema: runNowInput,
      outputSchema: z.object({ queued: z.array(z.enum(DFS_JOBS)) }),
      permission: ADMIN,
      handler: async (_ctx, input) => {
        const i = runNowInput.parse(input)
        const d = await deps()
        await mustBeConnected(d)
        const queued = [...new Set(i.jobs)]
        await d.dfs.requestJobs(queued)
        return { queued }
      },
    },
    {
      name: 'search_console.keyword_research',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Keyword research on DataForSEO (the company’s own login, or eigenEnterprise’s data account billed from the credit): keyword ideas around 1–20 seed terms, the biggest monthly Google search volume first, each with its volume (and the last 12 months), cost per click, competition for ads, difficulty (0–100: how hard the top 10 is) and search intent; the seeds themselves are always included. Everything found is kept as an idea (a keyword already targeted or dismissed keeps that decision). Costs about $0.024 per 100 ideas at DataForSEO’s price (search_console.dataforseo_prices: what it costs in the connection’s money); the same research in the same month is answered from what is stored. Then decide with search_console.keywords_decide.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (input: { seeds?: string[] }) => `Researched keywords around ${(input.seeds ?? []).map((s) => `“${s}”`).join(', ')}`,
      inputSchema: researchInput,
      outputSchema: keywordsOutput.extend({ research: researchOut }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = researchInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        await mustBeConnected(d)
        const place = await placeOf(d, i)
        const seeds = [...new Set(i.seeds)]
        const out = await viaDataForSeo(() => research({ store: d.dfs, gateway: d.gateway, now: d.now }, { seeds, place, limit: i.limit, by }))
        return { research: researchView(out.research), ...(await keywordsView(d, out.keywords, undefined)) }
      },
    },
    {
      name: 'search_console.keyword_researches',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary: 'The latest keyword researches: their seed terms, where, who asked, how many keywords each found and what it cost.',
      auditClass: 'read',
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(10) }).strict(),
      outputSchema: z.object({ researches: z.array(researchOut) }),
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = z.object({ limit: z.number().int().min(1).max(100).default(10) }).strict().parse(input)
        const d = await deps()
        return { researches: (await d.dfs.researches(i.limit)).map(researchView) }
      },
    },
    {
      name: 'search_console.keywords',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The keywords DataForSEO knows here, the biggest search volume first: ideas (found by research), targets (the company decided to rank for them) and dismissed ones. Each with search volume and its last months, cost per click, competition, difficulty, search intent, the latest rank DataForSEO checked (targets, when rank tracking is on) and what Search Console reports for exactly that query over the last 28 days (clicks, impressions, CTR, position; needs a Google property).',
      auditClass: 'read',
      inputSchema: keywordsInput,
      outputSchema: keywordsOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = keywordsInput.parse(input)
        const d = await deps()
        const rows = await d.dfs.keywords({ ...(i.status !== 'all' ? { status: i.status } : {}), ...(i.researchId !== undefined ? { researchId: i.researchId } : {}), limit: i.limit })
        return keywordsView(d, rows, i.siteUrl)
      },
    },
    {
      name: 'search_console.keywords_add',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Add keywords the company wants to rank for, by name, as targets (no research needed). Their search volume, cost per click, competition and difficulty arrive with the next DataForSEO refresh, within the hour (paid; needs the monthly limit). A keyword already known becomes a target.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { keywords?: string[] }) => `Targeted ${(input.keywords ?? []).length} keyword${(input.keywords ?? []).length === 1 ? '' : 's'}`,
      inputSchema: addInput,
      outputSchema: z.object({ keywords: z.array(z.object({ id: z.number(), keyword: z.string(), status: z.enum(KEYWORD_STATUSES) })) }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = addInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const place = await placeOf(d, i)
        const rows = await d.dfs.upsertKeywords([...new Set(i.keywords)].map((keyword) => ({ ...place, keyword, metrics: null })), { status: 'target', by, at: d.now() })
        return { keywords: rows.map((k) => ({ id: k.id, keyword: k.keyword, status: k.status })) }
      },
    },
    {
      name: 'search_console.keywords_decide',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Decide about keywords (by id, search_console.keywords): target (the company wants to rank for it: its numbers are kept fresh monthly and, with rank tracking on, its rank checked daily), dismissed (not for us), or idea (undecided again). A person’s decision; nothing is decided automatically.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { ids?: number[]; status?: string }) => `Marked ${(input.ids ?? []).length} keyword${(input.ids ?? []).length === 1 ? '' : 's'} as ${input.status}`,
      inputSchema: decideInput,
      outputSchema: z.object({ keywords: z.array(z.object({ id: z.number(), keyword: z.string(), status: z.enum(KEYWORD_STATUSES) })) }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = decideInput.parse(input)
        const by = personOf(ctx)
        const d = await deps()
        const ids = [...new Set(i.ids)]
        const known = new Set((await d.dfs.keywords({ ids })).map((k) => k.id))
        const unknown = ids.filter((id) => !known.has(id))
        if (unknown.length > 0) throw toolRefusal('data_not_found', `No keyword ${unknown.join(', ')} (search_console.keywords lists them).`)
        const rows = await d.dfs.decide(ids, i.status, by, d.now())
        return { keywords: rows.map((k) => ({ id: k.id, keyword: k.keyword, status: k.status })) }
      },
    },
    {
      name: 'search_console.keyword_rankings',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary: 'The Google ranks DataForSEO checked for the targets, newest day first: position of the first result on the target domain (null: not within the depth checked) and its URL. Optional keywordId and from/to (YYYY-MM-DD).',
      auditClass: 'read',
      inputSchema: rankingsInput,
      outputSchema: z.object({ rankings: z.array(z.object({ day: z.string(), keywordId: z.number(), keyword: z.string(), engine: z.string(), position: z.number().nullable(), url: z.string().nullable(), depth: z.number() })) }),
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = rankingsInput.parse(input)
        const d = await deps()
        return { rankings: await d.dfs.rankings(i) }
      },
    },
    {
      name: 'search_console.keyword_progress',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'How each target keyword is doing since the company decided to rank for it: what Search Console reports for exactly that query in the 28 days before it became a target and in the latest 28 settled days (clicks, impressions, CTR, position, and the change; the comparison waits until those 28 days all lie after the decision), the rank DataForSEO checked first since then, latest and best (rank tracking on), the same week by week from four weeks before, and the keyword plans made for it with when their change went live. Optional ids (search_console.keywords) and siteUrl (the Google property).',
      auditClass: 'read',
      inputSchema: progressInput,
      outputSchema: progressOutput,
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = progressInput.parse(input)
        const d = await deps()
        const rows = await d.dfs.keywords({ status: 'target', ...(i.ids ? { ids: [...new Set(i.ids)] } : {}) })
        if (i.ids) {
          const found = new Set(rows.map((k) => k.id))
          const other = [...new Set(i.ids)].filter((id) => !found.has(id))
          if (other.length > 0) throw toolRefusal('data_not_found', `No target keyword ${other.join(', ')} (search_console.keywords with status target lists them).`)
        }
        return progressView(d, rows, i.siteUrl)
      },
    },
    {
      name: 'search_console.geo_questions',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary: 'The questions the weekly GEO run asks AI engines (whether they cite the target domain). includeInactive also lists questions no longer asked.',
      auditClass: 'read',
      inputSchema: z.object({ includeInactive: z.boolean().default(false) }).strict(),
      outputSchema: z.object({ questions: z.array(questionOut) }),
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = z.object({ includeInactive: z.boolean().default(false) }).strict().parse(input)
        const d = await deps()
        return { questions: await d.dfs.geoQuestions(!i.includeInactive) }
      },
    },
    {
      name: 'search_console.geo_questions_set',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Set the whole list of questions the weekly GEO run asks AI engines (up to 100, as people would ask them; location and language default to the DataForSEO settings). Questions left out stop being asked; their answers stay. Runs only with AI engines chosen in the settings (geoEngines).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { questions?: unknown[] }) => `Set ${(input.questions ?? []).length} GEO question${(input.questions ?? []).length === 1 ? '' : 's'}`,
      inputSchema: questionsSetInput,
      outputSchema: z.object({ questions: z.array(questionOut) }),
      permission: ADMIN,
      handler: async (_ctx, input) => {
        const i = questionsSetInput.parse(input)
        const d = await deps()
        const list = await Promise.all(i.questions.map(async (q) => ({ question: q.question, ...(await placeOf(d, q)) })))
        return { questions: await d.dfs.setGeoQuestions(list, d.now()) }
      },
    },
    {
      name: 'search_console.geo_results',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'What AI engines answered to the GEO questions, newest week first: per question × engine × ISO week whether a cited source is on the target domain (cited), whether a brand entity DataForSEO lists carries a URL on it (mentioned; null when the engine lists none), the cited URLs and the start of the answer.',
      auditClass: 'read',
      inputSchema: geoResultsInput,
      outputSchema: z.object({
        results: z.array(
          z.object({
            questionId: z.number(),
            question: z.string(),
            engine: z.enum(GEO_ENGINES),
            week: z.string(),
            status: z.enum(['answered', 'no_data']),
            model: z.string().nullable(),
            mentioned: z.boolean().nullable(),
            cited: z.boolean().nullable(),
            citedUrls: z.array(z.string()),
            answerExcerpt: z.string().nullable(),
            at: z.string(),
          }),
        ),
      }),
      permission: ROLES,
      handler: async (_ctx, input) => {
        const i = geoResultsInput.parse(input)
        const d = await deps()
        return { results: (await d.dfs.geoResults(i)).map((r) => ({ ...r, at: r.at.toISOString() })) }
      },
    },
  ]
}
