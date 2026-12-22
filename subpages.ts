import type { DecisionKindSpec, ModuleDecisionResult } from 'eigen-sdk/official'
import type { DayRange, KeyedSums, SearchConsoleProperty, SearchConsoleStore, Sums } from './types'
import {
  PAGE_EXCERPT_CHARS,
  PAGE_H2S_SHOWN,
  QUERY_COVERAGE_DEF,
  QUERY_COVERAGE_PAGES,
  SAME_PAGE_DEF,
  SITE_PAGES_SHOWN,
  type LandingPage,
  type PageContent,
  type QueryCoverageChoice,
  type QueryCoverageInput,
  type SitePageLine,
} from './decision-kinds'
import { addSums, emptySums, finalize, type Metrics } from './metrics'
import { pooled } from './pool'
import { indexable, pageKey, type SitePage } from './site/types'

/**
 * Which subpages the site's search queries call for (search_console.suggest_subpages; on demand,
 * never on the tick). Every judgement is Clef's (decision-kinds.ts); this file only gathers the
 * stored numbers and the site inventory (site/: what is on each page), groups by Clef's answers and
 * formats. Google's URLs are merged per canonical page (two URLs with one canonical are one page):
 *
 *  1. Candidates (structure): the queries of the site's `PAGES_SCANNED` pages with most
 *     impressions (read page by page, so each query's landing pages are known) that have at least
 *     `minImpressions` impressions in the range, most impressions first, the first `limit`.
 *  2. Clef, per candidate (`search_console.query_coverage`), reading the landing pages' title,
 *     headings and opening text and the site's other pages: answered by a page the site has,
 *     needs a page of its own, or no topic for a page.
 *  3. Grouping (Clef, `search_console.same_page`): the "needs its own page" queries, most
 *     impressions first; each is asked against every group so far (that group's lead first) and
 *     joins the first group Clef says one page answers together with it (Clef also sees which of the
 *     site's pages Google shows for both: a one-site stand-in for SERP overlap); otherwise it starts a group.
 *  4. Per group (structure): its numbers summed, the page its queries land on most (the parent),
 *     and a proposed path = the parent's path + the lead query as a URL slug (formatting only).
 *
 * A decision Clef does not decide (pending / observed) puts the query in `undecided`, never guessed.
 */

/** The site's pages read query by query for landing pages (most impressions first). */
export const PAGES_SCANNED = 50
/** Clef calls at once. */
const CONCURRENCY = 5

export type Decide = <I, C extends string>(kind: DecisionKindSpec<I, C>, input: I) => Promise<ModuleDecisionResult<C>>

export type SuggestSubpagesOptions = { limit: number; minImpressions: number }

type QueryMetrics = Metrics & { query: string }

export type SubpageSuggestion = {
  /** The proposed URL path (the parent page's path + the lead query as a slug); a starting point. */
  path: string
  /** The existing page the group's queries land on most: the new page would sit under it. */
  parentPage: string
  /** The group's query with the most impressions. */
  leadQuery: string
  queries: QueryMetrics[]
} & Metrics

export type SubpageSuggestions = {
  /** How many queries were judged. */
  considered: number
  /** New pages, most impressions first. */
  suggestions: SubpageSuggestion[]
  /** Queries a page the site has answers (with the page Google sends them to most). */
  answered: Array<{ query: string; landsOn: string | null }>
  notATopic: string[]
  /** Clef gave no decision (pending / observed). */
  undecided: string[]
}

const byImpressions = (a: KeyedSums, b: KeyedSums) => b.impressions - a.impressions || b.clicks - a.clicks || a.key.localeCompare(b.key)

/** A query as a URL slug: lower case, accents dropped, anything but a–z/0–9 one hyphen. Formatting, no meaning. */
export function slugOf(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!slug) throw new Error(`search-console: the query "${text}" gives no URL slug (no letters or digits a–z/0–9)`)
  return slug
}

/** The parent's path + slug: `https://x.com/` + `seo audit` → `/seo-audit`, `https://x.com/services/` → `/services/seo-audit`. */
export function pathUnder(parentPage: string, slug: string): string {
  let pathname: string
  try {
    pathname = new URL(parentPage).pathname
  } catch {
    throw new Error(`search-console: the page "${parentPage}" is no URL`)
  }
  return `${pathname.replace(/\/+$/, '')}/${slug}`
}

/** A page's content for Clef, from the inventory (null fields when the page was not read). */
function contentOf(key: string, page: SitePage | undefined): PageContent {
  return {
    url: key,
    title: page?.title ?? null,
    h1: page?.h1 ?? null,
    h2s: (page?.h2s ?? []).slice(0, PAGE_H2S_SHOWN),
    excerpt: (page?.mainText ?? '').slice(0, PAGE_EXCERPT_CHARS),
    lang: page?.lang ?? null,
  }
}

