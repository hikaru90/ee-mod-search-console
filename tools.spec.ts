import type { BingClient, BingSite } from './api/bing'
import { SearchConsoleApiError, type SearchConsoleClient, type SearchConsoleSite } from './api/client'
import type { SearchConsoleDeps, SearchConsoleOAuth } from './tools'
import { beforeEach, describe, expect, it } from 'vitest'
import { oauthError, type OAuthGrant, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { bindTestHost, bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'
import { BingApiError } from './api/bing'
import { searchConsoleManifest } from './manifest'
import { InMemorySearchConsoleStore } from './memory-store'
import { InMemorySiteStore } from './site/memory-store'
import { sitePage } from './site/store-contract'
import { createSearchConsoleTools } from './tools'
import { SEARCH_CONSOLE_TOOL_NAMES, type PageDayRow, type QueryDayRow } from './types'
import { DFS_TOOL_NAMES } from './dataforseo/types'
import { InMemoryPlanStore } from './plans/memory-store'
import { ALTERNATIVES, ALTERNATIVES_JS, chatDouble, GOOD_EDITS, gwPlan, siteFiles } from './plans/site-fixture'
import { verdictOf } from './plans/verdict'
import { WebsiteDouble } from './plans/website-double'

const NOW = new Date('2026-12-09T10:00:00Z') // Google's yesterday: 2026-12-08
const ANNA: ToolContext = { principal: { id: 'u-anna', kind: 'human', roles: ['member'] }, requestId: 'r' }
const ADA: ToolContext = { principal: { id: 'u-ada', kind: 'human', roles: ['admin'] }, requestId: 'r' }
const AGENT: ToolContext = { principal: { id: 'agent-1', kind: 'agent', roles: ['admin'] }, requestId: 'r' }

/** The host OAuth client, faked: who has signed in with Google, and the sign-ins started. */
function fakeOAuth(opts: { configured?: boolean } = {}) {
  const grants = new Map<string, OAuthGrant>()
  const started: Array<{ ownerId: string; provider: unknown; returnTo: string }> = []
  const oauth: SearchConsoleOAuth = {
    providers: async () => [
      {
        provider: 'google',
        label: 'Google',
        configured: opts.configured ?? true,
        missing: opts.configured === false ? ['GOOGLE_OAUTH_CLIENT_ID'] : [],
        usesFormerNames: false,
        conflict: null,
        source: opts.configured === false ? null : 'server',
        via: opts.configured === false ? null : 'own',
        relayReason: opts.configured === false ? 'No makers’ hub is configured on this server.' : null,
      },
    ],
    start: async (input) => {
      if (opts.configured === false) throw oauthError('not_configured', 'Google sign-in is not set up: GOOGLE_OAUTH_CLIENT_ID is missing.')
      started.push(input)
      return { provider: 'google', authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?state=${input.ownerId}`, expiresAt: new Date(NOW.getTime() + 600_000) }
    },
    grant: async (ownerId) => grants.get(ownerId) ?? null,
    disconnect: async (ownerId) => grants.delete(ownerId),
  }
  const signIn = (ownerId: string, email: string) =>
    grants.set(ownerId, { id: `g-${ownerId}`, moduleId: 'search-console', ownerId, provider: 'google', scopes: [], accountEmail: email, createdAt: NOW, updatedAt: NOW })
  return { oauth, started, signIn }
}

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

async function fixture(opts: { properties?: number; configured?: boolean; sites?: SearchConsoleSite[]; sitesFail?: () => Error; bingSites?: BingSite[] } = {}) {
  const store = new InMemorySearchConsoleStore()
  const ids: string[] = []
  for (let n = 0; n < (opts.properties ?? 1); n++)
    ids.push((await store.addProperty({ engine: 'google', siteUrl: n === 0 ? 'sc-domain:k.de' : `sc-domain:k${n}.de`, connectionId: 'google:u-ada', queryDimensions: { country: true, device: false } }, NOW)).id)
  const google = fakeOAuth({ configured: opts.configured })
  const sitesAsked: string[] = []
  /** Bing, faked: the one key it accepts ('good-key') and the sites that key sees. */
  const bingKeysTried: string[] = []
  const bingWith = (apiKey: string): BingClient => ({
    userSites: async () => {
      bingKeysTried.push(apiKey)
      if (apiKey !== 'good-key') throw new BingApiError('auth', 'Bing refused the API key (create a new one in Bing Webmaster Tools → Settings → API access): Invalid API key', 401)
      return opts.bingSites ?? []
    },
    queryStats: async () => [],
    pageStats: async () => [],
    pageQueryStats: async () => [],
  })
  const site = new InMemorySiteStore()
  /** The keyword plan's engines, faked: for whom they were made, Clef answers by URL, the writer echoes what it was asked. */
  const planCalls: string[] = []
  const fits: Record<string, 'answers' | 'partly' | 'off_topic'> = { [A]: 'answers', [B]: 'partly' }
  const plans = new InMemoryPlanStore()
  const website = new WebsiteDouble({ files: siteFiles() })
  const model = chatDouble([GOOD_EDITS])
  const deps: SearchConsoleDeps = {
    now: () => NOW,
    plans,
    callTool: website.call,
    siteEditChat: model.chat,
    personCall: async (id) => (id === 'u-ada' ? { principal: { id, kind: 'human', roles: ['admin'] }, requestId: 'tick' } : null),
    keywordPlanFor: (ctx) => {
      planCalls.push(`engines:${ctx.principal.id}`)
      return {
      decideFit: async (i) => fits[i.url] ?? 'off_topic',
      decideIntent: async () => 'know' as const,
      decideRedundancy: async () => 'distinct' as const,
      write: async (i) => ({ links: i.linkFrom.map((l) => ({ fromUrl: l.url, anchor: i.keyword, sentence: 's' })) }),
      }
    },
    store,
    site,
    clientFor: () => noClient,
    oauth: google.oauth,
    clientForOwner: (ownerId) => ({
      ...noClient,
      listSites: async () => {
        sitesAsked.push(ownerId)
        if (opts.sitesFail) throw opts.sitesFail()
        return opts.sites ?? []
      },
    }),
    bingClientWithKey: bingWith,
    sealBingKey: async (apiKey) => `sealed(${apiKey})`,
    decide: async () => {
      throw new Error('this spec asks Clef nothing (subpages.spec.ts does)')
    },
    bingClient: async () => {
      const c = await store.bingConnection()
      if (!c) throw new Error('Bing Webmaster Tools is not connected (search_console.bing_connect)')
      return bingWith(c.apiKeySealed.slice('sealed('.length, -1))
    },
  }
  const tools = createSearchConsoleTools(async () => deps)
  const runAs = (ctx: ToolContext, name: string, input: unknown = {}) => (tools.find((t) => t.name === name) as ToolDescriptor).handler(ctx, input)
  const run = (name: string, input: unknown = {}) => runAs(ANNA, name, input)
  return { store, site, ids, deps, tools, run, runAs, google, sitesAsked, bingKeysTried, planCalls, plans, website, model }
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

beforeEach(() => bindTestHost())

// The manifest schema and kernel registration: src/lib/module-host/official-sdk-modules.spec.ts (core).
describe('search console module definition', () => {
  it('has a valid manifest listing exactly its tools; connecting is admin-only, reads are for members', async () => {
    const { tools } = await fixture()
    expect(searchConsoleManifest.tools).toEqual([...SEARCH_CONSOLE_TOOL_NAMES, ...DFS_TOOL_NAMES])
    expect(tools.map((t) => t.name)).toEqual([...SEARCH_CONSOLE_TOOL_NAMES])
    expect(tools.filter((t) => t.auditClass !== 'read').map((t) => t.name)).toEqual([
      'search_console.connect',
      'search_console.add_property',
      'search_console.disconnect',
      'search_console.sync_now',
      'search_console.bing_connect',
      'search_console.bing_disconnect',
      // Reading the site and asking Clef change state / cost money: logged as activity.
      'search_console.crawl_site',
      'search_console.suggest_subpages',
      // Keyword plans: asking for one (costs decisions and model calls), Apply and Undo (change the site).
      'search_console.plan_start',
      'search_console.plan_apply',
      'search_console.plan_undo',
    ])
    expect(tools.filter((t) => t.auditClass === 'external').map((t) => t.name)).toEqual(['search_console.plan_apply', 'search_console.plan_undo'])
    expect(tools.filter((t) => (t.permission as { roles: string[] }).roles.length === 1).map((t) => t.name)).toEqual([
      'search_console.connect',
      'search_console.sites',
      'search_console.add_property',
      'search_console.disconnect',
      'search_console.keyword_plan',
      'search_console.bing_connect',
      'search_console.bing_sites',
      'search_console.bing_disconnect',
      'search_console.plan_start',
      'search_console.plan_list',
      'search_console.plan_get',
      'search_console.plan_apply',
      'search_console.plan_undo',
      'search_console.site_source',
    ])
    // Every tool answers in the shape it declares (MCP clients validate structuredContent).
    expect(tools.filter((t) => !t.outputSchema).map((t) => t.name)).toEqual([])
  })

})

describe('search console tools', () => {
  it('status: not connected, Google sign-in not set up', async () => {
    const f = await fixture({ properties: 0, configured: false })
    expect(await f.run('search_console.status')).toEqual({
      google: { configured: false, missing: ['GOOGLE_OAUTH_CLIENT_ID'] },
      you: { connected: false, account: null },
      bing: { connected: false, connectedBy: null, connectedAt: null },
      properties: [],
    })
    // An agent has no Google sign-in of its own.
    expect(await f.runAs(AGENT, 'search_console.status')).toMatchObject({ you: null })
  })

  it('status: the account each property reads through, stored days, known pages, the request and the last sync with its error', async () => {
    const f = await fixture()
    f.google.signIn('u-ada', 'ada@k.de')
    await seed(f.store, f.ids[0])
    await f.store.beginSync(f.ids[0], NOW)
    await f.store.finishSync(f.ids[0], { status: 'failed', error: 'Search Console quota reached: x' }, NOW)
    await f.store.requestSync(f.ids[0], NOW)
    expect(await f.runAs(ADA, 'search_console.status')).toEqual({
      google: { configured: true, missing: [] },
      you: { connected: true, account: 'ada@k.de' },
      bing: { connected: false, connectedBy: null, connectedAt: null },
      properties: [
        {
          engine: 'google',
          siteUrl: 'sc-domain:k.de',
          account: 'ada@k.de',
          connected: true,
          queryDimensions: { country: true, device: false },
          syncedFrom: '2026-11-25',
          syncedThrough: '2026-12-08',
          pages: 2,
          syncRequested: true,
          lastSync: { status: 'failed', startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), error: 'Search Console quota reached: x' },
          site: { pages: 0, crawlRequested: false, lastCrawl: null },
        },
      ],
    })
    // Her sign-in removed: the property shows it reads through nobody.
    await f.google.oauth.disconnect('u-ada', 'google')
    expect(await f.run('search_console.status')).toMatchObject({ you: { connected: false }, properties: [{ account: null, connected: false }] })
  })

  it('top_queries: last 7 days, combined across pages and countries, CTR from sums, position weighted', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    expect(await f.run('search_console.top_queries', { days: 7 })).toEqual({
      siteUrl: 'sc-domain:k.de',
      engine: 'google',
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

  it('a refusal reads in the caller’s language: a person their own, an agent the company’s', async () => {
    bindTestReaderLocale('en', { people: { 'u-anna': 'de' }, company: 'en' })
    try {
      const f = await fixture({ properties: 0 })
      await expect(f.run('search_console.top_queries', {})).rejects.toMatchObject({
        code: 'not_configured',
        message: 'Es ist noch keine Property hinzugefügt (Google oder Bing).',
      })
      await expect(f.runAs(AGENT, 'search_console.top_queries', {})).rejects.toMatchObject({
        code: 'not_configured',
        message: 'No search property is added yet (Google or Bing).',
      })
    } finally {
      bindTestReaderLocale('en')
    }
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
      engine: 'google',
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

  /** The site inventory's last reading of A and B (their titles and text). */
  const readSiteOf = async (f: Awaited<ReturnType<typeof fixture>>) => {
    await f.site.beginCrawl(f.ids[0], NOW)
    await f.site.finishCrawl(f.ids[0], [sitePage(A, { title: 'Kindred OS', h1: 'Kindred OS', mainText: 'The company OS.', fetchedAt: NOW }), sitePage(B, { title: 'Labs', h1: 'Labs', mainText: 'What our labs do.', fetchedAt: NOW })], [], NOW)
  }

  it('keyword_plan: improves the page that answers, links from the related one, reads the site inventory, Clef and the writer as the caller', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    await readSiteOf(f)
    // 'labs' is shown only on B, which partly answers it; A answers it but is not shown for it yet.
    const out = (await f.runAs(ADA, 'search_console.keyword_plan', { keyword: '  Labs ', from: '2026-11-11', to: '2026-12-08' })) as Record<string, unknown>
    expect(out).toMatchObject({
      siteUrl: 'sc-domain:k.de',
      keyword: 'labs',
      range: { from: '2026-11-11', to: '2026-12-08' },
      intent: 'know',
      move: 'improve_page',
      band: 'absent',
      levers: ['content', 'internal_links'],
      target: { url: A, title: 'Kindred OS', fit: 'answers', keyword: null, contentRead: true },
      linkFrom: [{ url: B, title: 'Labs', fit: 'partly', contentRead: true }],
      consolidation: [],
      siteReadAt: NOW.toISOString(),
      recheckAfterDays: 56,
      written: { links: [{ fromUrl: B, anchor: 'labs', sentence: 's' }] },
    })
    expect(f.planCalls).toEqual(['engines:u-ada'])
  })

  it('keyword_plan: refuses while the site has never been read', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    await expect(f.runAs(ADA, 'search_console.keyword_plan', { keyword: 'labs' })).rejects.toMatchObject({ code: 'not_configured', message: expect.stringMatching(/has not been read yet \(search_console.crawl_site\)/) })
  })

  it('keyword_plan: the default range ends before the days Google still revises', async () => {
    const f = await fixture()
    await readSiteOf(f)
    const out = (await f.runAs(ADA, 'search_console.keyword_plan', { keyword: 'labs', days: 7 })) as { range: unknown }
    expect(out.range).toEqual({ from: '2026-11-29', to: '2026-12-05' })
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

  it('top_pages: page totals per page, most clicks first, CTR from sums, position weighted', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    expect(await f.run('search_console.top_pages', { days: 7 })).toEqual({
      siteUrl: 'sc-domain:k.de',
      engine: 'google',
      range: { from: '2026-12-02', to: '2026-12-08' },
      pages: [
        { page: A, clicks: 40, impressions: 300, ctr: 40 / 300, position: 800 / 300 },
        { page: B, clicks: 2, impressions: 40, ctr: 0.05, position: 6 },
      ],
    })
    expect(((await f.run('search_console.top_pages', { from: '2026-11-25', to: '2026-12-08', limit: 1 })) as { pages: unknown[] }).pages).toHaveLength(1)
  })

  it('connect: an admin gets Google’s sign-in URL, sent back to the page; not set up is not_configured; an agent is no person', async () => {
    const f = await fixture()
    expect(await f.runAs(ADA, 'search_console.connect')).toEqual({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=u-ada',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    })
    expect(f.google.started).toEqual([{ ownerId: 'u-ada', provider: 'google', returnTo: '/m/search-console/settings' }])
    await expect((await fixture({ configured: false })).runAs(ADA, 'search_console.connect')).rejects.toMatchObject({
      code: 'not_configured',
      message: expect.stringMatching(/GOOGLE_OAUTH_CLIENT_ID/),
    })
    await expect(f.runAs(AGENT, 'search_console.connect')).rejects.toMatchObject({ code: 'no_person' })
  })

  it('sites: what the admin’s Google sign-in sees, sorted, marked when added; before sign-in not_configured', async () => {
    const f = await fixture({
      sites: [
        { siteUrl: 'sc-domain:new.de', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:k.de', permissionLevel: 'siteFullUser' },
      ],
    })
    await expect(f.runAs(ADA, 'search_console.sites')).rejects.toMatchObject({ code: 'not_configured' })
    f.google.signIn('u-ada', 'ada@k.de')
    expect(await f.runAs(ADA, 'search_console.sites')).toEqual({
      account: 'ada@k.de',
      sites: [
        { siteUrl: 'sc-domain:k.de', permissionLevel: 'siteFullUser', added: true },
        { siteUrl: 'sc-domain:new.de', permissionLevel: 'siteOwner', added: false },
      ],
    })
    expect(f.sitesAsked).toEqual(['u-ada'])
  })

  it('sites: a grant Google withdrew (host OAuth revoked) is not_configured with “connect again”; other token failures stay as they are', async () => {
    const tokenFailure = (code: 'revoked' | 'upstream') => () =>
      new SearchConsoleApiError('auth', 'No Google access token for Search Console: …', null, null, { cause: oauthError(code, 'Google token refresh failed') })
    const revoked = await fixture({ sitesFail: tokenFailure('revoked') })
    revoked.google.signIn('u-ada', 'ada@k.de')
    await expect(revoked.runAs(ADA, 'search_console.sites')).rejects.toMatchObject({
      code: 'not_configured',
      message: expect.stringMatching(/ada@k\.de.*Connect again/),
    })
    const down = await fixture({ sitesFail: tokenFailure('upstream') })
    down.google.signIn('u-ada', 'ada@k.de')
    await expect(down.runAs(ADA, 'search_console.sites')).rejects.toBeInstanceOf(SearchConsoleApiError)
  })

  it('add_property: a site the sign-in sees is added, reading through that admin’s grant, and queued for its backfill', async () => {
    const f = await fixture({
      properties: 0,
      sites: [
        { siteUrl: 'sc-domain:new.de', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://half.de/', permissionLevel: 'siteUnverifiedUser' },
      ],
    })
    await expect(f.runAs(ADA, 'search_console.add_property', { siteUrl: 'sc-domain:new.de' })).rejects.toMatchObject({ code: 'not_configured' })
    f.google.signIn('u-ada', 'ada@k.de')
    expect(await f.runAs(ADA, 'search_console.add_property', { siteUrl: 'sc-domain:new.de', device: true })).toEqual({
      engine: 'google',
      siteUrl: 'sc-domain:new.de',
      queryDimensions: { country: false, device: true },
      sync: 'queued',
    })
    const [p] = await f.store.properties()
    expect(p).toMatchObject({ siteUrl: 'sc-domain:new.de', connectionId: 'google:u-ada', lastSync: null })
    await expect(f.runAs(ADA, 'search_console.add_property', { siteUrl: 'sc-domain:new.de' })).rejects.toMatchObject({ code: 'data_conflict' })
    await expect(f.runAs(ADA, 'search_console.add_property', { siteUrl: 'sc-domain:other.de' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(f.runAs(ADA, 'search_console.add_property', { siteUrl: 'https://half.de/' })).rejects.toMatchObject({ code: 'permission_denied' })
  })

  it('disconnect: removes the admin’s sign-in, names the properties that stop syncing, keeps the numbers', async () => {
    const f = await fixture()
    await seed(f.store, f.ids[0])
    f.google.signIn('u-ada', 'ada@k.de')
    expect(await f.runAs(ADA, 'search_console.disconnect')).toEqual({ disconnected: true, properties: ['sc-domain:k.de'] })
    expect(await f.runAs(ADA, 'search_console.disconnect')).toEqual({ disconnected: false, properties: ['sc-domain:k.de'] })
    expect((await f.store.pages(f.ids[0])).length).toBe(2)
  })

  it('sync_now only asks: every property is queued for the background tick, a running one says so; nothing talks to Google', async () => {
    const f = await fixture({ properties: 2 })
    await f.store.beginSync(f.ids[1], NOW)
    expect(await f.run('search_console.sync_now', {})).toEqual({
      results: [
        { engine: 'google', siteUrl: 'sc-domain:k.de', status: 'queued' },
        { engine: 'google', siteUrl: 'sc-domain:k1.de', status: 'running' },
      ],
    })
    expect((await f.store.property(f.ids[0]))!).toMatchObject({ syncRequestedAt: NOW, lastSync: null })
    expect((await f.store.property(f.ids[1]))!.syncRequestedAt).toEqual(NOW)
    expect(await f.run('search_console.sync_now', { siteUrl: 'sc-domain:k.de' })).toEqual({ results: [{ engine: 'google', siteUrl: 'sc-domain:k.de', status: 'queued' }] })
  })

  it('sync_now with nothing connected is not_configured', async () => {
    await expect((await fixture({ properties: 0 })).run('search_console.sync_now', {})).rejects.toMatchObject({ code: 'not_configured' })
  })
})

describe('search console tools: Bing', () => {
  const BING_SITES: BingSite[] = [
    { siteUrl: 'https://k.de/', verified: true },
    { siteUrl: 'https://half.de/', verified: false },
  ]

  it('bing_connect: checks the key with Bing, refuses a key Bing rejects, stores only the sealed key', async () => {
    const f = await fixture({ properties: 0, bingSites: BING_SITES })
    await expect(f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'bad-key' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await f.store.bingConnection()).toBeNull()
    expect(await f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'good-key' })).toEqual({
      connected: true,
      sites: [
        { siteUrl: 'https://half.de/', verified: false, added: false },
        { siteUrl: 'https://k.de/', verified: true, added: false },
      ],
    })
    expect(await f.store.bingConnection()).toEqual({ apiKeySealed: 'sealed(good-key)', connectedBy: 'u-ada', connectedAt: NOW })
    await expect(f.run('search_console.bing_connect', { apiKey: '' })).rejects.toThrow()
    await expect(f.runAs(AGENT, 'search_console.bing_connect', { apiKey: 'good-key' })).rejects.toMatchObject({ code: 'no_person' })
  })

  it('status shows the Bing connection; bing_sites asks Bing with the stored key; before connecting not_configured', async () => {
    const f = await fixture({ properties: 0, bingSites: BING_SITES })
    await expect(f.runAs(ADA, 'search_console.bing_sites')).rejects.toMatchObject({ code: 'not_configured' })
    await f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'good-key' })
    expect(await f.run('search_console.status')).toMatchObject({ bing: { connected: true, connectedBy: 'u-ada', connectedAt: NOW.toISOString() } })
    expect(await f.runAs(ADA, 'search_console.bing_sites')).toEqual({
      sites: [
        { siteUrl: 'https://half.de/', verified: false, added: false },
        { siteUrl: 'https://k.de/', verified: true, added: false },
      ],
    })
    expect(f.bingKeysTried).toEqual(['good-key', 'good-key'])
  })

  it('add_property engine bing: only a verified site the key sees; one site URL for one engine', async () => {
    const f = await fixture({ properties: 1, bingSites: [...BING_SITES, { siteUrl: 'sc-domain:k.de', verified: true }] })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://k.de/' })).rejects.toMatchObject({ code: 'not_configured' })
    await f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'good-key' })
    expect(await f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://k.de/' })).toEqual({
      engine: 'bing',
      siteUrl: 'https://k.de/',
      queryDimensions: { country: false, device: false },
      sync: 'queued',
    })
    expect((await f.store.properties()).find((p) => p.engine === 'bing')).toMatchObject({ siteUrl: 'https://k.de/', connectionId: 'bing:u-ada' })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://half.de/' })).rejects.toMatchObject({ code: 'permission_denied' })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://none.de/' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://k.de/' })).rejects.toMatchObject({ code: 'data_conflict' })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'sc-domain:k.de' })).rejects.toMatchObject({
      code: 'data_conflict',
      message: expect.stringContaining('already added for google'),
    })
    await expect(f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://half.de/', country: true })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('status, reads and sync_now carry the engine; engine picks the property; more than one left is refused naming them', async () => {
    const f = await fixture({ properties: 1, bingSites: BING_SITES })
    await f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'good-key' })
    await f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://k.de/' })
    const status = (await f.run('search_console.status')) as { properties: Array<{ engine: string; connected: boolean; account: string | null }> }
    expect(status.properties.find((p) => p.engine === 'bing')).toMatchObject({ connected: true, account: null })

    const err = await f.run('search_console.top_pages', {}).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'invalid_input' })
    expect((err as Error).message).toContain('https://k.de/ (bing)')
    expect((err as Error).message).toContain('sc-domain:k.de (google)')
    expect(await f.run('search_console.top_pages', { engine: 'bing' })).toMatchObject({ engine: 'bing', siteUrl: 'https://k.de/', pages: [] })
    expect(await f.run('search_console.top_queries', { engine: 'google' })).toMatchObject({ engine: 'google', siteUrl: 'sc-domain:k.de' })
    expect(await f.run('search_console.changes', { siteUrl: 'https://k.de/' })).toMatchObject({ engine: 'bing' })
    await expect(f.run('search_console.top_pages', { siteUrl: 'https://k.de/', engine: 'google' })).rejects.toMatchObject({ code: 'invalid_input' })

    expect(await f.run('search_console.sync_now', { engine: 'bing' })).toEqual({ results: [{ engine: 'bing', siteUrl: 'https://k.de/', status: 'queued' }] })
  })

  it('bing_disconnect: deletes the sealed key, names the Bing properties that stop syncing, keeps the numbers; Google untouched', async () => {
    const f = await fixture({ properties: 1, bingSites: BING_SITES })
    await f.runAs(ADA, 'search_console.bing_connect', { apiKey: 'good-key' })
    await f.runAs(ADA, 'search_console.add_property', { engine: 'bing', siteUrl: 'https://k.de/' })
    const bingId = (await f.store.properties()).find((p) => p.engine === 'bing')!.id
    await seed(f.store, bingId)
    expect(await f.runAs(ADA, 'search_console.bing_disconnect')).toEqual({ disconnected: true, properties: ['https://k.de/'] })
    expect(await f.runAs(ADA, 'search_console.bing_disconnect')).toEqual({ disconnected: false, properties: ['https://k.de/'] })
    expect(await f.store.bingConnection()).toBeNull()
    expect((await f.store.pages(bingId)).length).toBe(2)
    // The Google disconnect names only Google properties.
    f.google.signIn('u-ada', 'ada@k.de')
    expect(await f.runAs(ADA, 'search_console.disconnect')).toEqual({ disconnected: true, properties: ['sc-domain:k.de'] })
  })
})

describe('site inventory tools', () => {
  it('crawl_site asks for a reading; the site tools refuse until the site was read, then list pages with incoming links', async () => {
    const f = await fixture()
    expect(await f.run('search_console.crawl_site')).toEqual({ engine: 'google', siteUrl: 'sc-domain:k.de', status: 'queued' })
    expect(await f.site.dueCrawls(NOW)).toEqual([f.ids[0]])
    await expect(f.run('search_console.site_pages')).rejects.toThrow(/has not been read yet .* A reading is under way/)
    await expect(f.run('search_console.suggest_subpages')).rejects.toThrow(/has not been read yet/)

    await f.site.beginCrawl(f.ids[0], NOW)
    expect(await f.run('search_console.crawl_site')).toMatchObject({ status: 'running' })
    await f.site.finishCrawl(
      f.ids[0],
      [sitePage(A, { inSearch: true, fetchedAt: NOW }), sitePage(B, { canonical: A, fetchedAt: NOW }), sitePage('https://k.de/c', { noindex: true, fetchedAt: NOW })],
      [
        { fromUrl: A, toUrl: B, anchor: 'B', nofollow: false, inChrome: false },
        { fromUrl: B, toUrl: A, anchor: 'Home', nofollow: false, inChrome: true },
        { fromUrl: A, toUrl: A, anchor: 'self', nofollow: false, inChrome: true },
      ],
      NOW,
    )
    const out = (await f.run('search_console.site_pages')) as { readAt: string; pages: Array<{ url: string; page: string; indexable: boolean; linksIn: unknown }> }
    expect(out.readAt).toBe(NOW.toISOString())
    expect(out.pages.map((p) => [p.url, p.page, p.indexable, p.linksIn])).toEqual([
      [A, A, true, { content: 0, chrome: 1 }],
      [B, A, false, { content: 1, chrome: 0 }],
      ['https://k.de/c', 'https://k.de/c', false, { content: 0, chrome: 0 }],
    ])
    expect(((await f.run('search_console.site_pages', { indexableOnly: true })) as { pages: unknown[] }).pages).toHaveLength(1)
    const one = (await f.run('search_console.site_page', { url: A })) as { page: { mainText: string }; linksOut: unknown[]; linksIn: unknown[] }
    expect(one.page.mainText).toBe('Some words here')
    expect(one.linksOut).toHaveLength(2)
    expect(one.linksIn).toEqual([{ fromUrl: B, toUrl: A, anchor: 'Home', nofollow: false, inChrome: true }])
    await expect(f.run('search_console.site_page', { url: 'https://k.de/x' })).rejects.toThrow(/not in the site inventory/)
  })
})

describe('keyword plan tools', () => {
  const tool = (tools: ToolDescriptor[], name: string) => tools.find((t) => t.name === name)!

  it('plan_start queues a plan as the person who asks; the same keyword still under way is that plan; an agent is no person', async () => {
    const f = await fixture()
    const a = (await f.runAs(ADA, 'search_console.plan_start', { keyword: '  Google Workspace Alternative ' })) as { id: string }
    expect(a).toEqual({ id: a.id, status: 'queued', keyword: 'Google Workspace Alternative', engine: 'google', siteUrl: 'sc-domain:k.de' })
    expect(await f.plans.get(a.id)).toMatchObject({ propertyId: f.ids[0], requestedBy: 'u-ada', status: 'queued' })
    expect(await f.runAs(ADA, 'search_console.plan_start', { keyword: 'google  workspace alternative' })).toMatchObject({ id: a.id })
    await f.plans.update(a.id, { status: 'failed', error: 'x' }, NOW)
    expect(await f.runAs(ADA, 'search_console.plan_start', { keyword: 'google workspace alternative' })).not.toMatchObject({ id: a.id })
    await expect(f.runAs(AGENT, 'search_console.plan_start', { keyword: 'x' })).rejects.toMatchObject({ code: 'no_person' })
    await expect(f.runAs(ADA, 'search_console.plan_start', { keyword: '' })).rejects.toThrow()
    const listed = (await f.runAs(ADA, 'search_console.plan_list', {})) as { plans: Array<{ keyword: string; status: string }> }
    expect(listed.plans.map((p) => p.status).sort()).toEqual(['failed', 'queued']) // asked at the same instant: either order
    expect(tool(f.tools, 'search_console.plan_list').outputSchema!.parse(listed)).toEqual(listed)
  })

  it('plan_get: the verdict in both languages, the plan, the change as a line diff per file; Apply and Undo through the Website tools as the caller', async () => {
    const f = await fixture()
    const { id } = (await f.runAs(ADA, 'search_console.plan_start', { keyword: 'google workspace alternative unternehmen' })) as { id: string }
    const plan = gwPlan()
    const after = ALTERNATIVES.replace("{ heading: 'Mail', body: 'Your mail runs on your server.' }", "{ heading: 'Mail', body: 'Your mail runs on your server.' }, { heading: 'For companies', body: 'x' }")
    await f.plans.update(
      id,
      {
        status: 'ready',
        finishedAt: NOW,
        plan,
        verdict: verdictOf(plan),
        change: { app: 'site', repo: 'k/site', branch: 'main', rev: f.website.rev, files: [{ path: ALTERNATIVES_JS, before: ALTERNATIVES, after }], summary: 'Adds a section.', notDone: [] },
      },
      NOW,
    )
    const got = (await f.runAs(ADA, 'search_console.plan_get', { id })) as Record<string, any>
    expect(tool(f.tools, 'search_console.plan_get').outputSchema!.parse(got)).toEqual(got)
    expect(got.verdict.text.en.verdict).toMatch(/^For “google workspace alternative unternehmen” Google shows \/alternativen at position 88/)
    expect(got.verdict.text.de.outlook).toMatch(/Links und Erwähnungen von anderen Websites/)
    expect(got.change.files).toEqual([{ path: ALTERNATIVES_JS, added: 1, removed: 1, hunks: [expect.objectContaining({ oldLines: 7, newLines: 7 })] }])
    expect(got.change).not.toHaveProperty('files.0.before')

    const applied = await f.runAs(ADA, 'search_console.plan_apply', { id })
    expect(tool(f.tools, 'search_console.plan_apply').outputSchema!.parse(applied)).toMatchObject({ status: 'applied', deploy: 'queued' })
    expect(f.website.of('website.app_source_commit').map((c) => c.by)).toEqual(['u-ada'])
    expect((await f.runAs(ADA, 'search_console.plan_get', { id })) as Record<string, unknown>).toMatchObject({ status: 'applied', applied: { by: 'u-ada', deploy: { state: 'queued' } } })
    await expect(f.runAs(ADA, 'search_console.plan_get', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ code: 'data_not_found' })
  })

  it('a ready plan without a change says why, in both languages; Apply refuses it', async () => {
    const f = await fixture()
    const { id } = (await f.runAs(ADA, 'search_console.plan_start', { keyword: 'k' })) as { id: string }
    await f.plans.update(id, { status: 'ready', plan: gwPlan(), verdict: verdictOf(gwPlan()), changeGap: { reason: 'no_app', hosts: ['k.de', 'www.k.de'], apps: [] } }, NOW)
    const got = (await f.runAs(ADA, 'search_console.plan_get', { id })) as { changeGap: { text: { en: string; de: string } } }
    expect(got.changeGap.text.en).toBe('No app in Website → Apps serves k.de, www.k.de, so the module cannot change the site’s source.')
    expect(got.changeGap.text.de).toMatch(/^Keine App unter Website → Apps bedient k.de, www.k.de/)
    await expect(f.runAs(ADA, 'search_console.plan_apply', { id })).rejects.toMatchObject({ code: 'not_configured' })
  })

  it('site_source: the app serving the property, its repo and whether ee may write (with the fix); none says so', async () => {
    const f = await fixture()
    const out = await f.runAs(ADA, 'search_console.site_source', {})
    expect(tool(f.tools, 'search_console.site_source').outputSchema!.parse(out)).toEqual({
      engine: 'google',
      siteUrl: 'sc-domain:k.de',
      hosts: ['k.de', 'www.k.de'],
      app: { name: 'site', repo: 'k/site', branch: 'main' },
      gap: null,
      write: { canWrite: true, reason: null, fixUrl: null },
    })
    f.website.canWrite = { canWrite: false, reason: 'The deploy key may only read.', fixUrl: 'https://github.com/k/site/settings/keys' }
    expect(await f.runAs(ADA, 'search_console.site_source', {})).toMatchObject({ write: { canWrite: false, fixUrl: 'https://github.com/k/site/settings/keys' } })
    expect(f.website.calls.every((c) => c.by === 'u-ada')).toBe(true)
    f.website.apps = []
    expect(await f.runAs(ADA, 'search_console.site_source', {})).toMatchObject({ app: null, write: null, gap: { reason: 'no_app' } })
  })
})
