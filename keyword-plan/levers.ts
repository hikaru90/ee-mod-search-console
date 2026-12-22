import type { Metrics } from '../metrics'
import { ctrCheck, type CtrCheck, type SiteCurve } from './ctr'
import type { PageFit, PagesRedundancy, QueryIntent } from './decision-kinds'

/**
 * Improving one keyword (plan/phase-seo-modules.md §2.3): the structure part, no model. Clef has
 * answered the closed-set questions (does a page answer the keyword, what does the search want,
 * are two competing pages redundant); this file turns those answers and Search Console's numbers
 * into the move and its levers by a fixed table. The LLM (write.ts) then only writes the wording.
 *
 * The table follows Google's own guidance and measured studies (research 2026-12-14):
 *  - an answering page exists → improve the best-placed one, never a second page (doorway policy;
 *    Search Console's bubble-chart guide: create a page only when none exists, "to centralize");
 *  - none answers, but a page that partly answers is already shown (≤ position 20) → add the missing
 *    section to it (passage ranking ranks sections; rater guidelines: "Slightly Meets" = covers only
 *    part of the need);
 *  - otherwise a new page, under its closest related page as parent (a browseable hierarchy, not a
 *    doorway); with no related page at all it is flagged as outside the site's current focus;
 *  - the searcher wants another website → not worth it;
 *  - title: only on page-1 evidence (ctr.ts); content: not in the top 3; internal links from related
 *    pages; consolidate: only real, measurable competition (below), then Clef says merge or separate.
 */

/** Where the keyword's page stands on Google: top 3, rest of page 1, page 2, further back, or not shown. */
export type PositionBand = 'top3' | 'page1' | 'page2' | 'deep' | 'absent'

export function positionBand(m: Metrics | null): PositionBand {
  if (!m || m.position === null) return 'absent'
  if (m.position <= 3) return 'top3'
  if (m.position <= 10) return 'page1'
  if (m.position <= 20) return 'page2'
  return 'deep'
}

export type KeywordMove = 'improve_page' | 'add_section' | 'new_page' | 'not_worth_it'
/** Why not_worth_it: the search is for another website, or the page is in the top 3 with a normal CTR and nothing to link from. */
export type NotWorthIt = 'other_website' | 'already_top'

/**
 *  - title: rewrite the title (and description) — the CTR is clearly below what the position should give;
 *  - content: the sections the page lacks for the keyword (add_section: the one missing part);
 *  - internal_links: links from our related pages to the target, descriptive anchors;
 *  - consolidate: two of our answering pages really compete — merge the redundant one (301) or separate their needs;
 *  - new_page: write the page none of ours is yet.
 */
export type Lever = 'title' | 'content' | 'internal_links' | 'consolidate' | 'new_page'

/** A partly-answering page counts as "already shown" up to this position (page 2). */
export const SHOWN_PARTLY_MAX_POSITION = 20
/** A page competes only with at least this share of the keyword's impressions (and so must the target). */
export const COMPETING_MIN_SHARE = 0.2
/** …and when the top page between the two changed at least this often week to week (or both take COMPETING_MIN_SHARE of the clicks). */
export const COMPETING_MIN_SWAPS = 2
/** Links proposed per plan (one per linking page): a few good contextual links, not a link farm. */
export const MAX_LINK_SOURCES = 5
/** Re-judge a title change after this many days (recrawl + a 28-day window); content and link changes after RECHECK_CONTENT_DAYS. */
export const RECHECK_TITLE_DAYS = 28
export const RECHECK_CONTENT_DAYS = 56

export type FitPage = {
  url: string
  fit: PageFit
  /** The keyword's numbers on this page (null: not shown for it on any day of the range). */
  keyword: Metrics | null
  /** This page's share of the keyword's impressions and clicks across our pages (0–1). */
  share: number
  clickShare: number
  /** The keyword's impressions on this page per week of the range, oldest first. */
  weekly: number[]
  /** The page's impressions for all searches over the range (how visible it is). */
  visibility: number
}

export type Consolidation = { url: string; redundancy: PagesRedundancy; action: 'merge_into_target' | 'separate_needs' }

export type PlanShape = {
  move: KeywordMove
  reason: NotWorthIt | null
  target: FitPage | null
  /** new_page: the related page it sits under (null: nothing on the site is related). */
  parent: FitPage | null
  band: PositionBand
  ctr: CtrCheck
  levers: Lever[]
  consolidation: Consolidation[]
  linkFrom: FitPage[]
  recheckAfterDays: number | null
}

const cmpUrl = (a: FitPage, b: FitPage) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)

/** Better placed first: lower position, then more impressions, then by URL. */
function betterPlaced(a: FitPage, b: FitPage): number {
  const pa = a.keyword?.position ?? Number.POSITIVE_INFINITY
  const pb = b.keyword?.position ?? Number.POSITIVE_INFINITY
  return pa - pb || (b.keyword?.impressions ?? 0) - (a.keyword?.impressions ?? 0) || cmpUrl(a, b)
}

const moreVisible = (a: FitPage, b: FitPage) => b.visibility - a.visibility || cmpUrl(a, b)

/** How often the page with more of the keyword's impressions changed between a and b, week to week (weeks where neither was shown are skipped). */
export function leaderSwaps(a: readonly number[], b: readonly number[]): number {
  let last: 'a' | 'b' | null = null
  let swaps = 0
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x === y) continue
    const lead = x > y ? 'a' : 'b'
    if (last !== null && lead !== last) swaps++
    last = lead
  }
  return swaps
}

