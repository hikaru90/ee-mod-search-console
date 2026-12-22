import type { DecisionKindSpec, ModuleDecisionResult } from 'eigen-sdk/official'
import { describe, expect, it } from 'vitest'
import { QUERY_COVERAGE_DEF, SAME_PAGE_DEF, type QueryCoverageInput, type SamePageInput } from './decision-kinds'
import { InMemorySearchConsoleStore } from './memory-store'
import { pathUnder, slugOf, suggestSubpages, type Decide } from './subpages'
import type { PageDayRow, QueryDayRow } from './types'
import { sitePage } from './site/store-contract'
import type { SitePage } from './site/types'

const DAY = '2026-12-08'
const RANGE = { from: '2026-09-10', to: DAY }
const HOME = 'https://k.de/'
const SERVICES = 'https://k.de/services/'

const p = (page: string, clicks: number, impressions: number, position: number): PageDayRow => ({ day: DAY, page, clicks, impressions, position })
const q = (page: string, query: string, clicks: number, impressions: number, position: number): QueryDayRow => ({
  day: DAY,
  page,
  query,
  country: null,
  device: null,
  clicks,
  impressions,
  position,
})

async function fixture() {
  const store = new InMemorySearchConsoleStore()
  const prop = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u-ada', queryDimensions: { country: false, device: false } }, new Date(`${DAY}T10:00:00Z`))
  await store.replaceDay(prop.id, DAY, [p(HOME, 40, 900, 4), p(SERVICES, 10, 300, 12)], [
    q(HOME, 'kindred', 30, 400, 1),
    q(HOME, 'seo audit', 2, 200, 18),
    q(SERVICES, 'seo audit', 1, 100, 25),
    q(SERVICES, 'website seo check', 1, 80, 22),
    q(HOME, 'brand workshop', 1, 60, 30),
    q(SERVICES, 'web design', 6, 120, 3),
    q(HOME, 'rare', 0, 3, 40),
  ])
  const site: SitePage[] = [
    sitePage(HOME, { title: 'Kindred – Digitalagentur', h1: 'Kindred', h2s: ['Leistungen', 'Kontakt'], mainText: 'Wir bauen Websites und Marken.' }),
    sitePage(SERVICES, { title: 'Leistungen', h1: 'Leistungen', h2s: ['Webdesign', 'Branding'] }),
    // an old URL that points at the services page: one page with it
    sitePage('https://k.de/leistungen', { finalUrl: 'https://k.de/leistungen', canonical: SERVICES, inSitemap: false }),
    sitePage('https://k.de/impressum', { noindex: true }),
  ]
  return { store, prop, site }
}

/** Clef, faked from tables; every question asked is kept. */
function fakeClef(coverage: Record<string, 'answered' | 'needs_own_page' | 'not_a_topic' | 'pending'>, same: Array<[string, string]>) {
  const asked: Array<{ kind: string; input: unknown }> = []
  const decide: Decide = async <I, C extends string>(kind: DecisionKindSpec<I, C>, input: I): Promise<ModuleDecisionResult<C>> => {
    asked.push({ kind: kind.id, input })
    if (kind.id === QUERY_COVERAGE_DEF.id) {
      const choice = coverage[(input as QueryCoverageInput).query]
      if (!choice) throw new Error(`no coverage answer for ${(input as QueryCoverageInput).query}`)
      return choice === 'pending' ? { outcome: 'pending' } : { outcome: 'decided', choice: choice as C }
    }
    if (kind.id === SAME_PAGE_DEF.id) {
      const i = input as SamePageInput
      const yes = same.some(([a, b]) => a === i.group[0] && b === i.query)
      return { outcome: 'decided', choice: (yes ? 'one_page' : 'separate_pages') as C }
    }
    throw new Error(`unexpected kind ${kind.id}`)
  }
  return { decide, asked }
}

