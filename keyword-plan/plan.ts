import { addDays } from '../sync/days'
import { addSums, emptySums, finalize, type Metrics } from '../metrics'
import type { DayRange, KeyedSums, SearchConsoleProperty, SearchConsoleStore } from '../types'
import { dataWarnings, siteCurve, type CtrCheck, type DataWarning } from './ctr'
import type { PageFit, PageFitInput, PagesRedundancy, PagesRedundancyInput, QueryIntent, QueryIntentInput } from './decision-kinds'
import { competingWith, shapePlan, type Consolidation, type FitPage, type KeywordMove, type Lever, type NotWorthIt, type PositionBand } from './levers'
import { urlKey, type SiteRead } from './site-read'
import type { WriteInput, Written } from './write'

/**
 * search_console.keyword_plan (plan/phase-seo-modules.md §2.3): what to change on which page so the
 * company ranks better for ONE keyword. Each step on the engine its shape calls for:
 *  1. structure: the keyword's numbers per page and per week, every page's other searches, the
 *     site's own CTR per position, our pages' title, headings, text and content links (the site
 *     inventory's last reading, site-read.ts);
 *  2. Clef: what the search wants (and which of the site's busiest searches are brand searches, kept
 *     out of the site's CTR curve); per candidate page whether it answers the keyword; for two
 *     competing pages whether one is redundant;
 *  3. structure: the move and its levers (levers.ts, ctr.ts);
 *  4. the LLM writes only the wording the levers ask for (write.ts).
 * Nothing on the website changes: the plan is a proposal; website.update_page / create_page apply it.
 */

export type KeywordPlanDeps = {
  store: Pick<SearchConsoleStore, 'queryPageSums' | 'querySums' | 'pageSums'>
  /** The site's last reading. A site never read is refused before a plan starts (search_console.keyword_plan): no plan is judged without the pages' content. */
  site: () => Promise<SiteRead>
  decideFit: (input: PageFitInput) => Promise<PageFit>
  decideIntent: (input: QueryIntentInput) => Promise<QueryIntent>
  decideRedundancy: (input: PagesRedundancyInput) => Promise<PagesRedundancy>
  write: (input: WriteInput) => Promise<Written>
}

/** At most this many pages are judged per plan (each one Clef question). */
export const MAX_CANDIDATES = 16
/** The other searches read per page. */
export const NEIGHBOUR_QUERIES = 10
/** The site's busiest searches (by clicks) checked for brand searches before they shape the site's CTR curve. */
export const BRAND_CHECK_QUERIES = 20
/** Pages named to Clef for a search's intent. */
const INTENT_PAGES = 3

export type PlanPage = {
  url: string
  title: string | null
  fit: PageFit
  /** The keyword's numbers on this page; null when Google showed it for the keyword on no day of the range. */
  keyword: Metrics | null
  /** Its share of the keyword's impressions across our pages (0–1). */
  share: number
  /** Whether its title, headings and text were read, or only its address and searches. */
  contentRead: boolean
}

export type KeywordPlan = {
  keyword: string
  range: DayRange
  intent: QueryIntent
  /** The keyword across all our pages over the range. */
  total: Metrics
  move: KeywordMove
  reason: NotWorthIt | null
  band: PositionBand
  ctr: CtrCheck
  levers: Lever[]
  target: PlanPage | null
  /** new_page: the related page it sits under. */
  parent: PlanPage | null
  consolidation: Consolidation[]
  linkFrom: PlanPage[]
  /** The link texts our pages already use for the target, in their content. */
  existingAnchors: string[]
  /** Every page judged, best-placed for the keyword first. */
  pages: PlanPage[]
  /** Pages known but not judged (beyond MAX_CANDIDATES, the least visible left out). */
  notJudged: number
  /** When the site was last read (ISO): how old the page text is. */
  siteReadAt: string
  /** Judge the change again after this many days (compare equal windows before and after). */
  recheckAfterDays: number | null
  dataWarnings: DataWarning[]
  written: Written | null
}