/** The target the table picks (shared by competingWith and shapePlan, so both see the same one). */
function pickTarget(pages: readonly FitPage[], intent: QueryIntent): { move: KeywordMove; target: FitPage | null } {
  if (intent === 'other_website') return { move: 'not_worth_it', target: null }
  const answering = pages.filter((p) => p.fit === 'answers').sort(betterPlaced)
  if (answering.length) return { move: 'improve_page', target: answering[0]! }
  const shownPartly = pages
    .filter((p) => p.fit === 'partly' && p.keyword?.position != null && p.keyword.position <= SHOWN_PARTLY_MAX_POSITION)
    .sort(betterPlaced)
  if (shownPartly.length) return { move: 'add_section', target: shownPartly[0]! }
  return { move: 'new_page', target: null }
}

/**
 * Our other answering pages that really compete with the target for the keyword: both hold at least
 * COMPETING_MIN_SHARE of its impressions, and the lead swaps week to week or both take a real share of
 * the clicks. (Ahrefs 2024: of 80 keywords with several of a site's pages ranking, 1 needed action.)
 */
export function competingWith(pages: readonly FitPage[], intent: QueryIntent): { target: FitPage; rivals: FitPage[] } | null {
  const { move, target } = pickTarget(pages, intent)
  if (move !== 'improve_page' || !target || target.share < COMPETING_MIN_SHARE) return null
  const rivals = pages.filter(
    (p) =>
      p.url !== target.url &&
      p.fit === 'answers' &&
      p.share >= COMPETING_MIN_SHARE &&
      (leaderSwaps(target.weekly, p.weekly) >= COMPETING_MIN_SWAPS || (p.clickShare >= COMPETING_MIN_SHARE && target.clickShare >= COMPETING_MIN_SHARE)),
  )
  return rivals.length ? { target, rivals: rivals.sort(betterPlaced) } : null
}

export type ShapeInput = {
  pages: readonly FitPage[]
  intent: QueryIntent
  /** The site's own CTR curve (ctr.ts); null when it could not be built. */
  curve: SiteCurve | null
  /** Clef's answer per rival of competingWith (by URL). */
  redundancy: ReadonlyMap<string, PagesRedundancy>
  /** Whether a page already links to another in its own content (site reading); such a link is never proposed again. */
  links: (fromUrl: string, toUrl: string) => boolean
}

export function shapePlan(input: ShapeInput): PlanShape {
  const { pages, intent, curve, redundancy, links } = input
  const { move, target } = pickTarget(pages, intent)
  const none: PlanShape = {
    move: 'not_worth_it',
    reason: 'other_website',
    target: null,
    parent: null,
    band: 'absent',
    ctr: { verdict: 'not_applicable', expected: null, observedUpper: null },
    levers: [],
    consolidation: [],
    linkFrom: [],
    recheckAfterDays: null,
  }
  if (move === 'not_worth_it') return none

  const related = pages.filter((p) => p.fit !== 'off_topic' && p.url !== target?.url)
  const byRelevance = [...related].sort((a, b) => (a.fit === b.fit ? moreVisible(a, b) : a.fit === 'answers' ? -1 : 1))

  if (move === 'new_page') {
    const parent = [...related].filter((p) => p.fit === 'partly').sort(moreVisible)[0] ?? byRelevance[0] ?? null
    const linkFrom = (parent ? [parent, ...byRelevance.filter((p) => p.url !== parent.url)] : byRelevance).slice(0, MAX_LINK_SOURCES)
    return {
      ...none,
      move,
      reason: null,
      parent,
      levers: linkFrom.length ? ['new_page', 'internal_links'] : ['new_page'],
      linkFrom,
      recheckAfterDays: RECHECK_CONTENT_DAYS,
    }
  }

  const t = target!
  const band = positionBand(t.keyword)
  const ctr = ctrCheck(t.keyword, curve, intent === 'brand')
  const rivals = competingWith(pages, intent)?.rivals ?? []
  const consolidation = rivals.map((r): Consolidation => {
    const verdict = redundancy.get(r.url)
    if (!verdict) throw new Error(`No redundancy decision for the competing page ${r.url}`)
    return { url: r.url, redundancy: verdict, action: verdict === 'redundant' ? 'merge_into_target' : 'separate_needs' }
  })
  // A page merged into the target gets a 301, not a link.
  const merged = new Set(consolidation.filter((c) => c.action === 'merge_into_target').map((c) => c.url))
  const linkFrom = byRelevance.filter((p) => !merged.has(p.url) && !links(p.url, t.url)).slice(0, MAX_LINK_SOURCES)

  const levers: Lever[] = []
  if (ctr.verdict === 'below') levers.push('title')
  if (move === 'add_section' || band !== 'top3') levers.push('content')
  // In the top 3 links add little; they are proposed where the page still has to climb.
  if (linkFrom.length && (move === 'add_section' || band !== 'top3')) levers.push('internal_links')
  if (consolidation.length) levers.push('consolidate')
  if (!levers.length) return { ...none, reason: 'already_top', target: t, band, ctr }

  const onlyTitle = levers.length === 1 && levers[0] === 'title'
  return { move, reason: null, target: t, parent: null, band, ctr, levers, consolidation, linkFrom, recheckAfterDays: onlyTitle ? RECHECK_TITLE_DAYS : RECHECK_CONTENT_DAYS }
}
