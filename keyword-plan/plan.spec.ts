import { describe, expect, it } from 'vitest'
import { InMemorySearchConsoleStore } from '../memory-store'
import type { PageDayRow, QueryDayRow } from '../types'
import type { PageFit, PageFitInput, PagesRedundancy, QueryIntent, QueryIntentInput } from './decision-kinds'
import { keywordPlan, MAX_CANDIDATES, normalizeKeyword, weeksOf, type KeywordPlanDeps } from './plan'
import { fromSiteInventory, urlKey, type InventoryLink, type InventoryPage, type SiteRead } from './site-read'
import type { WriteInput } from './write'

const AT = new Date('2026-12-10T08:00:00Z')
const RANGE = { from: '2026-11-11', to: '2026-12-08' } // four weeks
const pr = (day: string, page: string, impressions: number, position: number): PageDayRow => ({ day, page, clicks: 0, impressions, position })
const qr = (day: string, page: string, query: string, clicks: number, impressions: number, position: number): QueryDayRow => ({ day, page, query, country: null, device: null, clicks, impressions, position })

const READ_AT = new Date('2026-12-09T06:00:00Z')
/** An inventory row of a readable page. */
const inv = (url: string, title: string, mainText: string, more: Partial<InventoryPage> = {}): InventoryPage => ({
  url, finalUrl: url, statusCode: 200, canonical: null, noindex: false, title, h1: title, h2s: [], mainText, error: null, fetchedAt: READ_AT, ...more,
})
const link = (fromUrl: string, toUrl: string, anchor: string, inChrome = false): InventoryLink => ({ fromUrl, toUrl, anchor, nofollow: false, inChrome })

/** A site that was read but has no page Google may show (Google's numbers alone name the pages). */
const EMPTY_READ: SiteRead = { readAt: READ_AT, pages: [], aliases: new Map(), excluded: new Set(), links: [] }

type Opts = { site?: SiteRead; fits?: Record<string, PageFit>; intents?: Record<string, QueryIntent>; redundancy?: PagesRedundancy }

async function setup(o: Opts = {}) {
  const store = new InMemorySearchConsoleStore()
  const p = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, AT)
  const asked: PageFitInput[] = []
  const intentsAsked: QueryIntentInput[] = []
  const redundancyAsked: string[] = []
  const wrote: WriteInput[] = []
  const deps: KeywordPlanDeps = {
    store,
    site: async () => o.site ?? EMPTY_READ,
    decideFit: async (i) => {
      asked.push(i)
      return o.fits?.[i.url] ?? 'off_topic'
    },
    decideIntent: async (i) => {
      intentsAsked.push(i)
      return o.intents?.[i.query] ?? 'know'
    },
    decideRedundancy: async (i) => {
      redundancyAsked.push(`${i.a.url}|${i.b.url}`)
      return o.redundancy ?? 'distinct'
    },
    write: async (i) => {
      wrote.push(i)
      return { sections: [{ heading: 'h', covers: 'c' }] }
    },
  }
  return { store, p, deps, asked, intentsAsked, redundancyAsked, wrote }
}

describe('keywordPlan helpers', () => {
  it('normalizes keywords and page addresses (structure only)', () => {
    expect(normalizeKeyword('  Company   OS ')).toBe('company os')
    expect(urlKey('https://K.de/os/')).toBe('https://k.de/os')
    expect(urlKey('https://k.de/')).toBe('https://k.de')
    expect(urlKey('not a url')).toBe('not a url')
  })

  it('splits a range into weeks ending on its last day, oldest first', () => {
    expect(weeksOf(RANGE)).toEqual([
      { from: '2026-11-11', to: '2026-11-17' },
      { from: '2026-11-18', to: '2026-11-24' },
      { from: '2026-11-25', to: '2026-12-01' },
      { from: '2026-12-02', to: '2026-12-08' },
    ])
    expect(weeksOf({ from: '2026-12-01', to: '2026-12-09' })[0]).toEqual({ from: '2026-12-01', to: '2026-12-02' })
  })
})

