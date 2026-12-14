import { z } from 'zod'
import { extractChatContent, parseLlmJsonPayload, type ChatMessage } from 'eigen-sdk/official'
import type { SitePage } from '../site/types'
import type { ChangeGap, SiteChange } from '../plans/types'
import { answerOf, siteAppFor, sourceFindOut, sourceReadOut, WEBSITE_TOOLS, type CallTool } from '../plans/website'
import type { KeywordPlan } from './plan'
import { urlKey } from './site-read'

/**
 * The finished change to the site's source for a keyword plan (the owner, 2026-12-14: one click to
 * apply). Each step on the engine its shape calls for (AGENTS.md):
 *  1. structure: which Website app serves the property (plans/website.ts), the exact title, H1 and
 *     description of the page to change (the site inventory), the files of the app's repo that hold
 *     them (website.app_source_find, exact search), the ≤ 3 best ones read (website.app_source_read);
 *  2. the LLM (gateway task seo.site_edit) writes exact edits {path, find, replace} that carry out
 *     the plan's levers and written parts in the files' own structure, in every language an entry has;
 *  3. structure: each edit names a file that was read, its `find` occurs exactly once there, edits do
 *     not overlap and change something; then they are applied → {path, before, after}. A failed check
 *     is sent back to the model once with the reason; failing again fails the plan (never a guess,
 *     never an edit silently dropped).
 * No app, no source: the plan has no change, with the reason (the plan stays useful as text).
 */

export const SITE_EDIT_TASK = 'seo.site_edit'
/** Files read and shown to the model at most. */
export const MAX_SOURCE_FILES = 3
/** Texts searched for at once (website.app_source_find takes 1–10, each 3–300 characters). */
const MAX_TEXTS = 10
const MIN_TEXT = 3
const MAX_TEXT = 300
/** A file up to this size is shown whole; a larger one as the regions around the page's texts. */
export const WHOLE_FILE_CHARS = 24_000
/** A region: this much before a text's place and this much after (an entry with both languages follows its first text). */
export const REGION_BEFORE = 3_000
export const REGION_AFTER = 16_000
/** At most this much of one file is shown. */
export const MAX_SHOWN_PER_FILE = 48_000

export type SiteEditDeps = {
  /** A Website tool, as the person the plan is for. */
  call: CallTool
  /** The model (task seo.site_edit, JSON answer), as that person. */
  chat: (messages: ChatMessage[]) => Promise<unknown>
}

export type SiteEditInput = {
  siteUrl: string
  plan: KeywordPlan
  /** The site inventory's last reading. */
  pages: readonly SitePage[]
}

export type SiteEditOutcome = { change: SiteChange; gap: null } | { change: null; gap: ChangeGap }

const gap = (reason: ChangeGap['reason'], more: Partial<ChangeGap> = {}): SiteEditOutcome => ({ change: null, gap: { reason, hosts: [], apps: [], ...more } })

/** The inventory row of the page a plan URL stands for (plan URLs are urlKey'd canonicals). */
function inventoryPage(pages: readonly SitePage[], url: string): SitePage | null {
  const key = urlKey(url)
  return pages.find((p) => urlKey(p.canonical ?? p.finalUrl ?? p.url) === key) ?? pages.find((p) => urlKey(p.url) === key || (p.finalUrl !== null && urlKey(p.finalUrl) === key)) ?? null
}

/** A title's parts when a template joined them with a spaced separator (`Page – Brand`): the longest part is the page's own. */
const TITLE_SEPARATORS = [' | ', ' – ', ' — ', ' - ', ' · ']
function ownTitlePart(title: string): string | null {
  for (const sep of TITLE_SEPARATORS) {
    if (!title.includes(sep)) continue
    const longest = title.split(sep).map((s) => s.trim()).sort((a, b) => b.length - a.length)[0]
    if (longest && longest !== title) return longest
  }
  return null
}

