import type { DecisionKindSpec } from 'eigen-sdk/official'

/**
 * The SEO module's decision kind (AGENTS.md "decision shape picks the engine"): for a keyword
 * someone wants to rank for, does one of our pages answer what the searcher is looking for? A
 * closed set, so Clef — never a substring or keyword match. The keyword plan (plan.ts) asks it per
 * candidate page; levers.ts turns the answers into the move by a fixed table.
 *
 * Enforced from the start: there is no current judge, and nothing is acted on — the answer only
 * shapes a proposal a person reads before anything on the website changes.
 *
 * A plain spec (contracts/sdk/official/decisions.ts): the core's catalog (modules/decision-kinds.ts)
 * makes it a kind; the tool asks it through ctx.decisions.
 */

export type PageFit = 'answers' | 'partly' | 'off_topic'
export const PAGE_FIT_CHOICES = ['answers', 'partly', 'off_topic'] as const satisfies readonly PageFit[]

export type PageFitInput = {
  keyword: string
  url: string
  /** The page's title, headings (H1 then H2s) and text from the site reading; null / [] when only Google's numbers know it. */
  title: string | null
  headings: string[]
  text: string | null
  /** Other searches Google showed this page for (most impressions first). */
  queries: string[]
}

/** How much of a page's text Clef reads (the opening carries what the page is about). */
export const PAGE_FIT_TEXT_CHARS = 2_000

export const PAGE_FIT_DEF: DecisionKindSpec<PageFitInput, PageFit> = {
  id: 'search_console.page_fit',
  module: 'search_console',
  title: 'Does this page answer the search?',
  instructions:
    'A company wants its website to be found on Google for the search below. Judge whether this page of its website is the page a person typing that search wants to land on: does the page answer what they are looking for?',
  choices: PAGE_FIT_CHOICES,
  criteria: {
    answers: 'The page is about exactly what the search asks for: a person who typed it would find their answer, product or service on this page.',
    partly: 'The page is about a related or broader topic: it touches what the search asks for, but the person would have to look further for their actual answer.',
    off_topic: 'The page is about something else; the search has little or nothing to do with it.',
  },
  status: 'enforced',
  lowConfidence: 0,
  state: (i) =>
    [
      `Search: ${i.keyword}`,
      `Page address: ${i.url}`,
      i.title === null ? 'Page title: (not known)' : `Page title: ${i.title}`,
      i.headings.length ? `Page headings: ${i.headings.join(' | ')}` : 'Page headings: (not known)',
      i.queries.length ? `Other searches Google shows this page for: ${i.queries.join('; ')}` : 'Other searches Google shows this page for: none known',
      i.text === null ? 'Page text: (not known)' : `Page text (opening):\n${i.text.slice(0, PAGE_FIT_TEXT_CHARS)}`,
    ].join('\n'),
  // A public website page and a search term: nothing private; the text stays out of the log.
  logInput: (i) => ({ keyword: i.keyword, url: i.url, title: i.title }),
}

// ---- the search's intent ---------------------------------------------------------------------------

/**
 * What does a person typing this search want (Google's Search Quality Rater Guidelines: Know, Do,
 * Website, Visit-in-Person), with searches for the company itself split out: their click-through
 * rate has its own, much higher baseline (Advanced Web Ranking 2025; Amsive 2025), so they are left
 * out of the CTR benchmark and never judged against it. A search for another website is not ours to
 * win. Asked for the keyword and for the site's busiest queries (the site's own CTR curve).
 */
export type QueryIntent = 'brand' | 'know' | 'do' | 'visit' | 'other_website'
export const QUERY_INTENT_CHOICES = ['brand', 'know', 'do', 'visit', 'other_website'] as const satisfies readonly QueryIntent[]

export type QueryIntentInput = {
  query: string
  /** The site the search led to (e.g. sc-domain:example.com). */
  siteUrl: string
  /** The site's pages Google showed for it (at most a few). */
  pages: string[]
}

export const QUERY_INTENT_DEF: DecisionKindSpec<QueryIntentInput, QueryIntent> = {
  id: 'search_console.query_intent',
  module: 'search_console',
  title: 'What does this search want?',
  instructions:
    'A person typed the search below into Google, and Google showed them this company’s website. What does the person want?',
  choices: QUERY_INTENT_CHOICES,
  criteria: {
    brand: 'They are looking for this company itself or one of its own named products or people: the company’s name, a misspelling of it, or its name with a word like login, pricing or contact.',
    know: 'They want information: an answer, an explanation, a how-to, a comparison or ideas — without naming this company.',
    do: 'They want to do something: buy, sign up, book, hire, download, get a quote or try a kind of product or service — without naming this company.',
    visit: 'They want to go to a physical place near them, such as a shop, office or venue of a kind.',
    other_website: 'They are looking for a different, specific website, company or product that is not this company.',
  },
  status: 'enforced',
  lowConfidence: 0,
  state: (i) => [`Search: ${i.query}`, `Company website: ${i.siteUrl}`, `Pages of it Google showed: ${i.pages.join('; ') || 'none known'}`].join('\n'),
  logInput: (i) => ({ query: i.query, siteUrl: i.siteUrl }),
}

// ---- two competing pages ---------------------------------------------------------------------------

/**
 * Two of our pages both answer the keyword and both take real impressions for it. Google: merge
 * with a 301 only when one page is redundant (move its unique content first); pages that serve
 * different needs stay, each sharpened to its own need (consolidate-duplicate-urls; Mueller 2025:
 * several pages in one result "doesn't seem problematic").
 */
export type PagesRedundancy = 'redundant' | 'distinct'
export const PAGES_REDUNDANCY_CHOICES = ['redundant', 'distinct'] as const satisfies readonly PagesRedundancy[]

export type PagesRedundancyInput = {
  keyword: string
  a: { url: string; title: string | null; text: string | null }
  b: { url: string; title: string | null; text: string | null }
}

const pageState = (label: string, p: PagesRedundancyInput['a']) =>
  [`${label} address: ${p.url}`, `${label} title: ${p.title ?? '(not known)'}`, p.text === null ? `${label} text: (not known)` : `${label} text (opening):\n${p.text.slice(0, PAGE_FIT_TEXT_CHARS / 2)}`].join('\n')

export const PAGES_REDUNDANCY_DEF: DecisionKindSpec<PagesRedundancyInput, PagesRedundancy> = {
  id: 'search_console.pages_redundancy',
  module: 'search_console',
  title: 'Are these two pages the same page?',
  instructions:
    'Two pages of one website both answer the search below, and Google shows both for it. Would a visitor lose anything if one of them were folded into the other?',
  choices: PAGES_REDUNDANCY_CHOICES,
  criteria: {
    redundant: 'They serve the same need for the same visitor; one is an older, thinner or duplicate version of the other, and a single page would serve that visitor better.',
    distinct: 'Each serves its own need or audience (for example a guide and a product page, or two different products), so both should stay, each clearly about its own thing.',
  },
  status: 'enforced',
  lowConfidence: 0,
  state: (i) => [`Search: ${i.keyword}`, pageState('Page A', i.a), pageState('Page B', i.b)].join('\n\n'),
  logInput: (i) => ({ keyword: i.keyword, a: i.a.url, b: i.b.url }),
}