describe('suggestSubpages', () => {
  it('asks Clef per query, groups the ones needing a page by Clef, and places each under the page its queries land on most', async () => {
    const { store, prop, site } = await fixture()
    const clef = fakeClef(
      { kindred: 'not_a_topic', 'seo audit': 'needs_own_page', 'web design': 'answered', 'website seo check': 'needs_own_page', 'brand workshop': 'needs_own_page' },
      [['seo audit', 'website seo check']],
    )
    const out = await suggestSubpages(store, prop, site, RANGE, { limit: 20, minImpressions: 10 }, clef.decide)

    expect(out.considered).toBe(5) // 'rare' is under minImpressions
    expect(out.notATopic).toEqual(['kindred'])
    expect(out.answered).toEqual([{ query: 'web design', landsOn: SERVICES }])
    expect(out.undecided).toEqual([])
    expect(out.suggestions.map((s) => ({ path: s.path, parent: s.parentPage, lead: s.leadQuery, queries: s.queries.map((x) => x.query), impressions: s.impressions }))).toEqual([
      // seo audit: 200 on home + 100 on services; website seo check: 80 on services → home 200 vs services 180
      { path: '/seo-audit', parent: HOME, lead: 'seo audit', queries: ['seo audit', 'website seo check'], impressions: 380 },
      { path: '/brand-workshop', parent: HOME, lead: 'brand workshop', queries: ['brand workshop'], impressions: 60 },
    ])
    expect(out.suggestions[0].clicks).toBe(4)
    expect(out.suggestions[0].ctr).toBeCloseTo(4 / 380)
    expect(out.suggestions[0].position).toBeCloseTo((18 * 200 + 25 * 100 + 22 * 80) / 380)
  })

  it('gives Clef the landing pages with what else they are found for, and the site’s pages', async () => {
    const { store, prop, site } = await fixture()
    const clef = fakeClef({ kindred: 'not_a_topic', 'seo audit': 'not_a_topic', 'web design': 'answered', 'website seo check': 'answered', 'brand workshop': 'answered' }, [])
    await suggestSubpages(store, prop, site, RANGE, { limit: 20, minImpressions: 10 }, clef.decide)
    const seo = clef.asked.find((a) => (a.input as QueryCoverageInput).query === 'seo audit')?.input as QueryCoverageInput
    expect(seo.landing.map((l) => [l.url, l.impressions, l.position, l.title, l.h2s])).toEqual([
      [HOME, 200, 18, 'Kindred – Digitalagentur', ['Leistungen', 'Kontakt']],
      [SERVICES, 100, 25, 'Leistungen', ['Webdesign', 'Branding']],
    ])
    expect(seo.landing[0].excerpt).toBe('Wir bauen Websites und Marken.')
    expect(seo.landing[0].topQueries).toEqual(['kindred', 'brand workshop', 'rare']) // the page's own, without this query
    // indexable pages only, one line per canonical page, most impressions first
    expect(seo.sitePages).toEqual([
      { url: HOME, title: 'Kindred – Digitalagentur', h1: 'Kindred' },
      { url: SERVICES, title: 'Leistungen', h1: 'Leistungen' },
    ])
    expect(seo.impressions).toBe(300)
    expect(QUERY_COVERAGE_DEF.state(seo)).toContain('"seo audit"')
  })

  it('never guesses: a query Clef leaves undecided is listed as undecided', async () => {
    const { store, prop, site } = await fixture()
    const clef = fakeClef({ kindred: 'pending', 'seo audit': 'needs_own_page', 'web design': 'answered', 'website seo check': 'needs_own_page', 'brand workshop': 'answered' }, [])
    const out = await suggestSubpages(store, prop, site, RANGE, { limit: 20, minImpressions: 10 }, clef.decide)
    expect(out.undecided).toEqual(['kindred'])
    expect(out.suggestions.map((s) => s.leadQuery)).toEqual(['seo audit', 'website seo check'])
    // grouping asked once: website seo check against the seo audit group
    expect(clef.asked.filter((a) => a.kind === SAME_PAGE_DEF.id).map((a) => a.input)).toEqual([{ siteUrl: 'sc-domain:k.de', query: 'website seo check', group: ['seo audit'], sharedPages: [SERVICES] }])
  })

  it('counts an old URL whose canonical is another page as that page', async () => {
    const { store, prop, site } = await fixture()
    await store.replaceDay(prop.id, '2026-12-07', [{ ...p('https://k.de/leistungen', 1, 50, 9), day: '2026-12-07' }], [{ ...q('https://k.de/leistungen', 'web design', 1, 50, 9), day: '2026-12-07' }])
    const clef = fakeClef({ kindred: 'not_a_topic', 'seo audit': 'not_a_topic', 'web design': 'answered', 'website seo check': 'answered', 'brand workshop': 'answered' }, [])
    await suggestSubpages(store, prop, site, RANGE, { limit: 20, minImpressions: 10 }, clef.decide)
    const web = clef.asked.find((a) => (a.input as QueryCoverageInput).query === 'web design')?.input as QueryCoverageInput
    expect(web.landing.map((l) => [l.url, l.impressions])).toEqual([[SERVICES, 170]])
  })

  it('judges at most `limit` queries, most impressions first', async () => {
    const { store, prop, site } = await fixture()
    const clef = fakeClef({ kindred: 'not_a_topic', 'seo audit': 'not_a_topic' }, [])
    const out = await suggestSubpages(store, prop, site, RANGE, { limit: 2, minImpressions: 10 }, clef.decide)
    expect(out.considered).toBe(2)
    expect(clef.asked.map((a) => (a.input as QueryCoverageInput).query)).toEqual(['kindred', 'seo audit'])
  })
})

describe('slugOf / pathUnder (formatting only)', () => {
  it('makes a URL slug and puts it under the parent’s path', () => {
    expect(slugOf('Größe & Preis: Café')).toBe('grosse-preis-cafe')
    expect(pathUnder('https://k.de/', 'seo-audit')).toBe('/seo-audit')
    expect(pathUnder('https://k.de/services/', 'seo-audit')).toBe('/services/seo-audit')
    expect(() => slugOf('???')).toThrow(/no URL slug/)
  })
})