/** The page's exact texts to find its source by: title (and its own part), H1, meta description. */
export function textsOf(p: SitePage | null): string[] {
  if (!p) return []
  const raw = [p.title, p.title ? ownTitlePart(p.title) : null, p.h1, p.metaDescription]
  return [...new Set(raw.map((t) => t?.trim() ?? '').filter((t) => t.length >= MIN_TEXT && t.length <= MAX_TEXT))]
}

export type ReadFile = { path: string; content: string; matches: string[] }

/** What the model sees of a file: all of it when small, else the regions around the matched texts. */
export function shownOf(file: ReadFile): string {
  const c = file.content
  const lines = c.split('\n').length
  if (c.length <= WHOLE_FILE_CHARS) return `=== FILE ${file.path} (${lines} lines, shown whole) ===\n${c}`
  const regions: Array<[number, number]> = []
  for (const text of file.matches) {
    for (let at = c.indexOf(text), n = 0; at >= 0 && n < 3; at = c.indexOf(text, at + text.length), n++) {
      const from = c.lastIndexOf('\n', Math.max(0, at - REGION_BEFORE)) + 1
      const toNl = c.indexOf('\n', Math.min(c.length, at + REGION_AFTER))
      regions.push([from, toNl < 0 ? c.length : toNl])
    }
  }
  regions.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const r of regions) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  const parts: string[] = []
  let shown = 0
  for (const [from, to] of merged) {
    if (shown >= MAX_SHOWN_PER_FILE) break
    const end = Math.min(to, from + (MAX_SHOWN_PER_FILE - shown))
    const lineFrom = c.slice(0, from).split('\n').length
    const lineTo = c.slice(0, end).split('\n').length
    parts.push(`--- lines ${lineFrom}–${lineTo} ---\n${c.slice(from, end)}`)
    shown += end - from
  }
  return `=== FILE ${file.path} (${lines} lines; only the parts around the page's texts are shown, the rest of the file is unchanged and not shown) ===\n${parts.join('\n')}`
}

const editSchema = z.object({
  path: z.string().min(1),
  find: z.string().min(1),
  replace: z.string(),
})
export const siteEditAnswer = z
  .object({
    summary: z.string().trim().min(1).max(300),
    edits: z.array(editSchema).min(1).max(30),
    notDone: z.array(z.string().trim().min(1).max(400)).max(10),
  })
  .strict()
export type SiteEditAnswer = z.infer<typeof siteEditAnswer>

/** Why the model's answer cannot be applied (sent back to it once). */
export class EditCheckError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EditCheckError'
  }
}

function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = []
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) out.push(at)
  return out
}

/** Checks and applies the edits to the files read; throws EditCheckError naming every problem. */
export function applyEdits(files: readonly ReadFile[], edits: SiteEditAnswer['edits']): Array<{ path: string; before: string; after: string }> {
  const byPath = new Map(files.map((f) => [f.path, f.content]))
  const problems: string[] = []
  const placed = new Map<string, Array<{ at: number; end: number; replace: string; n: number }>>()
  edits.forEach((e, i) => {
    const n = i + 1
    const content = byPath.get(e.path)
    if (content === undefined) return problems.push(`edit ${n} names ${e.path}, which is not one of the files shown (${[...byPath.keys()].join(', ')})`)
    if (e.replace === e.find) return problems.push(`edit ${n} in ${e.path} replaces its text with the same text`)
    const at = occurrences(content, e.find)
    if (at.length === 0) return problems.push(`edit ${n}: its find text does not occur in ${e.path} (copy it exactly from the file)`)
    if (at.length > 1) return problems.push(`edit ${n}: its find text occurs ${at.length} times in ${e.path}; it must occur exactly once (take more of the surrounding text)`)
    const list = placed.get(e.path) ?? []
    list.push({ at: at[0]!, end: at[0]! + e.find.length, replace: e.replace, n })
    placed.set(e.path, list)
  })
  for (const [path, list] of placed) {
    list.sort((a, b) => a.at - b.at)
    for (let i = 1; i < list.length; i++)
      if (list[i]!.at < list[i - 1]!.end) problems.push(`edits ${list[i - 1]!.n} and ${list[i]!.n} overlap in ${path}; make them one edit`)
  }
  if (problems.length) throw new EditCheckError(problems.join('; '))
  const out: Array<{ path: string; before: string; after: string }> = []
  for (const f of files) {
    const list = placed.get(f.path)
    if (!list) continue
    let after = f.content
    for (const p of [...list].reverse()) after = after.slice(0, p.at) + p.replace + after.slice(p.end)
    if (after === f.content) throw new EditCheckError(`the edits leave ${f.path} as it was`)
    out.push({ path: f.path, before: f.content, after })
  }
  return out
}

