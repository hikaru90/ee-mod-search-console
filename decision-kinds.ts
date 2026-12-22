import type { DecisionKindSpec } from 'eigen-sdk/official'

/**
 * The SEO module's decision kinds (plan/phase-seo-modules.md §2.3; AGENTS.md "decision shape picks
 * the engine"). search_console.suggest_subpages asks which subpages the site's search queries call
 * for. Every judgement in it is a closed set, so Clef decides; there is no LLM call (owner,
 * 2026-12-14: "heavily use decision models instead of LLM calls"). Code only gathers the numbers,
 * groups by Clef's answers and formats the result.
 *
 *  - `search_console.query_coverage`: per search query (with the landing pages' content from the site
 *    inventory, site/), does a page the site already has answer it,
 *    does it call for a page of its own, or is it no topic for a page (the company's own name, a
 *    navigational or too vague search, unrelated to the site)?
 *  - `search_console.same_page`: two queries that each call for a page of their own — would one
 *    page answer both? Asked pairwise (the set of groups differs per call), as brain.entity_same.
 *
 * Both ENFORCED from the start: there is no current judge, and nothing is acted on — the tool only
 * returns suggestions a person reads. The log keeps the queries and URLs (search terms people typed
 * into Google about the company's site; admins and members see them on the SEO page anyway).
 *
 * Plain specs (contracts/sdk/official/decisions.ts): the core's catalog (modules/decision-kinds.ts)
 * makes them kinds with defineDecisionKind; live.ts asks them through ctx.decisions.
 */

/** What a page of the site is about, from the site inventory (site/): its outline and opening text. */
export type PageContent = {
  /** The page's canonical URL (two URLs with one canonical are one page). */
  url: string
  title: string | null
  h1: string | null
  /** At most PAGE_H2S_SHOWN. */
  h2s: string[]
  /** The start of its main text, at most PAGE_EXCERPT_CHARS. */
  excerpt: string
  lang: string | null
}

/** One page a query led to: its content, the query's numbers on it, and what else brings people there. */
export type LandingPage = PageContent & {
  impressions: number
  position: number | null
  /** The page's own top queries (by impressions), without this one. */
  topQueries: string[]
}

/** A page of the site in the overview Clef reads: URL, title and H1. */
export type SitePageLine = { url: string; title: string | null; h1: string | null }

export type QueryCoverageInput = {
  siteUrl: string
  query: string
  clicks: number
  impressions: number
  ctr: number | null
  position: number | null
  /** Where Google sent people for this query, most impressions first (at most QUERY_COVERAGE_PAGES). */
  landing: LandingPage[]
  /** The site's indexable pages (at most SITE_PAGES_SHOWN), so Clef sees what exists beyond the landing pages. */
  sitePages: SitePageLine[]
}

export type QueryCoverageChoice = 'answered' | 'needs_own_page' | 'not_a_topic'
export const QUERY_COVERAGE_CHOICES = ['answered', 'needs_own_page', 'not_a_topic'] as const satisfies readonly QueryCoverageChoice[]

export const QUERY_COVERAGE_PAGES = 3
export const SITE_PAGES_SHOWN = 150
export const PAGE_H2S_SHOWN = 12
export const PAGE_EXCERPT_CHARS = 500

const num = (n: number | null, digits = 1) => (n === null ? '(none)' : n.toFixed(digits))
const none = (s: string | null) => s ?? '(none)'

const landingText = (l: LandingPage) =>
  [
    `- ${l.url}${l.lang ? ` (language ${l.lang})` : ''}`,
    `  title: ${none(l.title)}`,
    `  main heading: ${none(l.h1)}`,
    `  sections: ${l.h2s.length ? l.h2s.join(' | ') : '(none)'}`,
    `  text begins: ${l.excerpt || '(no text)'}`,
    `  this search here: ${l.impressions} impressions, average position ${num(l.position)}`,
    `  the page's own top searches: ${l.topQueries.length ? l.topQueries.map((q) => `"${q}"`).join(', ') : '(none shown)'}`,
  ].join('\n')

const siteLine = (p: SitePageLine) => `- ${p.url} — ${none(p.title)}${p.h1 && p.h1 !== p.title ? ` / ${p.h1}` : ''}`

