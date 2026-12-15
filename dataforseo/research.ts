import { firstResult, type Envelope } from './api'
import type { DfsGateway } from './gateway'
import { MAX_KEYWORDS_PER_CALL, monthStart, utcMonth, type DfsStore, type KeywordMetrics, type KeywordRow, type MonthVolume, type Place, type ResearchRow } from './types'

/**
 * Keyword research and keeping the targets' numbers fresh. Shapes as documented (docs.dataforseo.com,
 * checked 2026-12-15):
 *  - Labs keyword_ideas: `result[0].items[]` with `keyword`, `keyword_info.{search_volume, cpc,
 *    competition_level, monthly_searches[]}`, `keyword_properties.keyword_difficulty`,
 *    `search_intent_info.main_intent`; up to 200 seeds, `limit` up to 1000, priced per request + item.
 *  - Google Ads search_volume: flat `result[]` with `keyword`, `search_volume`, `competition`
 *    (LOW/MEDIUM/HIGH), `cpc`, `monthly_searches[]`; up to 1000 keywords, priced per request.
 *  - Labs bulk_keyword_difficulty: `result[0].items[]` with `keyword`, `keyword_difficulty`; up to 1000.
 * Every answer is cached for the month (the numbers are monthly), so the same research in the same
 * month is not paid again.
 */

export type ResearchDeps = { store: DfsStore; gateway: DfsGateway; now: () => Date }

type MonthlySearch = { year?: unknown; month?: unknown; search_volume?: unknown }
type LabsItem = {
  keyword?: unknown
  keyword_info?: { search_volume?: unknown; cpc?: unknown; competition_level?: unknown; monthly_searches?: MonthlySearch[] | null } | null
  keyword_properties?: { keyword_difficulty?: unknown } | null
  search_intent_info?: { main_intent?: unknown } | null
}
type AdsResult = { keyword?: unknown; search_volume?: unknown; competition?: unknown; cpc?: unknown; monthly_searches?: MonthlySearch[] | null }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

function monthsOf(list: MonthlySearch[] | null | undefined): MonthVolume[] {
  const out: MonthVolume[] = []
  for (const m of list ?? []) {
    const year = int(m.year)
    const month = int(m.month)
    if (year === null || month === null || month < 1 || month > 12) continue
    out.push({ year, month, searchVolume: int(m.search_volume) })
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month)
}

export function labsMetrics(i: LabsItem): KeywordMetrics {
  return {
    searchVolume: int(i.keyword_info?.search_volume),
    competition: str(i.keyword_info?.competition_level),
    cpc: num(i.keyword_info?.cpc),
    keywordDifficulty: int(i.keyword_properties?.keyword_difficulty),
    mainIntent: str(i.search_intent_info?.main_intent),
    months: monthsOf(i.keyword_info?.monthly_searches),
  }
}

export function adsMetrics(r: AdsResult): KeywordMetrics {
  return { searchVolume: int(r.search_volume), competition: str(r.competition), cpc: num(r.cpc), keywordDifficulty: null, mainIntent: null, months: monthsOf(r.monthly_searches) }
}

const body = (place: Place, extra: Record<string, unknown>) => [{ location_code: place.locationCode, language_code: place.languageCode, ...extra }]

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * Google Ads volume, cost per click and competition, and Labs difficulty, for keywords at one place.
 * Keywords DataForSEO does not answer are absent from the map.
 */
export async function numbersFor(d: ResearchDeps, place: Place, keywords: string[]): Promise<{ metrics: Map<string, KeywordMetrics> }> {
  const metrics = new Map<string, KeywordMetrics>()
  const period = utcMonth(d.now())
  for (const batch of chunks(keywords, MAX_KEYWORDS_PER_CALL)) {
    const ads = await d.gateway.call({
      endpoint: 'keywords_data.google_ads.search_volume.live',
      request: { method: 'POST', path: '/v3/keywords_data/google_ads/search_volume/live', body: body(place, { keywords: batch }) },
      paid: true,
      period,
    })
    for (const r of (ads.tasks[0]?.result ?? []) as AdsResult[]) {
      if (typeof r.keyword === 'string') metrics.set(r.keyword, adsMetrics(r))
    }
    const kd = await d.gateway.call({
      endpoint: 'dataforseo_labs.google.bulk_keyword_difficulty.live',
      request: { method: 'POST', path: '/v3/dataforseo_labs/google/bulk_keyword_difficulty/live', body: body(place, { keywords: batch }) },
      paid: true,
      period,
    })
    for (const i of ((firstResult(kd)?.items as { keyword?: unknown; keyword_difficulty?: unknown }[] | null) ?? [])) {
      if (typeof i.keyword !== 'string') continue
      const known = metrics.get(i.keyword)
      const difficulty = int(i.keyword_difficulty)
      metrics.set(i.keyword, known ? { ...known, keywordDifficulty: difficulty } : { searchVolume: null, competition: null, cpc: null, keywordDifficulty: difficulty, mainIntent: null, months: [] })
    }
  }
  return { metrics }
}