/** A search term as Google stores it: lower case, single spaces. */
export function normalizeKeyword(keyword: string): string {
  return keyword.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The range in whole weeks ending on its last day, oldest first (a shorter first week when it does not divide). */
export function weeksOf(range: DayRange): DayRange[] {
  const out: DayRange[] = []
  for (let to = range.to; to >= range.from; to = addDays(to, -7)) {
    const from = addDays(to, -6)
    out.unshift({ from: from < range.from ? range.from : from, to })
  }
  return out
}

const byImpressions = (a: KeyedSums, b: KeyedSums) => b.impressions - a.impressions || b.clicks - a.clicks || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
/** Query sums of one page's URLs, per query. */
function atQueries(rows: readonly KeyedSums[]): Map<string, KeyedSums> {
  const out = new Map<string, KeyedSums>()
  for (const r of rows) {
    const had = out.get(r.key)
    out.set(r.key, had ? { ...addSums(had, r), key: r.key } : r)
  }
  return out
}

const total = (rows: readonly KeyedSums[]) => rows.reduce((s, r) => addSums(s, r), emptySums())

export async function keywordPlan(
  d: KeywordPlanDeps,
  property: Pick<SearchConsoleProperty, 'id' | 'siteUrl'>,
  range: DayRange,
  rawKeyword: string,
): Promise<KeywordPlan> {
  const keyword = normalizeKeyword(rawKeyword)
  if (!keyword) throw new Error('The keyword is empty.')

  const weeks = weeksOf(range)
  const [rawForKeyword, rawSitewide, allQueries, site, rawWeekly] = await Promise.all([
    d.store.queryPageSums(property.id, range, keyword),
    d.store.pageSums(property.id, range),
    d.store.querySums(property.id, range),
    d.site(),
    Promise.all(weeks.map((w) => d.store.queryPageSums(property.id, w, keyword))),
  ])
  // Google's URLs at the address each page stands for (a redirect or a canonical folds two URLs into one page); pages Google should not show are left out.
  const pageKey = (url: string) => {
    const k = urlKey(url)
    return site.aliases.get(k) ?? k
  }
  const atPages = (rows: readonly KeyedSums[]) => {
    const out = new Map<string, KeyedSums & { urls: string[] }>()
    for (const r of rows) {
      const key = pageKey(r.key)
      if (site.excluded.has(urlKey(r.key)) || site.excluded.has(key)) continue
      const had = out.get(key)
      out.set(key, had ? { ...addSums(had, r), key, urls: [...had.urls, r.key] } : { ...r, key, urls: [r.key] })
    }
    return out
  }
  const keywordByKey = atPages(rawForKeyword)
  const forKeyword = [...keywordByKey.values()]
  const visibility = new Map([...atPages(rawSitewide)].map(([k, r]) => [k, r.impressions]))
  const weekly = rawWeekly.map((rows) => atPages(rows))
  const siteByKey = new Map(site.pages.map((p) => [p.url, p]))
  const linked = new Set(site.links.map((l) => `${l.fromUrl} ${l.toUrl}`))
  const kwTotal = total(forKeyword)

  // The search's intent, and the site's busiest other searches checked for brand ones (kept out of its CTR curve).
  const busiest = allQueries.filter((q) => q.key !== keyword).sort((a, b) => b.clicks - a.clicks || byImpressions(a, b)).slice(0, BRAND_CHECK_QUERIES)
  const pagesFor = async (query: string) =>
    [...(query === keyword ? forKeyword : [...atPages(await d.store.queryPageSums(property.id, range, query)).values()])].sort(byImpressions).slice(0, INTENT_PAGES).map((r) => r.key)
  const [intent, busiestIntents] = await Promise.all([
    d.decideIntent({ query: keyword, siteUrl: property.siteUrl, pages: await pagesFor(keyword) }),
    Promise.all(busiest.map(async (q) => d.decideIntent({ query: q.key, siteUrl: property.siteUrl, pages: await pagesFor(q.key) }))),
  ])
  const brand = new Set(busiest.filter((_q, i) => busiestIntents[i] === 'brand').map((q) => q.key))
  const curve = siteCurve(allQueries, new Set([keyword, ...brand]))

  // Candidates: pages shown for the keyword (most impressions first), then our other pages by how visible they are.
  const order: string[] = []
  const add = (url: string) => {
    const k = pageKey(url)
    if (!order.includes(k)) order.push(k)
  }
  ;[...forKeyword].sort(byImpressions).forEach((r) => add(r.key))
  // Our pages Google showed for anything, then pages it never showed (from the site reading), most visible first.
  ;[...siteByKey.keys()].sort((a, b) => (visibility.get(b) ?? 0) - (visibility.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0)).forEach(add)
  const candidates = order.slice(0, MAX_CANDIDATES)

  const judged = await Promise.all(
    candidates.map(async (key) => {
      const sitePage = siteByKey.get(key) ?? null
      const row = keywordByKey.get(key)
      const url = key
      // Its other searches over every URL Google knows it by.
      const perUrl = await Promise.all((row?.urls ?? [key]).map((u) => d.store.querySums(property.id, range, { page: u })))
      const queries = [...atQueries(perUrl.flat()).values()]
        .filter((q) => q.key !== keyword)
        .sort(byImpressions)
        .slice(0, NEIGHBOUR_QUERIES)
        .map((q) => q.key)
      const headings = sitePage?.headings ?? []
      const fit = await d.decideFit({ keyword, url, title: sitePage?.title ?? null, headings, text: sitePage?.text ?? null, queries })
      const page: FitPage = {
        url,
        fit,
        keyword: row ? finalize(row) : null,
        share: row && kwTotal.impressions ? row.impressions / kwTotal.impressions : 0,
        clickShare: row && kwTotal.clicks ? row.clicks / kwTotal.clicks : 0,
        weekly: weekly.map((m) => m.get(key)?.impressions ?? 0),
        visibility: visibility.get(key) ?? 0,
      }
      return { page, title: sitePage?.title ?? null, headings, text: sitePage?.text ?? null, queries, contentRead: sitePage !== null }
    }),
  )
  const byUrl = new Map(judged.map((j) => [j.page.url, j]))
  const pages = judged.map((j) => j.page)

  // Real competition only (levers.ts competingWith); Clef says whether each rival is redundant.
  const competing = competingWith(pages, intent)
  const redundancy = new Map<string, PagesRedundancy>()
  if (competing) {
    const t = byUrl.get(competing.target.url)!
    await Promise.all(
      competing.rivals.map(async (r) => {
        const rv = byUrl.get(r.url)!
        redundancy.set(r.url, await d.decideRedundancy({ keyword, a: { url: t.page.url, title: t.title, text: t.text }, b: { url: rv.page.url, title: rv.title, text: rv.text } }))
      }),
    )
  }
  const shape = shapePlan({ pages, intent, curve, redundancy, links: (from, to) => linked.has(`${from} ${to}`) })
  const existingAnchors = shape.target ? [...new Set(site.links.filter((l) => l.toUrl === shape.target!.url && l.fromUrl !== shape.target!.url).map((l) => l.anchor.trim()).filter(Boolean))] : []

  const view = (p: FitPage | null): PlanPage | null => {
    if (!p) return null
    const j = byUrl.get(p.url)!
    return { url: p.url, title: j.title, fit: p.fit, keyword: p.keyword, share: p.share, contentRead: j.contentRead }
  }
  const forWriter = (p: FitPage | null) => {
    if (!p) return null
    const j = byUrl.get(p.url)!
    return { url: p.url, title: j.title, headings: j.headings, text: j.text }
  }
  const target = byUrl.get(shape.target?.url ?? '') ?? null
  const written =
    shape.levers.length === 0
      ? null
      : await d.write({
          keyword,
          intent,
          move: shape.move,
          levers: shape.levers,
          target: forWriter(shape.move === 'new_page' ? null : shape.target),
          parent: forWriter(shape.parent),
          neighbourQueries: target ? target.queries : [...new Set(shape.linkFrom.flatMap((p) => byUrl.get(p.url)!.queries))].slice(0, NEIGHBOUR_QUERIES),
          linkFrom: shape.linkFrom.map((p) => forWriter(p)!),
          existingAnchors,
        })

  const placed = (p: FitPage) => p.keyword?.position ?? Number.POSITIVE_INFINITY
  return {
    keyword,
    range,
    intent,
    total: finalize(kwTotal),
    move: shape.move,
    reason: shape.reason,
    band: shape.band,
    ctr: shape.ctr,
    levers: shape.levers,
    target: view(shape.target),
    parent: view(shape.parent),
    consolidation: shape.consolidation,
    linkFrom: shape.linkFrom.map((p) => view(p)!),
    existingAnchors,
    pages: [...pages]
      .sort((a, b) => placed(a) - placed(b) || (b.keyword?.impressions ?? 0) - (a.keyword?.impressions ?? 0) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
      .map((p) => view(p)!),
    notJudged: order.length - candidates.length,
    siteReadAt: site.readAt.toISOString(),
    recheckAfterDays: shape.recheckAfterDays,
    dataWarnings: dataWarnings(range),
    written,
  }
}