export const QUERY_COVERAGE_DEF: DecisionKindSpec<QueryCoverageInput, QueryCoverageChoice> = {
  id: 'search_console.query_coverage',
  module: 'search_console',
  title: 'Does a page answer this search, or does it need its own page?',
  instructions:
    'A company wants to know which new subpages of its website would serve what people search for on Google. Below is one search that showed the site in Google, its numbers, the pages Google sent it to — with their title, headings and opening text and what else they are found for — and the site’s other pages. Does a page the site already has answer this search, does the search call for a page of its own, or is it no topic for a page at all? Judge by what the pages are about, not by words they share with the search. A weak position (a high number) or few clicks on a page that is mainly about something else means that page does not really answer this search.',
  choices: QUERY_COVERAGE_CHOICES,
  criteria: {
    answered:
      'A page the site already has is about exactly what this search asks for — its title, main heading or sections cover it — so improving that page, not a new one, is the way to serve the search.',
    needs_own_page:
      'The search asks for a distinct topic, product, service, place, question or need that fits what the site is about, and no page the site has is about it: it only lands on a general page (the home page, an overview) or on a page about something else, and no other page’s title or headings cover it.',
    not_a_topic:
      'No page should be made for it: the search is just the company’s or a person’s name, a navigational search for the site itself, too vague or too broad to answer with one page, a typo of one of those, or unrelated to what the site is about.',
  },
  status: 'enforced',
  lowConfidence: 0,
  state: (i) =>
    [
      `Site: ${i.siteUrl}`,
      '',
      `# The search`,
      `"${i.query}"`,
      `${i.impressions} impressions, ${i.clicks} clicks, click rate ${i.ctr === null ? '(none)' : `${(i.ctr * 100).toFixed(1)} %`}, average position ${num(i.position)} (1 = top)`,
      '',
      '# Pages Google showed for it',
      i.landing.map(landingText).join('\n') || '(none)',
      '',
      `# The site's pages${i.sitePages.length >= SITE_PAGES_SHOWN ? ` (the first ${SITE_PAGES_SHOWN})` : ''}: URL — title / main heading`,
      i.sitePages.map(siteLine).join('\n') || '(none)',
    ].join('\n'),
  logInput: (i) => ({ siteUrl: i.siteUrl, query: i.query, impressions: i.impressions, landing: i.landing.map((l) => l.url) }),
}

export type SamePageInput = {
  siteUrl: string
  query: string
  /** The group so far: its lead query first (most impressions), then the others. */
  group: string[]
  /** Pages of the site Google showed for both the new search and the group (canonical URLs). */
  sharedPages: string[]
}

export type SamePageChoice = 'one_page' | 'separate_pages'
export const SAME_PAGE_CHOICES = ['one_page', 'separate_pages'] as const satisfies readonly SamePageChoice[]

export const SAME_PAGE_DEF: DecisionKindSpec<SamePageInput, SamePageChoice> = {
  id: 'search_console.same_page',
  module: 'search_console',
  title: 'Would one new page answer both searches?',
  instructions:
    'A company plans new subpages for its website from what people search on Google. Each search below calls for a page the site does not have yet. Would one page answer the new search together with the group of searches below, or does the new search need a page of its own? Google showing the same pages of the site for both is a hint that they are one topic, not proof.',
  choices: SAME_PAGE_CHOICES,
  criteria: {
    one_page:
      'The new search asks for the same thing as the group: the same topic, product, service, place or question, only worded differently, in another language, singular/plural, or a narrower part a page about the group would naturally cover.',
    separate_pages:
      'The new search asks for something else than the group — a different topic, product, service, place, audience or question — so a page about the group would not answer it, or would have to be about two things.',
  },
  status: 'enforced',
  lowConfidence: 0,
  state: (i) =>
    [
      `Site: ${i.siteUrl}`,
      '',
      '# The new search',
      `"${i.query}"`,
      '',
      '# The group (the first is its main search)',
      i.group.map((q) => `- "${q}"`).join('\n'),
      '',
      '# Pages of the site Google showed for both',
      i.sharedPages.map((u) => `- ${u}`).join('\n') || '(none)',
    ].join('\n'),
  logInput: (i) => ({ siteUrl: i.siteUrl, query: i.query, group: i.group, sharedPages: i.sharedPages }),
}
