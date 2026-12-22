import { z } from 'zod'
import { extractChatContent, parseLlmJsonPayload, type JsonChatInput } from 'eigen-sdk/official'
import type { Lever, KeywordMove } from './levers'

/**
 * The writing step of the keyword plan (AGENTS.md "decision shape picks the engine"): the move,
 * the levers, the target and the pages that link to it are already decided (Clef + levers.ts).
 * The LLM only writes the text each lever needs — a title, the sections, the anchor texts, the
 * new page's slug and title. Its answer is parsed and validated here: exactly the parts the levers
 * ask for, links only from the pages offered. Anything else fails loud (no repair, no fallback).
 */

export const KEYWORD_PLAN_TASK = 'seo.keyword_plan'
/** How much of the target page's text the writer reads. */
export const WRITE_TEXT_CHARS = 6_000

export type WritePage = { url: string; title: string | null; headings: string[]; text: string | null }

export type WriteInput = {
  keyword: string
  move: KeywordMove
  levers: Lever[]
  /** The page to improve; null for new_page. */
  target: WritePage | null
  /** Other searches Google shows the target (or, for a new page, the related pages) for. */
  neighbourQueries: string[]
  /** Pages that get a link to the target / the new page. */
  linkFrom: WritePage[]
  /** The link texts other pages already use for the target (vary from them). */
  existingAnchors: string[]
  /** new_page: the page it sits under (its address is the new page's path parent); null: none. */
  parent: WritePage | null
  /** The searcher's intent (decision-kinds.ts QUERY_INTENT_DEF). */
  intent: string
}

const section = z.object({
  heading: z.string().trim().min(1).max(160),
  /** What the section says, in a sentence or two (a brief, not the finished text). */
  covers: z.string().trim().min(1).max(600),
})

const link = z.object({
  fromUrl: z.string().min(1),
  /** The words that carry the link. */
  anchor: z.string().trim().min(1).max(120),
  /** The sentence on the linking page that holds it. */
  sentence: z.string().trim().min(1).max(400),
})

export const writtenSchema = z
  .object({
    /** 30–70 characters: Google rewrites shorter and longer titles almost always (Zyppy 2021); the prompt aims at 50–60. */
    title: z.string().trim().min(30).max(70).optional(),
    /** The search snippet's description: a CTR lever only, never a ranking one (Google). */
    description: z.string().trim().min(50).max(160).optional(),
    sections: z.array(section).min(1).max(8).optional(),
    links: z.array(link).max(12).optional(),
    newPage: z
      .object({
        slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'a lowercase slug with hyphens'),
        title: z.string().trim().min(30).max(70),
      })
      .optional(),
  })
  .strict()

export type Written = z.infer<typeof writtenSchema>

const WANTS: Record<Lever, (keyof Written)[]> = {
  title: ['title', 'description'],
  content: ['sections'],
  internal_links: ['links'],
  consolidate: [],
  new_page: ['newPage', 'sections'],
}

/** The answer's parts the levers ask for (consolidate writes nothing of its own: the competing pages link to the target). */
export function wantedParts(levers: readonly Lever[]): Set<keyof Written> {
  return new Set(levers.flatMap((l) => WANTS[l]))
}

const page = (p: WritePage, chars: number) =>
  [`Address: ${p.url}`, `Title: ${p.title ?? '(not known)'}`, `Headings: ${p.headings.length ? p.headings.join(' | ') : '(not known)'}`, p.text === null ? 'Text: (not known)' : `Text:\n${p.text.slice(0, chars)}`].join('\n')