/**
 * One research: keyword ideas for the seeds (Labs keyword_ideas, biggest volume first), plus the seeds
 * themselves when the ideas leave one out (numbersFor). Everything found is stored as an `idea`; a
 * keyword already decided on keeps its decision and gets the new numbers.
 */
export async function research(
  d: ResearchDeps,
  input: { seeds: string[]; place: Place; limit: number; by: string },
): Promise<{ research: ResearchRow; keywords: KeywordRow[] }> {
  const at = d.now()
  const spentBefore = await d.store.spendSince(monthStart(at))
  const ideas: Envelope = await d.gateway.call({
    endpoint: 'dataforseo_labs.google.keyword_ideas.live',
    request: {
      method: 'POST',
      path: '/v3/dataforseo_labs/google/keyword_ideas/live',
      body: body(input.place, { keywords: input.seeds, limit: input.limit, order_by: ['keyword_info.search_volume,desc'] }),
    },
    paid: true,
    period: utcMonth(at),
  })
  const found = new Map<string, KeywordMetrics>()
  for (const i of ((firstResult(ideas)?.items as LabsItem[] | null) ?? [])) {
    if (typeof i.keyword === 'string' && !found.has(i.keyword)) found.set(i.keyword, labsMetrics(i))
  }
  const missing = input.seeds.filter((s) => !found.has(s))
  const seedNumbers = new Map<string, KeywordMetrics | null>()
  if (missing.length > 0) {
    const n = await numbersFor(d, input.place, missing)
    for (const s of missing) seedNumbers.set(s, n.metrics.get(s) ?? null)
  }
  const list = [
    ...input.seeds.map((s) => ({ ...input.place, keyword: s, metrics: found.get(s) ?? seedNumbers.get(s) ?? null })),
    ...[...found].filter(([k]) => !input.seeds.includes(k)).map(([keyword, metrics]) => ({ ...input.place, keyword, metrics })),
  ]
  const rows = await d.store.upsertKeywords(list, { status: 'idea', by: input.by, at })
  // What this research paid: the month's recorded spend before and after (answers already stored cost nothing):
  // DataForSEO's price, and what the credit was charged (managed; 0 on the company's own account).
  const spentAfter = await d.store.spendSince(monthStart(at))
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6
  const r = await d.store.addResearch(
    {
      seeds: input.seeds,
      ...input.place,
      requestedBy: input.by,
      at,
      found: rows.length,
      costUsd: round6(spentAfter.costUsd - spentBefore.costUsd),
      chargedEur: round6(spentAfter.chargedEur - spentBefore.chargedEur),
    },
    rows.map((x) => x.id),
  )
  return { research: r, keywords: rows }
}

/**
 * The monthly refresh of every target whose numbers are older than this month (a target added by name
 * has none yet): volume, cost per click, competition and difficulty. A target DataForSEO does not
 * answer is still marked fetched this month, so it is not asked again before next month.
 */
export async function refreshTargets(d: ResearchDeps): Promise<{ targets: number; updated: number; unanswered: string[] }> {
  const at = d.now()
  const stale = await d.store.targetsStale(monthStart(at))
  const groups = new Map<string, KeywordRow[]>()
  for (const k of stale) {
    const key = `${k.locationCode}|${k.languageCode}`
    groups.set(key, [...(groups.get(key) ?? []), k])
  }
  let updated = 0
  const unanswered: string[] = []
  for (const group of groups.values()) {
    const place = { locationCode: group[0]!.locationCode, languageCode: group[0]!.languageCode }
    const { metrics } = await numbersFor(d, place, group.map((k) => k.keyword))
    const list = group.map((k) => {
      const m = metrics.get(k.keyword)
      if (m) updated += 1
      else unanswered.push(k.keyword)
      return { ...place, keyword: k.keyword, metrics: m ?? { searchVolume: null, competition: null, cpc: null, keywordDifficulty: null, mainIntent: null, months: [] } }
    })
    await d.store.upsertKeywords(list, { status: 'idea', by: null, at })
  }
  return { targets: stale.length, updated, unanswered }
}
