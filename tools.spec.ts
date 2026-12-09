import type { SearchConsoleClient } from './api/client'
import type { SearchConsoleDeps } from './tools'
import { describe, expect, it } from 'vitest'
import { manifestSchema } from '$lib/kernel/manifest-schema'
import { InMemoryActivationStore, ModuleRegistry } from '$lib/kernel/modules'
import { KernelRegistry } from '$lib/kernel/registry'
import type { ToolContext, ToolDescriptor } from '$lib/kernel/types'
import { InMemorySearchConsoleStore } from './memory-store'
import { defineSearchConsoleModule } from './official'
import { SEARCH_CONSOLE_PENDING_TOOLS, SEARCH_CONSOLE_TOOL_NAMES, type PageDayRow, type QueryDayRow } from './types'

const NOW = new Date('2026-12-09T10:00:00Z') // Google's yesterday: 2026-12-08
const ANNA: ToolContext = { principal: { id: 'u-anna', kind: 'human', roles: ['member'] }, requestId: 'r' }

const noClient: SearchConsoleClient = {
  listSites: async () => [],
  listSitemaps: async () => [],
  searchAnalytics: async () => {
    throw new Error('this spec does not talk to Google')
  },
}

const p = (day: string, page: string, clicks: number, impressions: number, position: number): PageDayRow => ({ day, page, clicks, impressions, position })
const q = (day: string, page: string, query: string, clicks: number, impressions: number, position: number, country: string | null = null): QueryDayRow => ({
  day,
  page,
  query,
  country,
  device: null,
  clicks,
  impressions,
  position,
})

async function fixture(opts: { properties?: number } = {}) {
  const store = new InMemorySearchConsoleStore()
  const ids: string[] = []
  for (let n = 0; n < (opts.properties ?? 1); n++)
    ids.push((await store.addProperty({ siteUrl: n === 0 ? 'sc-domain:k.de' : `sc-domain:k${n}.de`, connectionId: 'c', queryDimensions: { country: true, device: false } }, NOW)).id)
  const deps: SearchConsoleDeps = { now: () => NOW, store, clientFor: () => noClient }
  const mod = defineSearchConsoleModule(async () => deps)
  const tools = mod.tools()
  const run = (name: string, input: unknown = {}) => (tools.find((t) => t.name === name) as ToolDescriptor).handler(ANNA, input)
  return { store, ids, deps, mod, tools, run }
}

const A = 'https://k.de/a'
const B = 'https://k.de/b'

/** Two weeks of data: the earlier week and the later week (Dec 2–8) differ. */
async function seed(store: InMemorySearchConsoleStore, id: string) {
  await store.replaceDay(id, '2026-11-25', [p('2026-11-25', A, 10, 100, 5), p('2026-11-25', B, 8, 50, 3)], [
    q('2026-11-25', A, 'kindred', 6, 60, 4, 'deu'),
    q('2026-11-25', B, 'labs', 8, 50, 3, 'deu'),
  ])
  await store.replaceDay(id, '2026-12-08', [p('2026-12-08', A, 30, 200, 2), p('2026-12-08', B, 2, 40, 6)], [
    q('2026-12-08', A, 'kindred', 20, 150, 2, 'deu'),
    q('2026-12-08', A, 'kindred', 5, 30, 1, 'aut'), // same query, other country: combined
    q('2026-12-08', B, 'labs', 2, 40, 6, 'deu'),
  ])
  await store.replaceDay(id, '2026-12-07', [p('2026-12-07', A, 10, 100, 4)], [q('2026-12-07', A, 'kindred os', 1, 10, 9)])
}