export async function suggestSubpages(
  store: Pick<SearchConsoleStore, 'pageSums' | 'querySums'>,
  property: Pick<SearchConsoleProperty, 'id' | 'siteUrl'>,
  site: SitePage[],
  range: DayRange,
  opts: SuggestSubpagesOptions,
  decide: Decide,
): Promise<SubpageSuggestions> {
  // The inventory: every URL (as listed, and where it ended up) → the page it stands for (its canonical).
  const keyOf = new Map<string, string>()
  for (const p of site) {
    keyOf.set(p.url, pageKey(p))
    if (p.finalUrl) keyOf.set(p.finalUrl, pageKey(p))
  }
  const byKey = new Map<string, SitePage>()
  for (const p of site) {
    const k = pageKey(p)
    const had = byKey.get(k)
    // The row that IS the canonical wins over one that only points at it.
    if (!had || (p.finalUrl ?? p.url) === k) byKey.set(k, p)
  }
  const canonical = (url: string) => keyOf.get(url) ?? url

  const [pageRows, queryRows] = await Promise.all([store.pageSums(property.id, range), store.querySums(property.id, range)])
  const pages = [...pageRows].sort(byImpressions)
  const impressionsOf = new Map<string, number>()
  for (const p of pages) impressionsOf.set(canonical(p.key), (impressionsOf.get(canonical(p.key)) ?? 0) + p.impressions)

  const sitePages: SitePageLine[] = [...new Set(site.filter(indexable).map(pageKey))]
    .sort((a, b) => (impressionsOf.get(b) ?? 0) - (impressionsOf.get(a) ?? 0) || a.localeCompare(b))
    .slice(0, SITE_PAGES_SHOWN)
    .map((k) => ({ url: k, title: byKey.get(k)?.title ?? null, h1: byKey.get(k)?.h1 ?? null }))

  // Per page its queries (the pages with most impressions), merged per canonical page; per query the pages it lands on.
  const scanned = pages.slice(0, PAGES_SCANNED)
  const perUrl = await Promise.all(scanned.map(async (p) => ({ key: canonical(p.key), queries: await store.querySums(property.id, range, { page: p.key }) })))
  const perPage = new Map<string, Map<string, Sums>>()
  for (const p of perUrl) {
    const qs = perPage.get(p.key) ?? new Map<string, Sums>()
    for (const q of p.queries) qs.set(q.key, addSums(qs.get(q.key) ?? emptySums(), q))
    perPage.set(p.key, qs)
  }
  const landingOf = new Map<string, Array<{ url: string; sums: Sums }>>()
  const topQueriesOf = new Map<string, string[]>()
  for (const [url, qs] of perPage) {
    const ranked = [...qs].map(([key, sums]) => ({ key, ...sums })).sort(byImpressions)
    topQueriesOf.set(url, ranked.slice(0, 6).map((q) => q.key))
    for (const q of ranked) {
      const list = landingOf.get(q.key) ?? []
      list.push({ url, sums: q })
      landingOf.set(q.key, list)
    }
  }

  const candidates = [...queryRows]
    .filter((q) => q.impressions >= opts.minImpressions && landingOf.has(q.key))
    .sort(byImpressions)
    .slice(0, opts.limit)

  const landingFor = (query: string) =>
    [...(landingOf.get(query) ?? [])].sort((a, b) => b.sums.impressions - a.sums.impressions || a.url.localeCompare(b.url))

  // 2. Coverage, one Clef decision per candidate.
  const coverage = await pooled(candidates, CONCURRENCY, async (q) => {
    const landing: LandingPage[] = landingFor(q.key)
      .slice(0, QUERY_COVERAGE_PAGES)
      .map((l) => ({
        ...contentOf(l.url, byKey.get(l.url)),
        impressions: l.sums.impressions,
        position: finalize(l.sums).position,
        topQueries: (topQueriesOf.get(l.url) ?? []).filter((x) => x !== q.key).slice(0, 5),
      }))
    const m = finalize(q)
    const input: QueryCoverageInput = { siteUrl: property.siteUrl, query: q.key, clicks: m.clicks, impressions: m.impressions, ctr: m.ctr, position: m.position, landing, sitePages }
    return { q, result: await decide<QueryCoverageInput, QueryCoverageChoice>(QUERY_COVERAGE_DEF, input) }
  })

  const out: SubpageSuggestions = { considered: candidates.length, suggestions: [], answered: [], notATopic: [], undecided: [] }
  const needing: KeyedSums[] = []
  for (const { q, result } of coverage) {
    if (result.outcome !== 'decided') out.undecided.push(q.key)
    else if (result.choice === 'answered') out.answered.push({ query: q.key, landsOn: landingFor(q.key)[0]?.url ?? null })
    else if (result.choice === 'not_a_topic') out.notATopic.push(q.key)
    else needing.push(q)
  }

  // 3. Groups: each query joins the first group Clef says one page answers with it (candidates are by impressions, so a group's lead has most).
  const landsOn = (query: string) => new Set(landingFor(query).map((l) => l.url))
  const groups: KeyedSums[][] = []
  for (const q of needing) {
    const mine = landsOn(q.key)
    const answers = await pooled(groups, CONCURRENCY, (g) =>
      decide(SAME_PAGE_DEF, { siteUrl: property.siteUrl, query: q.key, group: g.map((x) => x.key), sharedPages: [...landsOn(g[0].key)].filter((u) => mine.has(u)).sort() }),
    )
    const at = answers.findIndex((a) => a.outcome === 'decided' && a.choice === 'one_page')
    if (at >= 0) groups[at].push(q)
    else if (answers.some((a) => a.outcome !== 'decided')) out.undecided.push(q.key)
    else groups.push([q])
  }

  // 4. Per group: numbers, parent page, path.
  for (const g of groups) {
    const onPage = new Map<string, number>()
    for (const q of g) for (const l of landingFor(q.key)) onPage.set(l.url, (onPage.get(l.url) ?? 0) + l.sums.impressions)
    const parentPage = [...onPage].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0]
    if (!parentPage) throw new Error(`search-console: the query "${g[0].key}" lands on no page Google reported`)
    const lead = g[0].key
    out.suggestions.push({
      path: pathUnder(parentPage, slugOf(lead)),
      parentPage,
      leadQuery: lead,
      queries: g.map((q) => ({ query: q.key, ...finalize(q) })),
      ...finalize(g.reduce<Sums>((s, q) => addSums(s, q), emptySums())),
    })
  }
  out.suggestions.sort((a, b) => b.impressions - a.impressions || a.path.localeCompare(b.path))
  return out
}