describe('keywordPlan', () => {
  it('reads intent, page fits with headings and text, folds a canonical duplicate in, and writes for the best-placed answering page', async () => {
    const os = 'https://k.de/os'
    const osDup = 'https://k.de/os?ref=nav' // canonical → os: one page
    const blog = 'https://k.de/blog/'
    const site = fromSiteInventory(
      [
        inv('https://k.de/os/', 'Kindred OS', 'The company OS.', { h2s: ['Mail', 'Calendar'] }),
        inv(osDup, 'Kindred OS', 'The company OS.', { canonical: 'https://k.de/os/' }),
        inv('https://k.de/pricing', 'Pricing', 'Plans.'),
        inv('https://k.de/hidden', 'Hidden', 'x', { noindex: true }),
      ],
      [link('https://k.de/pricing', 'https://k.de/os/', 'our OS'), link('https://k.de/about', 'https://k.de/os/', 'Home', true)],
    )!
    const f = await setup({ site, fits: { [os]: 'answers', 'https://k.de/blog': 'partly', 'https://k.de/pricing': 'partly' }, intents: { 'company os': 'do', 'kindred os': 'brand' } })
    await f.store.replaceDay(f.p.id, '2026-12-05', [pr('2026-12-05', os, 500, 8), pr('2026-12-05', blog, 100, 20), pr('2026-12-05', 'https://k.de/hidden', 999, 3)], [
      qr('2026-12-05', os, 'company os', 5, 200, 9),
      qr('2026-12-05', osDup, 'company os', 0, 100, 9),
      qr('2026-12-05', os, 'kindred os', 20, 200, 2),
      qr('2026-12-05', blog, 'company os', 0, 50, 25),
      qr('2026-12-05', 'https://k.de/hidden', 'company os', 0, 500, 3),
    ])

    const plan = await keywordPlan(f.deps, f.p, RANGE, 'Company OS')

    expect(f.intentsAsked[0]).toEqual({ query: 'company os', siteUrl: 'sc-domain:k.de', pages: [os, 'https://k.de/blog'] })
    // The noindex page is never a candidate; the canonical duplicate is the same page.
    expect(f.asked.map((a) => a.url)).toEqual([os, 'https://k.de/blog', 'https://k.de/pricing'])
    expect(f.asked[0]).toEqual({ keyword: 'company os', url: os, title: 'Kindred OS', headings: ['Kindred OS', 'Mail', 'Calendar'], text: 'The company OS.', queries: ['kindred os'] })
    expect(f.asked[1]).toMatchObject({ title: null, headings: [], text: null })
    expect(plan).toMatchObject({
      keyword: 'company os',
      intent: 'do',
      move: 'improve_page',
      band: 'page1',
      levers: ['content', 'internal_links'],
      target: { url: os, fit: 'answers', share: 300 / 350, contentRead: true, keyword: { impressions: 300, clicks: 5 } },
      // pricing already links to the target in its content: not proposed again.
      linkFrom: [{ url: 'https://k.de/blog', fit: 'partly', contentRead: false }],
      existingAnchors: ['our OS'],
      consolidation: [],
      siteReadAt: READ_AT.toISOString(),
      recheckAfterDays: 56,
      dataWarnings: [],
      written: { sections: [{ heading: 'h', covers: 'c' }] },
    })
    expect(plan.total).toEqual({ clicks: 5, impressions: 350, ctr: 5 / 350, position: (2700 + 1250) / 350 })
    expect(f.wrote[0]).toMatchObject({ intent: 'do', target: { url: os, headings: ['Kindred OS', 'Mail', 'Calendar'] }, existingAnchors: ['our OS'], linkFrom: [{ url: 'https://k.de/blog' }] })
    expect(f.redundancyAsked).toEqual([])
  })

  it('asks Clef about redundancy only for pages that really compete', async () => {
    const a = 'https://k.de/a'
    const b = 'https://k.de/b'
    const f = await setup({ fits: { [a]: 'answers', [b]: 'answers' }, redundancy: 'redundant' })
    // a leads weeks 1 and 3, b weeks 2 and 4: the lead swaps three times; each holds ≥ 20 %.
    for (const [day, ia, ib] of [['2026-11-12', 60, 10], ['2026-11-19', 10, 60], ['2026-11-26', 60, 10], ['2026-12-03', 10, 60]] as const) {
      await f.store.replaceDay(f.p.id, day, [pr(day, a, ia, 5), pr(day, b, ib, 6)], [qr(day, a, 'crm', 1, ia, 5), qr(day, b, 'crm', 1, ib, 6)])
    }
    const plan = await keywordPlan(f.deps, f.p, RANGE, 'crm')
    expect(f.redundancyAsked).toEqual([`${a}|${b}`])
    expect(plan.consolidation).toEqual([{ url: b, redundancy: 'redundant', action: 'merge_into_target' }])
    expect(plan.levers).toContain('consolidate')
  })

  it('a site read with no readable page: Google’s URLs only, content not read; nothing answers → a new page', async () => {
    const f = await setup({})
    await f.store.replaceDay(f.p.id, '2026-12-05', [pr('2026-12-05', 'https://k.de/a', 10, 30)], [qr('2026-12-05', 'https://k.de/a', 'crm', 0, 10, 30)])
    const plan = await keywordPlan(f.deps, f.p, RANGE, 'crm')
    expect(plan).toMatchObject({ move: 'new_page', levers: ['new_page'], siteReadAt: READ_AT.toISOString(), target: null, parent: null, existingAnchors: [] })
    expect(plan.pages).toEqual([{ url: 'https://k.de/a', title: null, fit: 'off_topic', keyword: expect.any(Object), share: 1, contentRead: false }])
  })

  it('a search for another website, or nothing to gain → no writer call', async () => {
    const f = await setup({ fits: { 'https://k.de/a': 'answers' }, intents: { competitor: 'other_website' } })
    await f.store.replaceDay(f.p.id, '2026-12-05', [pr('2026-12-05', 'https://k.de/a', 1000, 1)], [
      qr('2026-12-05', 'https://k.de/a', 'kindred', 600, 1000, 1),
      qr('2026-12-05', 'https://k.de/a', 'competitor', 0, 50, 9),
    ])
    expect(await keywordPlan(f.deps, f.p, RANGE, 'competitor')).toMatchObject({ move: 'not_worth_it', reason: 'other_website', written: null })
    expect(await keywordPlan(f.deps, f.p, RANGE, 'kindred')).toMatchObject({ move: 'not_worth_it', reason: 'already_top', band: 'top3', written: null })
    expect(f.wrote).toEqual([])
  })

  it('judges at most MAX_CANDIDATES pages and counts the rest; warns about Google’s known data faults', async () => {
    const site = fromSiteInventory(Array.from({ length: MAX_CANDIDATES + 3 }, (_, n) => inv(`https://k.de/p${n}`, `P${n}`, '')), [])!
    const f = await setup({ site })
    const plan = await keywordPlan(f.deps, f.p, { from: '2026-03-01', to: '2026-05-30' }, 'x')
    expect(f.asked).toHaveLength(MAX_CANDIDATES)
    expect(plan.notJudged).toBe(3)
    expect(plan.dataWarnings).toEqual(['impressions_overcounted'])
  })

  it('refuses an empty keyword', async () => {
    const f = await setup({})
    await expect(keywordPlan(f.deps, f.p, RANGE, '   ')).rejects.toThrow(/empty/)
  })
})