describe('search console module definition', () => {
  it('has a valid manifest whose tools are the five read/sync tools; connect is declared but not listed yet', async () => {
    const { mod, tools } = await fixture()
    expect(manifestSchema.safeParse(mod.manifest).success).toBe(true)
    expect(mod.manifest.tools).toEqual([...SEARCH_CONSOLE_TOOL_NAMES])
    expect(tools.map((t) => t.name)).toEqual([...SEARCH_CONSOLE_TOOL_NAMES])
    expect(mod.manifest.tools).not.toContain(SEARCH_CONSOLE_PENDING_TOOLS[0])
    expect(tools.filter((t) => t.auditClass !== 'read').map((t) => t.name)).toEqual(['search_console.sync_now'])
  })

  it('registers into a kernel: the manifest owns the search_console namespace and every tool passes registration', async () => {
    const { mod, tools } = await fixture()
    const modules = new ModuleRegistry(new InMemoryActivationStore())
    modules.register(mod.manifest)
    expect(modules.ownerOfNamespace('search_console')?.id).toBe('search-console')
    const registry = new KernelRegistry()
    for (const t of tools) registry.register(t)
    expect(registry.list().map((t) => t.name)).toEqual([...SEARCH_CONSOLE_TOOL_NAMES])
  })
})

describe('search console tools', () => {
  it('status: not connected is an empty list', async () => {
    const f = await fixture({ properties: 0 })
    expect(await f.run('search_console.status')).toEqual({ properties: [] })
  })

  it('status: stored days, known pages and the last sync with its error', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    await f.store.beginSync(f.ids[0], NOW)
    await f.store.finishSync(f.ids[0], { status: 'failed', error: 'Search Console quota reached: x' }, NOW)
    expect(await f.run('search_console.status')).toEqual({
      properties: [
        {
          siteUrl: 'sc-domain:k.de',
          queryDimensions: { country: true, device: false },
          syncedFrom: '2026-11-25',
          syncedThrough: '2026-12-08',
          pages: 2,
          lastSync: { status: 'failed', startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), error: 'Search Console quota reached: x' },
        },
      ],
    })
  })

  it('top_queries: last 7 days, combined across pages and countries, CTR from sums, position weighted', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    expect(await f.run('search_console.top_queries', { days: 7 })).toEqual({
      siteUrl: 'sc-domain:k.de',
      range: { from: '2026-12-02', to: '2026-12-08' },
      page: null,
      queries: [
        // kindred: 25 clicks / 180 impressions; position (150×2 + 30×1) / 180
        { query: 'kindred', clicks: 25, impressions: 180, ctr: 25 / 180, position: 330 / 180 },
        { query: 'labs', clicks: 2, impressions: 40, ctr: 0.05, position: 6 },
        { query: 'kindred os', clicks: 1, impressions: 10, ctr: 0.1, position: 9 },
      ],
    })
  })

  it('top_queries: an explicit range, one page, a limit', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    const out = (await f.run('search_console.top_queries', { from: '2026-11-25', to: '2026-12-08', page: A, limit: 1 })) as { queries: unknown[] }
    expect(out.queries).toEqual([{ query: 'kindred', clicks: 31, impressions: 240, ctr: 31 / 240, position: (240 + 300 + 30) / 240 }])
  })

  it('top_queries: half a range, a reversed range, and an impossible day are refused', async () => {
    const f = await fixture()
    await expect(f.run('search_console.top_queries', { from: '2026-12-01' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(f.run('search_console.top_queries', { from: '2026-12-08', to: '2026-12-01' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(f.run('search_console.top_queries', { from: '2026-02-30', to: '2026-03-01' })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('reads need a connected property, and the right one when several are connected', async () => {
    await expect((await fixture({ properties: 0 })).run('search_console.top_queries', {})).rejects.toMatchObject({ code: 'not_configured' })
    const two = await fixture({ properties: 2 })
    await expect(two.run('search_console.top_queries', {})).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(two.run('search_console.top_queries', { siteUrl: 'sc-domain:nope.de' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await two.run('search_console.top_queries', { siteUrl: 'sc-domain:k1.de' })).toMatchObject({ siteUrl: 'sc-domain:k1.de', queries: [] })
  })

  it('page_report: totals from page rows (not query rows), per day, its queries, and the clicks Google hides', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    expect(await f.run('search_console.page_report', { page: A, days: 7 })).toEqual({
      siteUrl: 'sc-domain:k.de',
      page: A,
      range: { from: '2026-12-02', to: '2026-12-08' },
      totals: { clicks: 40, impressions: 300, ctr: 40 / 300, position: (400 + 400) / 300 },
      days: [
        { day: '2026-12-07', clicks: 10, impressions: 100, ctr: 0.1, position: 4 },
        { day: '2026-12-08', clicks: 30, impressions: 200, ctr: 0.15, position: 2 },
      ],
      queries: [
        { query: 'kindred', clicks: 25, impressions: 180, ctr: 25 / 180, position: 330 / 180 },
        { query: 'kindred os', clicks: 1, impressions: 10, ctr: 0.1, position: 9 },
      ],
      clicksNotInQueries: 14,
    })
  })

  it('page_report: a URL Google never reported is data_not_found', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    await expect(f.run('search_console.page_report', { page: 'https://k.de/typo' })).rejects.toMatchObject({ code: 'data_not_found' })
  })

  it('changes: by query, the last 7 days against the 7 before', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    const out = (await f.run('search_console.changes', { days: 7 })) as {
      before: unknown
      after: unknown
      rose: Array<{ key: string; clicksChange: number; positionChange: number | null }>
      fell: Array<{ key: string; clicksChange: number }>
    }
    expect(out.after).toEqual({ from: '2026-12-02', to: '2026-12-08' })
    expect(out.before).toEqual({ from: '2026-11-25', to: '2026-12-01' })
    expect(out.rose.map((r) => [r.key, r.clicksChange, r.positionChange])).toEqual([
      ['kindred', 19, 330 / 180 - 4],
      ['kindred os', 1, null],
    ])
    expect(out.fell.map((r) => [r.key, r.clicksChange])).toEqual([['labs', -6]])
  })

  it('changes: by page uses the page totals; explicit periods; half a pair is refused', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    const out = (await f.run('search_console.changes', {
      by: 'page',
      before: { from: '2026-11-25', to: '2026-11-25' },
      after: { from: '2026-12-08', to: '2026-12-08' },
    })) as { rose: Array<{ key: string; clicksChange: number }>; fell: Array<{ key: string; clicksChange: number }> }
    expect(out.rose.map((r) => [r.key, r.clicksChange])).toEqual([[A, 20]])
    expect(out.fell.map((r) => [r.key, r.clicksChange])).toEqual([[B, -6]])
    await expect(f.run('search_console.changes', { before: { from: '2026-11-25', to: '2026-11-25' } })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('sync_now: syncs through the injected client and reports per property; a failure is in the result and in status', async () => {
    const f = await fixture()
    const failing: SearchConsoleClient = {
      ...noClient,
      searchAnalytics: async () => {
        throw new Error('Search Console sign-in is no longer valid (connect Search Console again): x')
      },
    }
    f.deps.clientFor = () => failing
    expect(await f.run('search_console.sync_now', {})).toEqual({
      results: [{ siteUrl: 'sc-domain:k.de', status: 'failed', error: 'Search Console sign-in is no longer valid (connect Search Console again): x' }],
    })
    const working: SearchConsoleClient = { ...noClient, searchAnalytics: async () => [] }
    f.deps.clientFor = () => working
    expect(await f.run('search_console.sync_now', { siteUrl: 'sc-domain:k.de' })).toEqual({
      results: [{ siteUrl: 'sc-domain:k.de', status: 'synced', kind: 'backfill', from: '2025-08-09', to: '2026-12-08', days: 487, pageRows: 0, queryRows: 0 }],
    })
  })

  it('sync_now with nothing connected is not_configured', async () => {
    await expect((await fixture({ properties: 0 })).run('search_console.sync_now', {})).rejects.toMatchObject({ code: 'not_configured' })
  })
})
