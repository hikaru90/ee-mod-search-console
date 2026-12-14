import { describe, expect, it } from 'vitest'
import type { Metrics } from '../metrics'
import type { PagesRedundancy } from './decision-kinds'
import { competingWith, leaderSwaps, positionBand, RECHECK_CONTENT_DAYS, RECHECK_TITLE_DAYS, shapePlan, type FitPage, type ShapeInput } from './levers'

const m = (position: number, impressions: number, clicks: number): Metrics => ({ clicks, impressions, ctr: clicks / impressions, position })
const page = (url: string, fit: FitPage['fit'], keyword: Metrics | null = null, more: Partial<FitPage> = {}): FitPage => ({
  url,
  fit,
  keyword,
  share: 0,
  clickShare: 0,
  weekly: [],
  visibility: 0,
  ...more,
})
const shape = (pages: FitPage[], more: Partial<ShapeInput> = {}) => shapePlan({ pages, intent: 'do', curve: null, redundancy: new Map(), links: () => false, ...more })

describe('positionBand', () => {
  it('buckets by position; no impressions is absent', () => {
    expect(positionBand(null)).toBe('absent')
    expect(positionBand({ clicks: 0, impressions: 0, ctr: null, position: null })).toBe('absent')
    expect(positionBand(m(3, 10, 1))).toBe('top3')
    expect(positionBand(m(3.4, 10, 1))).toBe('page1')
    expect(positionBand(m(14, 10, 1))).toBe('page2')
    expect(positionBand(m(21, 10, 1))).toBe('deep')
  })
})

describe('leaderSwaps', () => {
  it('counts changes of the leading page week to week, skipping ties and empty weeks', () => {
    expect(leaderSwaps([5, 0, 9, 9], [0, 6, 1, 9])).toBe(2)
    expect(leaderSwaps([5, 5], [1, 1])).toBe(0)
    expect(leaderSwaps([], [])).toBe(0)
  })
})

describe('shapePlan', () => {
  it('a search for another website is not worth it', () => {
    expect(shape([page('a', 'answers', m(4, 100, 1))], { intent: 'other_website' })).toMatchObject({ move: 'not_worth_it', reason: 'other_website', levers: [] })
  })

  it('improves the best-placed answering page; links from related pages, answering ones first', () => {
    const plan = shape([
      page('far', 'answers', m(18, 300, 3), { visibility: 10 }),
      page('near', 'answers', m(7, 500, 5)),
      page('rel', 'partly', null, { visibility: 999 }),
      page('off', 'off_topic'),
    ])
    expect(plan).toMatchObject({ move: 'improve_page', band: 'page1', levers: ['content', 'internal_links'], consolidation: [], recheckAfterDays: RECHECK_CONTENT_DAYS })
    expect(plan.target?.url).toBe('near')
    expect(plan.linkFrom.map((p) => p.url)).toEqual(['far', 'rel'])
  })

  it('never proposes a link a page already has to the target', () => {
    const pages = [page('t', 'answers', m(7, 500, 5)), page('has', 'partly'), page('lacks', 'partly')]
    const plan = shape(pages, { links: (from, to) => from === 'has' && to === 't' })
    expect(plan.linkFrom.map((p) => p.url)).toEqual(['lacks'])
    expect(shape(pages, { links: () => true }).levers).toEqual(['content'])
  })

  it('no answering page, but a partly-answering page already shown on page 2 → add the missing section to it', () => {
    const plan = shape([page('guide', 'partly', m(15, 200, 1)), page('other', 'partly', m(40, 20, 0))])
    expect(plan).toMatchObject({ move: 'add_section', levers: ['content', 'internal_links'] })
    expect(plan.target?.url).toBe('guide')
  })

  it('nothing answers or is shown close enough → a new page under the most visible related page', () => {
    const plan = shape([page('small', 'partly', m(35, 20, 0), { visibility: 5 }), page('hub', 'partly', null, { visibility: 500 }), page('x', 'off_topic')])
    expect(plan).toMatchObject({ move: 'new_page', target: null, levers: ['new_page', 'internal_links'] })
    expect(plan.parent?.url).toBe('hub')
    expect(plan.linkFrom.map((p) => p.url)).toEqual(['hub', 'small'])
  })

  it('a new page with nothing related has no parent and no links', () => {
    expect(shape([page('x', 'off_topic')])).toMatchObject({ move: 'new_page', parent: null, levers: ['new_page'], linkFrom: [] })
  })

  it('title only on proof of a low CTR; then it is re-judged after 28 days; brand searches never get it', () => {
    const plan = shape([page('a', 'answers', m(1.2, 2000, 20))])
    expect(plan).toMatchObject({ move: 'improve_page', levers: ['title'], recheckAfterDays: RECHECK_TITLE_DAYS, ctr: { verdict: 'below' } })
    expect(shape([page('a', 'answers', m(1.2, 2000, 20))], { intent: 'brand' })).toMatchObject({ move: 'not_worth_it', reason: 'already_top', ctr: { verdict: 'not_applicable' } })
  })

  it('top 3 with a normal CTR: not worth it, even with related pages', () => {
    expect(shape([page('a', 'answers', m(1.2, 2000, 400)), page('b', 'partly')])).toMatchObject({ move: 'not_worth_it', reason: 'already_top', levers: [] })
  })
})

describe('competition', () => {
  const target = page('t', 'answers', m(4, 600, 30), { share: 0.6, clickShare: 0.7, weekly: [50, 10, 50, 10] })
  const swapping = page('r', 'answers', m(6, 400, 5), { share: 0.4, clickShare: 0.1, weekly: [10, 50, 10, 50] })

  it('needs both pages to hold ≥20 % and the lead to swap (or both to share clicks)', () => {
    expect(competingWith([target, swapping], 'do')?.rivals.map((r) => r.url)).toEqual(['r'])
    expect(competingWith([target, { ...swapping, weekly: [10, 10, 10, 10] }], 'do')).toBeNull()
    expect(competingWith([target, { ...swapping, weekly: [10, 10, 10, 10], clickShare: 0.3 }], 'do')?.rivals).toHaveLength(1)
    expect(competingWith([target, { ...swapping, share: 0.1 }], 'do')).toBeNull()
    expect(competingWith([target, { ...swapping, fit: 'partly' }], 'do')).toBeNull()
  })

  it('redundant → merge into the target (no link from it); distinct → separate the needs; a missing decision fails loud', () => {
    const merged = shape([target, swapping], { redundancy: new Map<string, PagesRedundancy>([['r', 'redundant']]) })
    expect(merged.consolidation).toEqual([{ url: 'r', redundancy: 'redundant', action: 'merge_into_target' }])
    expect(merged.linkFrom).toEqual([])
    expect(merged.levers).toEqual(['content', 'consolidate'])
    const separate = shape([target, swapping], { redundancy: new Map<string, PagesRedundancy>([['r', 'distinct']]) })
    expect(separate.consolidation[0]?.action).toBe('separate_needs')
    expect(separate.linkFrom.map((p) => p.url)).toEqual(['r'])
    expect(() => shape([target, swapping])).toThrow(/No redundancy decision/)
  })
})
