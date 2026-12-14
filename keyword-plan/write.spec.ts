import { describe, expect, it } from 'vitest'
import { parseWritten, wantedParts, writeMessages, type WriteInput } from './write'

const answer = (content: unknown) => ({ choices: [{ message: { content: JSON.stringify(content) } }] })

const TITLE = 'Kindred OS – the operating system for your company'
const DESCRIPTION = 'Run mail, calendar, documents and your company brain in one place, on your own server, with an AI that knows your work.'
const LINK = { fromUrl: 'https://k.de/about', anchor: 'our company OS', sentence: 'We run on our own company OS.' }

const input: WriteInput = {
  keyword: 'kindred os',
  intent: 'do',
  move: 'improve_page',
  levers: ['title', 'internal_links'],
  target: { url: 'https://k.de/os', title: 'OS', headings: ['Kindred OS', 'Mail', 'Calendar'], text: 'Our company OS.' },
  parent: null,
  neighbourQueries: ['company os'],
  linkFrom: [{ url: 'https://k.de/about', title: 'About', headings: [], text: null }],
  existingAnchors: ['company OS'],
}

describe('keyword plan writer', () => {
  it('asks exactly for the parts the levers need', () => {
    expect([...wantedParts(['title', 'content', 'internal_links', 'consolidate'])]).toEqual(['title', 'description', 'sections', 'links'])
    expect([...wantedParts(['new_page'])]).toEqual(['newPage', 'sections'])
    const [system, user] = writeMessages(input)
    expect(system!.content).toContain('exactly these keys and no others: title, description, links.')
    expect(system!.content).toContain('intent: do')
    expect(user!.content).not.toContain('\n\n\n')
    expect(user!.content).toContain('Headings: Kindred OS | Mail | Calendar')
    expect(user!.content).toContain('already use for the page to improve: company OS')
  })

  it('tells the writer to add one section for a page that partly answers, and names a new page’s parent', () => {
    expect(writeMessages({ ...input, move: 'add_section', levers: ['content'] })[0]!.content).toMatch(/add the one section/)
    const fresh = writeMessages({ ...input, move: 'new_page', levers: ['new_page'], target: null, linkFrom: [], parent: { url: 'https://k.de/guides', title: 'Guides', headings: [], text: null } })
    expect(fresh[1]!.content).toContain('sits under this page:\nAddress: https://k.de/guides')
  })

  it('accepts an answer with exactly those parts', () => {
    expect(parseWritten(answer({ title: TITLE, description: DESCRIPTION, links: [LINK] }), input).title).toBe(TITLE)
  })

  it('fails loud on a missing or unasked part, a foreign or missing link source, a bad title length or slug', () => {
    expect(() => parseWritten(answer({ title: TITLE, description: DESCRIPTION }), input)).toThrow(/left out links/)
    expect(() => parseWritten(answer({ title: TITLE, description: DESCRIPTION, links: [LINK], sections: [{ heading: 'h', covers: 'c' }] }), input)).toThrow(/wrote sections which was not asked for/)
    expect(() => parseWritten(answer({ title: TITLE, description: DESCRIPTION, links: [{ ...LINK, fromUrl: 'https://evil.example/' }] }), input)).toThrow(/not given: https:\/\/evil.example\//)
    expect(() => parseWritten(answer({ title: TITLE, description: DESCRIPTION, links: [] }), input)).toThrow(/no link for: https:\/\/k.de\/about/)
    expect(() => parseWritten(answer({ title: 'Kindred OS', description: DESCRIPTION, links: [LINK] }), input)).toThrow(/wrong shape: title/)
    const fresh: WriteInput = { ...input, move: 'new_page', levers: ['new_page'], target: null, linkFrom: [] }
    expect(() => parseWritten(answer({ newPage: { slug: 'Kindred OS', title: TITLE }, sections: [{ heading: 'h', covers: 'c' }] }), fresh)).toThrow(/newPage.slug/)
    expect(() => parseWritten({ choices: [] }, input)).toThrow()
  })
})