const PART_HELP: Record<keyof Written, string> = {
  title: '"title": a new page title, 50–60 characters, that says plainly what the page offers for this search so the searcher picks it: descriptive, matching the page’s main heading, no repeated words, no brackets or boilerplate, the company name only at the end if at all.',
  description: '"description": the search-result description, 120–155 characters: what the person gets on the page, concrete, in the page’s own voice. It does not affect ranking, only whether people click.',
  sections: '"sections": the sections ({"heading","covers"}) the page lacks to fully answer the search and its neighbouring searches — for an existing page only what is missing, never what it already says; 1 for a page that only partly answers, at most 6. "covers" briefs what the section says in a sentence or two: original, specific to this company, no filler. Never suggest changing dates or padding to a length.',
  links: '"links": for EACH linking page listed, one {"fromUrl","anchor","sentence"}: fromUrl exactly as listed; anchor = 2–6 descriptive words that tell what the linked page is about — vary the wording across links (the keyword itself at most once, never "click here"); sentence = the sentence on that page that holds the link and fits what that page is about.',
  newPage: '"newPage": {"slug","title"}: slug lowercase with hyphens, short; title 50–60 characters. The page must serve its own need under the parent page, not be a copy of another page for a word variant.',
}

export function writeMessages(input: WriteInput): JsonChatInput['messages'] {
  const parts = [...wantedParts(input.levers)]
  const target = input.target ? `The page to improve:\n${page(input.target, WRITE_TEXT_CHARS)}` : 'There is no page for this yet: a new page is to be written.'
  const linking = input.linkFrom.length
    ? `Linking pages (each gets a link to ${input.target ? 'the page to improve' : 'the new page'}):\n${input.linkFrom.map((p) => page(p, 600)).join('\n\n')}`
    : 'Linking pages: none.'
  return [
    {
      role: 'system',
      content: [
        'You write concrete website changes so a page is found on Google for one search keyword. What to change is already decided; you only write the wording.',
        `The searcher's intent: ${input.intent}.`,
        input.move === 'add_section' ? 'The page only partly answers the search today: add the one section it is missing, do not rewrite the page.' : '',
        'Write in the language of the website text you are shown (for a new page with no text shown: the language of the keyword). Plain, specific, no keyword stuffing, nothing the company has not said about itself.',
        `Answer with one JSON object with exactly these keys and no others: ${parts.join(', ')}.`,
        ...parts.map((p) => PART_HELP[p]),
      ]
        .filter((line) => line !== '')
        .join('\n'),
    },
    {
      role: 'user',
      content: [
        `Keyword: ${input.keyword}`,
        input.neighbourQueries.length ? `Neighbouring searches Google already shows us for: ${input.neighbourQueries.join('; ')}` : 'Neighbouring searches: none known.',
        target,
        input.parent ? `The new page sits under this page:\n${page(input.parent, 600)}` : input.target ? '' : 'The new page has no related page on the site yet.',
        linking,
        input.existingAnchors.length ? `Link texts other pages already use for the page to improve: ${input.existingAnchors.join('; ')}` : '',
      ]
        .filter((part) => part !== '')
        .join('\n\n'),
    },
  ]
}

/** Parses and validates the writer's answer against what was asked; throws naming what is wrong. */
export function parseWritten(response: unknown, input: WriteInput): Written {
  const parsed = writtenSchema.safeParse(parseLlmJsonPayload(extractChatContent(response)))
  if (!parsed.success) throw new Error(`The keyword plan's writer answered in the wrong shape: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`)
  const w = parsed.data
  const wanted = wantedParts(input.levers)
  const given = new Set(Object.keys(w) as (keyof Written)[])
  const missing = [...wanted].filter((k) => !given.has(k))
  const extra = [...given].filter((k) => !wanted.has(k))
  if (missing.length || extra.length) throw new Error(`The keyword plan's writer ${missing.length ? `left out ${missing.join(', ')}` : ''}${missing.length && extra.length ? ' and ' : ''}${extra.length ? `wrote ${extra.join(', ')} which was not asked for` : ''}.`)
  if (w.links) {
    const offered = new Set(input.linkFrom.map((p) => p.url))
    const foreign = w.links.filter((l) => !offered.has(l.fromUrl)).map((l) => l.fromUrl)
    if (foreign.length) throw new Error(`The keyword plan's writer linked from pages it was not given: ${foreign.join(', ')}.`)
    const missed = [...offered].filter((u) => !w.links!.some((l) => l.fromUrl === u))
    if (missed.length) throw new Error(`The keyword plan's writer wrote no link for: ${missed.join(', ')}.`)
  }
  return w
}
