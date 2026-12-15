import { currencyOf, type DfsCurrency, type DfsMode, type GeoEngine } from './types'

/**
 * DataForSEO's prices, the one table the module estimates with (tools, the Keywords tab, the settings).
 * USD, as dataforseo.com/pricing listed them on PRICES_CHECKED (Live mode unless said):
 *  - DataForSEO Labs (keyword_ideas, bulk_keyword_difficulty): $0.012 per task + $0.00012 per item;
 *  - Keywords Data, Google Ads search_volume: $0.09 per task, up to 1,000 keywords;
 *  - SERP Google organic, standard queue (task_post): $0.0006 per SERP of 10 results, +1 base price per
 *    further 10 (depth rounds up to the next ten);
 *  - AI Optimization LLM Scraper: $0.004 per result (one question = one result);
 *  - AI Optimization LLM Mentions search: $0.1 per task + $0.001 per row (the module asks for 10 rows);
 *  - AI Optimization LLM Responses: $0.0006 per task + the model's own price, passed through; that part is
 *    not listed, so the estimate takes DataForSEO's own example ($0.002 per response).
 * Managed (eigenEnterprise's account): the credit is charged that price × the Cloud's markup × today's
 * USD→EUR rate (both from `hostedDataForSeoOf(ctx).available()`). Own account: DataForSEO bills the price.
 * Estimates are upper bounds where the count is not known before the call (ideas found, rows returned).
 *
 * Pure (no server imports): the pages use it as it is.
 */

export const PRICES_CHECKED = '2026-12-15'
export const PRICES_SOURCE = 'https://dataforseo.com/pricing'

export const DFS_PRICES_USD = {
  labsTask: 0.012,
  labsItem: 0.00012,
  googleAdsTask: 0.09,
  googleAdsKeywordsPerTask: 1000,
  serpPer10: 0.0006,
  llmScraperResult: 0.004,
  llmMentionsTask: 0.1,
  llmMentionsRow: 0.001,
  llmMentionsRows: 10,
  llmResponsesTask: 0.0006,
  llmResponsesModelExample: 0.002,
} as const

/** Days and ISO weeks in an average month, for "per month" estimates. */
export const DAYS_PER_MONTH = 30
export const WEEKS_PER_MONTH = 52 / 12

/** How a USD price becomes what is charged in a mode: own = USD × 1; managed = EUR × markup × usdToEur. */
export type ChargeRate = { mode: DfsMode; currency: DfsCurrency; factor: number }

export function chargeRate(mode: DfsMode, managed: { markup: number; usdToEur: number } | null): ChargeRate | null {
  if (mode === 'own') return { mode, currency: currencyOf(mode), factor: 1 }
  return managed ? { mode, currency: currencyOf(mode), factor: managed.markup * managed.usdToEur } : null
}

const P = DFS_PRICES_USD

/** One research (search_console.keyword_research): the ideas, and at most the seeds' own numbers too (when the ideas leave a seed out). */
export function researchUsd(limit: number, seeds: number): { ideas: number; most: number } {
  const ideas = P.labsTask + limit * P.labsItem
  return { ideas, most: ideas + numbersUsd(seeds) }
}

/** Search volume, cost per click, competition and difficulty for `keywords` at one place (the refresh, a seed the ideas left out). */
export function numbersUsd(keywords: number): number {
  if (keywords <= 0) return 0
  const tasks = Math.ceil(keywords / P.googleAdsKeywordsPerTask)
  return tasks * (P.googleAdsTask + P.labsTask) + keywords * P.labsItem
}

/** One rank check of one keyword at `depth` results. */
export const rankCheckUsd = (depth: number): number => P.serpPer10 * Math.ceil(depth / 10)

/** Daily rank checks of `targets` for a month. */
export const ranksMonthUsd = (targets: number, depth: number): number => targets * rankCheckUsd(depth) * DAYS_PER_MONTH

/** One GEO question asked of one engine. */
export function geoAskUsd(engine: GeoEngine): number {
  if (engine === 'chat_gpt_scraper') return P.llmScraperResult
  if (engine === 'google_ai_overview') return P.llmMentionsTask + P.llmMentionsRows * P.llmMentionsRow
  return P.llmResponsesTask + P.llmResponsesModelExample
}

/** The weekly GEO run of `questions` on `engines`, for a month. */
export const geoMonthUsd = (questions: number, engines: readonly GeoEngine[]): number =>
  questions * engines.reduce((sum, e) => sum + geoAskUsd(e), 0) * WEEKS_PER_MONTH

/** A USD price as charged in the rate's mode, rounded to cents (never below one cent when it costs anything). */
export function charged(usd: number, rate: ChargeRate): number {
  const amount = usd * rate.factor
  // Rounded up to the cent (an estimate never shows less than it costs); the epsilon keeps float noise (1.08 × 100 = 108.00000000000001) from adding one.
  return amount > 0 ? Math.max(0.01, Math.ceil(amount * 100 - 1e-9) / 100) : 0
}