const lineOf = (label: string, value: string | null | undefined) => (value ? `${label}: ${value}` : '')

/** The plan as the model reads it: what to carry out, nothing to decide. */
function planBrief(plan: KeywordPlan, page: SitePage | null, pages: readonly SitePage[]): string {
  const w = plan.written
  const parts = [
    `Search keyword: ${plan.keyword}`,
    `Move: ${plan.move} (levers: ${plan.levers.join(', ')})`,
    plan.move === 'new_page'
      ? `The new page sits under this page (add it next to this page's entry, built like it):\n${[lineOf('Address', plan.parent?.url), lineOf('Title', page?.title), lineOf('Main heading', page?.h1), lineOf('Description', page?.metaDescription)].filter(Boolean).join('\n')}`
      : `The page to change:\n${[lineOf('Address', plan.target?.url), lineOf('Title', page?.title), lineOf('Main heading', page?.h1), lineOf('Description', page?.metaDescription)].filter(Boolean).join('\n')}`,
    w?.title ? `New page title (as written, in the page's language; translate it for the other languages of the entry): ${w.title}` : '',
    w?.description ? `New search description (same): ${w.description}` : '',
    w?.newPage ? `New page: slug "${w.newPage.slug}", title "${w.newPage.title}"` : '',
    w?.sections?.length
      ? `Sections to add (write the finished text from each brief, in the existing content's voice and format):\n${w.sections.map((s, i) => `${i + 1}. ${s.heading} — ${s.covers}`).join('\n')}`
      : '',
    w?.links?.length
      ? `Links to add (in the linking page's own content, to ${plan.move === 'new_page' ? 'the new page' : 'the page to change'}):\n${w.links
          .map((l) => {
            const from = inventoryPage(pages, l.fromUrl)
            return `- on ${l.fromUrl}${from?.h1 ? ` ("${from.h1}")` : ''}: anchor "${l.anchor}" in the sentence "${l.sentence}"`
          })
          .join('\n')}`
      : '',
    plan.consolidation.length
      ? `Competing pages (redirects and merges are not file edits here: list them under notDone):\n${plan.consolidation.map((c) => `- ${c.url}: ${c.action}`).join('\n')}`
      : '',
  ]
  return parts.filter((p) => p !== '').join('\n\n')
}

const SYSTEM = [
  'You change a website’s source files so that one page carries out an SEO plan. The plan is decided; you only write the exact edits.',
  'Answer with one JSON object and nothing else: {"summary": string, "edits": [{"path": string, "find": string, "replace": string}], "notDone": string[]}.',
  '- "path" is one of the files shown. "find" is text copied exactly, character for character, from that file (quotes, escapes, indentation, line breaks), long enough to occur exactly once in the WHOLE file (you may see only parts of it). "replace" is the text that takes its place.',
  '- Keep the file valid (it is built as it is) and keep its structure, field names, quoting and escaping style. Change only what the plan asks: never reformat, rename, reorder or remove anything else.',
  '- When the page’s entry holds its texts in several languages (for example German and English), change every language, each written in its own language.',
  '- A new page is a new entry next to its parent’s entry, built exactly like the entries around it: every field they have, in every language they have.',
  '- Sections are finished text, not briefs: specific to this company, in the voice and format of the existing content, nothing the company has not said about itself.',
  '- "summary": one plain English sentence on what the change does. "notDone": every part of the plan you could not carry out in these files, one plain English sentence each (for example a link from a page whose content is not in these files); [] when everything is done.',
].join('\n')

