import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { bindTestHost } from 'eigen-sdk/official/test-kernel'
import { ALTERNATIVES, ALTERNATIVES_JS, chatDouble, GOOD_EDITS, GW, gwPlan, HUB, sitePages, siteFiles } from '../plans/site-fixture'
import { WebsiteDouble } from '../plans/website-double'
import { applyEdits, EditCheckError, shownOf, siteEdit, textsOf, WHOLE_FILE_CHARS } from './site-edit'

const ADA: ToolContext = { principal: { id: 'u-ada', kind: 'human', roles: ['admin'] }, requestId: 'r' }

function setup(answers: unknown[], website = new WebsiteDouble({ files: siteFiles() })) {
  const model = chatDouble(answers)
  const deps = { call: (tool: string, input: Record<string, unknown>) => website.call(tool, input, ADA), chat: (messages: Parameters<typeof model.chat>[1]) => model.chat(ADA, messages) }
  return { website, model, deps }
}

beforeEach(() => bindTestHost())

describe('site edit', () => {
  it('finds the app by the property’s host, the file by the page’s exact texts, and applies the model’s edits in both languages', async () => {
    const { website, model, deps } = setup([GOOD_EDITS])
    const out = await siteEdit(deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })
    expect(out.gap).toBeNull()
    const change = out.change!
    expect(change).toMatchObject({ app: 'site', repo: 'k/site', branch: 'main', rev: website.rev, summary: GOOD_EDITS.summary, notDone: GOOD_EDITS.notDone })
    expect(change.files).toHaveLength(1)
    expect(change.files[0]!.path).toBe(ALTERNATIVES_JS)
    expect(change.files[0]!.before).toBe(ALTERNATIVES)
    expect(change.files[0]!.after).toContain("{ heading: 'Für Unternehmen', body: 'So zieht Ihr Team von Google Workspace um.' }")
    expect(change.files[0]!.after).toContain("{ heading: 'For companies', body: 'How your team moves off Google Workspace.' }")

    // Exact texts of the page (its title, the title's own part, H1, description) and of the linking page.
    expect(website.of('website.app_source_find')[0]!.input).toEqual({
      app: 'site',
      texts: [
        'Google Workspace Alternative – eigenEnterprise',
        'Google Workspace Alternative',
        'Die Alternative zu Google Workspace',
        'eigenEnterprise ersetzt Google Workspace: Mail, Kalender und Dokumente auf Ihrem eigenen Server.',
        'Alternativen',
      ],
    })
    expect(website.of('website.app_source_read').map((c) => c.input.path)).toEqual([ALTERNATIVES_JS])
    expect(website.calls.every((c) => c.by === 'u-ada')).toBe(true)
    // The model reads the plan and the file, as the person.
    const [system, user] = model.asked[0]!.messages
    expect(system!.content).toMatch(/every language/)
    expect(user!.content).toContain('Für Unternehmen — Wie Teams von Google Workspace umziehen.')
    expect(user!.content).toContain(`on ${HUB} ("Alternativen"): anchor "Alternative zu Google Workspace"`)
    expect(user!.content).toContain(`=== FILE ${ALTERNATIVES_JS}`)
    expect(model.asked[0]!.by).toBe('u-ada')
  })

  it('a find that occurs twice is sent back once with the reason; the corrected answer is applied', async () => {
    const twice = { ...GOOD_EDITS, edits: [{ path: ALTERNATIVES_JS, find: "heading: 'Mail'", replace: "heading: 'E-Mail'" }] }
    const { model, deps } = setup([twice, GOOD_EDITS])
    const out = await siteEdit(deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })
    expect(out.change!.files[0]!.after).toContain('For companies')
    expect(model.asked).toHaveLength(2)
    const retry = model.asked[1]!.messages
    expect(retry[2]).toEqual({ role: 'assistant', content: JSON.stringify(twice) })
    expect(retry[3]!.content).toMatch(/occurs 2 times in src\/lib\/content\/alternatives.js; it must occur exactly once/)
  })

  it('a file that was not read fails the plan after the one re-ask (never a silently dropped edit)', async () => {
    const foreign = { ...GOOD_EDITS, edits: [...GOOD_EDITS.edits, { path: 'src/routes/+page.svelte', find: 'x', replace: 'y' }] }
    const { model, deps } = setup([foreign, foreign])
    await expect(siteEdit(deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).rejects.toThrow(
      /could not be made: edit 3 names src\/routes\/\+page.svelte, which is not one of the files shown/,
    )
    expect(model.asked).toHaveLength(2)
  })

  it('an answer that is no JSON, a missing find text and a wrong shape are re-asked too', async () => {
    const { model, deps } = setup(['not json', GOOD_EDITS])
    expect((await siteEdit(deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).change).not.toBeNull()
    expect(model.asked[1]!.messages[3]!.content).toMatch(/not one JSON object/)
    const missing = { ...GOOD_EDITS, edits: [{ path: ALTERNATIVES_JS, find: 'nowhere in the file', replace: 'x' }] }
    const s2 = setup([missing, { summary: 's', edits: [] }])
    await expect(siteEdit(s2.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).rejects.toThrow(/wrong shape: edits/)
    expect(s2.model.asked[1]!.messages[3]!.content).toMatch(/does not occur in src\/lib\/content\/alternatives.js/)
  })

  it('no app serving the host, several apps, no file holding the page’s texts, nothing worth doing: no change, with the reason', async () => {
    const none = setup([], new WebsiteDouble({ files: siteFiles(), apps: [{ name: 'shop', domains: ['shop.k.de'], repo: 'k/shop', branch: 'main' }] }))
    expect(await siteEdit(none.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).toEqual({
      change: null,
      gap: { reason: 'no_app', hosts: ['k.de', 'www.k.de'], apps: [] },
    })
    const prefix = setup([], new WebsiteDouble({ files: siteFiles(), apps: [{ name: 'site', domains: ['www.k.de'], repo: 'k/site', branch: 'main' }] }))
    expect((await siteEdit(prefix.deps, { siteUrl: 'https://k.de/', plan: gwPlan(), pages: sitePages() })).gap).toMatchObject({ reason: 'no_app', hosts: ['k.de'] })
    const two = setup(
      [],
      new WebsiteDouble({
        files: siteFiles(),
        apps: [
          { name: 'a', domains: ['k.de'], repo: 'k/a', branch: 'main' },
          { name: 'b', domains: ['www.k.de'], repo: 'k/b', branch: 'main' },
        ],
      }),
    )
    expect((await siteEdit(two.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).gap).toMatchObject({ reason: 'several_apps', apps: ['a', 'b'] })
    const elsewhere = setup([], new WebsiteDouble({ files: { 'README.md': 'Alternativen\n' } }))
    expect((await siteEdit(elsewhere.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan(), pages: sitePages() })).gap).toMatchObject({ reason: 'no_source' })
    expect(elsewhere.website.of('website.app_source_read')).toEqual([])

    const idle = setup([])
    expect((await siteEdit(idle.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan({ move: 'not_worth_it', reason: 'other_website', levers: [] }), pages: sitePages() })).gap).toMatchObject({ reason: 'not_worth_it' })
    expect((await siteEdit(idle.deps, { siteUrl: 'sc-domain:k.de', plan: gwPlan({ move: 'new_page', levers: ['new_page'], target: null, parent: null }), pages: sitePages() })).gap).toMatchObject({ reason: 'no_page' })
    expect(idle.website.calls).toEqual([])
  })

  it('a new page is placed by its parent’s texts', async () => {
    const { website, deps } = setup([GOOD_EDITS])
    const plan = gwPlan({ move: 'new_page', levers: ['new_page'], target: null, parent: gwPlan().target, written: { newPage: { slug: 'fuer-unternehmen', title: 'Google Workspace Alternative für Unternehmen im Vergleich' }, sections: [{ heading: 'h', covers: 'c' }] } })
    await siteEdit(deps, { siteUrl: 'sc-domain:k.de', plan, pages: sitePages() })
    expect(website.of('website.app_source_find')[0]!.input.texts).toContain('Die Alternative zu Google Workspace')
  })

  it('a large file is shown as the regions around the page’s texts, never all of it', () => {
    const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `  // ${tag} line ${i} ${'x'.repeat(60)}`).join('\n')
    const content = `${filler(600, 'head')}\n${ALTERNATIVES}${filler(600, 'tail')}\n`
    expect(content.length).toBeGreaterThan(WHOLE_FILE_CHARS)
    const shown = shownOf({ path: ALTERNATIVES_JS, content, matches: ['Die Alternative zu Google Workspace'] })
    expect(shown).toMatch(/only the parts around the page's texts are shown/)
    expect(shown).toContain("title: 'Google Workspace alternative'") // the English half of the entry follows its German texts
    expect(shown).not.toContain('head line 0 ')
    expect(shown).not.toContain('tail line 599 ')
    expect(shown.length).toBeLessThan(content.length)
    expect(shownOf({ path: 'small.js', content: 'a\nb\n', matches: [] })).toMatch(/shown whole/)
  })

  it('applyEdits: overlapping edits and an edit that changes nothing are refused; edits apply from the end', () => {
    const file = { path: 'a.js', content: 'one two three', matches: [] }
    expect(() => applyEdits([file], [{ path: 'a.js', find: 'one two', replace: '1 2' }, { path: 'a.js', find: 'two three', replace: '2 3' }])).toThrow(/overlap/)
    expect(() => applyEdits([file], [{ path: 'a.js', find: 'one', replace: 'one' }])).toThrow(EditCheckError)
    expect(applyEdits([file], [{ path: 'a.js', find: 'three', replace: '3' }, { path: 'a.js', find: 'one', replace: '1' }])).toEqual([{ path: 'a.js', before: 'one two three', after: '1 two 3' }])
  })

  it('textsOf: the page’s exact texts, deduplicated, within the search’s 3–300 characters', () => {
    expect(textsOf(sitePages().find((p) => p.url === GW)!)).toHaveLength(4)
    expect(textsOf(null)).toEqual([])
    const p = { ...sitePages()[0]!, title: 'ab', h1: 'Alternativen', metaDescription: 'x'.repeat(301) }
    expect(textsOf(p)).toEqual(['Alternativen'])
  })
})