function parseAnswer(response: unknown): SiteEditAnswer {
  const content = extractChatContent(response)
  let json: unknown
  try {
    json = parseLlmJsonPayload(content)
  } catch (err) {
    throw new EditCheckError(`the answer is not one JSON object (${err instanceof Error ? err.message : String(err)})`)
  }
  const parsed = siteEditAnswer.safeParse(json)
  if (!parsed.success) throw new EditCheckError(`the answer has the wrong shape: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`)
  return parsed.data
}

export async function siteEdit(d: SiteEditDeps, input: SiteEditInput): Promise<SiteEditOutcome> {
  const { plan, pages } = input
  if (plan.move === 'not_worth_it' || plan.levers.length === 0) return gap('not_worth_it')
  const anchorUrl = plan.move === 'new_page' ? (plan.parent?.url ?? null) : (plan.target?.url ?? null)
  if (!anchorUrl) return gap('no_page')

  const found = await siteAppFor(d.call, input.siteUrl)
  if (!found.app) return { change: null, gap: found.gap }
  const app = found.app

  const page = inventoryPage(pages, anchorUrl)
  const own = textsOf(page)
  const linkTexts = (plan.written?.links ?? []).map((l) => inventoryPage(pages, l.fromUrl)?.h1?.trim() ?? '').filter((t) => t.length >= MIN_TEXT && t.length <= MAX_TEXT && !own.includes(t))
  const texts = [...new Set([...own, ...linkTexts])].slice(0, MAX_TEXTS)
  if (own.length === 0) return gap('no_source')

  const where = answerOf(WEBSITE_TOOLS.sourceFind, sourceFindOut, await d.call(WEBSITE_TOOLS.sourceFind, { app: app.name, texts }))
  const ownSet = new Set(own)
  const scored = where.files.map((f, i) => ({ f, i, own: f.matches.filter((m) => ownSet.has(m)).length, other: f.matches.filter((m) => !ownSet.has(m)).length }))
  const withOwn = scored.filter((s) => s.own > 0).sort((a, b) => b.own - a.own || b.other - a.other || a.i - b.i)
  if (withOwn.length === 0) return gap('no_source')
  const others = scored.filter((s) => s.own === 0 && s.other > 0).sort((a, b) => b.other - a.other || a.i - b.i)
  const picked = [...withOwn, ...others].slice(0, MAX_SOURCE_FILES).map((s) => s.f)

  const files: ReadFile[] = []
  for (const f of picked) {
    const read = answerOf(WEBSITE_TOOLS.sourceRead, sourceReadOut, await d.call(WEBSITE_TOOLS.sourceRead, { app: app.name, path: f.path }))
    if (read.rev !== where.rev) throw new Error(`The branch ${where.branch} of ${where.repo} moved while the site's source was read (${where.rev.slice(0, 7)} → ${read.rev.slice(0, 7)}); start the plan again.`)
    files.push({ path: f.path, content: read.content, matches: f.matches })
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${planBrief(plan, page, pages)}\n\nThe files:\n\n${files.map(shownOf).join('\n\n')}` },
  ]
  let answer: SiteEditAnswer
  let applied: ReturnType<typeof applyEdits>
  const first = await d.chat(messages)
  try {
    answer = parseAnswer(first)
    applied = applyEdits(files, answer.edits)
  } catch (err) {
    if (!(err instanceof EditCheckError)) throw err
    // One structured re-ask with the reason; a second failure fails the plan.
    const again = await d.chat([
      ...messages,
      { role: 'assistant', content: extractChatContent(first) },
      { role: 'user', content: `These edits cannot be applied: ${err.message}. Answer again with the whole JSON object; copy every find exactly from the file so it occurs exactly once.` },
    ])
    try {
      answer = parseAnswer(again)
      applied = applyEdits(files, answer.edits)
    } catch (err2) {
      if (!(err2 instanceof EditCheckError)) throw err2
      throw new Error(`The change to the site's source could not be made: ${err2.message}`, { cause: err2 })
    }
  }
  return {
    change: { app: app.name, repo: where.repo, branch: where.branch, rev: where.rev, files: applied, summary: answer.summary, notDone: answer.notDone },
    gap: null,
  }
}
