import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { HostedDataForSeoRefusal, type HostedDataForSeo, type HostedDataForSeoAvailability, type HostedDataForSeoCode, type HostedDataForSeoRequest, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { bindTestHost } from 'eigen-sdk/official/test-kernel'
import { InMemorySearchConsoleStore } from '../memory-store'
import { InMemoryPlanStore } from '../plans/memory-store'
import { createDataForSeoClient } from './api'
import { createDfsGateway } from './gateway'
import { createManagedClient, createModeClient } from './managed'
import { InMemoryDfsStore } from './memory-store'
import { runDueDataForSeo } from './schedule'
import { createDataForSeoTools, type DfsDeps } from './tools'
import { DFS_TOOL_NAMES, RANK_ENGINE, type DfsSettings } from './types'

/**
 * DataForSEO in the SEO module, end to end through its registry tools and the tick, against a fake
 * api.dataforseo.com that answers with DataForSEO's documented example answers (fixtures/README.md),
 * reached either with the company's own login (fetch) or through a fake eigenEnterprise Cloud (the host's
 * hostedDataForSeoOf(ctx): available() + send(), markup 1.2, 0.9 EUR per USD). No request leaves the process.
 */

const ADA: ToolContext = { principal: { id: 'u-ada', kind: 'human', roles: ['admin'] }, requestId: 'r' }
const ANNA: ToolContext = { principal: { id: 'u-anna', kind: 'human', roles: ['member'] }, requestId: 'r' }

const fixture = (name: string): Record<string, unknown> => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Record<string, unknown>
const envelope = (cost: number, result: unknown[], data: Record<string, unknown> = {}) => ({
  version: '0.1.20251215',
  status_code: 20000,
  status_message: 'Ok.',
  time: '0.5 sec.',
  cost,
  tasks_count: 1,
  tasks_error: 0,
  tasks: [{ id: '12150000-0000-0000-0000-000000000001', status_code: 20000, status_message: 'Ok.', time: '0.4 sec.', cost, result_count: result.length, path: [], data, result }],
})
const month = (year: number, m: number, v: number) => ({ year, month: m, search_volume: v })
/** A Labs keyword_ideas item, as docs.dataforseo.com lists its fields. */
const idea = (keyword: string, volume: number, difficulty: number, intent: string) => ({
  se_type: 'google',
  keyword,
  location_code: 2276,
  language_code: 'de',
  keyword_info: { se_type: 'google', last_updated_time: '2026-12-01', competition: 0.2, competition_level: 'LOW', cpc: 2.5, search_volume: volume, monthly_searches: [month(2026, 10, volume - 100), month(2026, 11, volume)] },
  keyword_properties: { se_type: 'google', core_keyword: null, keyword_difficulty: difficulty },
  search_intent_info: { se_type: 'google', main_intent: intent, foreign_intent: null },
})

type Sent = { method: string; path: string; body: unknown; auth: string }

const MARKUP = 1.2
const USD_TO_EUR = 0.9
const OFFER: HostedDataForSeoAvailability = { ok: true, markup: MARKUP, usdToEur: USD_TO_EUR }

function setup(
  opts: {
    ideas?: unknown[]
    badLogin?: boolean
    /** What the Cloud says about eigenEnterprise's data account (default: available at 1.2 × 0.9). */
    offer?: HostedDataForSeoAvailability
    /** The Cloud refuses every send with this code. */
    refuse?: HostedDataForSeoCode
    /** The Cloud passes this envelope on instead of the fake DataForSEO's answer. */
    envelope?: unknown
  } = {},
) {
  let now = new Date('2026-12-15T10:00:00Z')
  const sent: Sent[] = []
  const taskId = (seed: string) => {
    const h = createHash('sha256').update(seed).digest('hex')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
  }
  const posted: string[] = []
  const answer = (path: string, body: unknown): unknown => {
    if (path === '/v3/appendix/user_data')
      return opts.badLogin
        ? { version: '0.1', status_code: 40100, status_message: 'You are not authorized to access this resource.', time: '0 sec.', cost: 0, tasks_count: 0, tasks_error: 0, tasks: null }
        : envelope(0, [{ login: 'ops@k.de', timezone: 'UTC', money: { total: 50, balance: 42.5, limits: {} } }])
    if (path === '/v3/dataforseo_labs/google/keyword_ideas/live')
      return envelope(0.0222, [{ se_type: 'google', seed_keywords: (body as [{ keywords: string[] }])[0].keywords, location_code: 2276, language_code: 'de', total_count: 2, items_count: 2, items: opts.ideas ?? [idea('team chat', 2400, 41, 'commercial'), idea('team chat app', 880, 35, 'transactional')] }])
    if (path === '/v3/keywords_data/google_ads/search_volume/live') {
      const asked = (body as [{ keywords: string[] }])[0].keywords
      const template = (fixture('keywords_data_google_ads_search_volume_live').tasks as [{ result: Record<string, unknown>[] }])[0].result[0]!
      return envelope(0.075, asked.map((k) => ({ ...template, keyword: k, location_code: 2276, language_code: 'de' })))
    }
    if (path === '/v3/dataforseo_labs/google/bulk_keyword_difficulty/live') {
      const asked = (body as [{ keywords: string[] }])[0].keywords
      return envelope(0.0103, [{ se_type: 'google', location_code: 2276, language_code: 'de', total_count: asked.length, items_count: asked.length, items: asked.map((k) => ({ se_type: 'google', keyword: k, keyword_difficulty: 12 })) }])
    }
    if (path === '/v3/serp/google/organic/task_post') {
      const env = fixture('serp_google_organic_task_post') as { tasks: Record<string, unknown>[] } & Record<string, unknown>
      const tasks = (body as Record<string, unknown>[]).map((p) => {
        const id = taskId(JSON.stringify(p))
        posted.push(id)
        return { ...env.tasks[0]!, id, data: { ...(env.tasks[0]!.data as object), ...p } }
      })
      return { ...env, tasks_count: tasks.length, tasks }
    }
    if (path === '/v3/serp/google/organic/tasks_ready') {
      const env = fixture('serp_google_organic_tasks_ready') as { tasks: Record<string, unknown>[] } & Record<string, unknown>
      const t = env.tasks[0]!
      return { ...env, tasks: [{ ...t, result: posted.map((id) => ({ ...(t.result as Record<string, unknown>[])[0], id })) }] }
    }
    if (path.startsWith('/v3/serp/google/organic/task_get/regular/')) return fixture('serp_google_organic_task_get_regular')
    throw new Error(`the fake DataForSEO has no ${path}`)
  }
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.host !== 'api.dataforseo.com' || url.protocol !== 'https:') throw new Error(`a request left for ${url}`)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    sent.push({ method: init?.method ?? 'GET', path: url.pathname, body, auth: (init?.headers as Record<string, string>).Authorization })
    const a = answer(url.pathname, body) as { status_code: number }
    return new Response(JSON.stringify(a), { status: a.status_code === 40100 ? 401 : 200 })
  }
  /** What reached the fake Cloud (managed mode). */
  const cloud: HostedDataForSeoRequest[] = []
  const hosted: HostedDataForSeo = {
    available: async () => opts.offer ?? OFFER,
    send: async (req) => {
      cloud.push(req)
      if (opts.refuse) throw new HostedDataForSeoRefusal(opts.refuse, `the Cloud refused: ${opts.refuse}`)
      const envelope = opts.envelope ?? answer(req.path, req.body)
      const costUsd = (envelope as { cost: number }).cost
      return { status: 200, envelope, costUsd, chargedEur: Math.round(costUsd * MARKUP * USD_TO_EUR * 1e6) / 1e6 }
    },
  }
  const dfs = new InMemoryDfsStore()
  const search = new InMemorySearchConsoleStore()
  const plans = new InMemoryPlanStore()
  const clock = () => now
  const client = createModeClient({
    store: dfs,
    own: () => createDataForSeoClient(async () => ({ login: 'ops@k.de', password: 'pw' }), fakeFetch),
    managed: () => createManagedClient(() => hosted),
  })
  const deps: DfsDeps = {
    now: clock,
    dfs,
    gateway: createDfsGateway({ client, store: dfs, now: clock }),
    hosted: () => hosted,
    clientWith: (c) => createDataForSeoClient(() => c, fakeFetch),
    sealCredentials: async (c) => `sealed(${c.login})`,
    search,
    plans,
  }
  const tools = createDataForSeoTools(async () => deps)
  const run = (ctx: ToolContext, name: string, input: unknown = {}) => (tools.find((t) => t.name === name) as ToolDescriptor).handler(ctx, input)
  const ready = async (over: Partial<DfsSettings> = {}) => {
    await dfs.setConnection({ mode: 'own', login: 'ops@k.de', credentialsSealed: 'sealed(ops@k.de)', connectedBy: 'u-ada', connectedAt: now })
    await dfs.saveSettings({ ...(await dfs.settings()), monthlyLimitUsd: 20, locationCode: 2276, languageCode: 'de', ...over })
  }
  /** eigenEnterprise's data account, a €10 limit, Germany / German. */
  const readyManaged = async (over: Partial<DfsSettings> = {}) => {
    await dfs.setConnection({ mode: 'managed', connectedBy: 'u-ada', connectedAt: now })
    await dfs.saveSettings({ ...(await dfs.settings()), monthlyLimitEur: 10, locationCode: 2276, languageCode: 'de', ...over })
  }
  return {
    dfs,
    search,
    plans,
    sent,
    cloud,
    run,
    tools,
    ready,
    readyManaged,
    deps,
    setNow: (iso: string) => (now = new Date(iso)),
    paths: () => sent.map((s) => s.path),
    cloudPaths: () => cloud.map((r) => r.path),
  }
}

beforeEach(() => bindTestHost())

describe('DataForSEO tools', () => {
  it('are exactly DFS_TOOL_NAMES; reads are for members, everything else is admin-only', () => {
    const { tools } = setup()
    expect(tools.map((t) => t.name)).toEqual([...DFS_TOOL_NAMES])
    for (const t of tools) expect(t.permission.roles).toEqual(t.auditClass === 'read' ? ['admin', 'member'] : ['admin'])
    for (const t of tools.filter((x) => x.auditClass !== 'read')) {
      expect(t.approvalRisk, t.name).toBeDefined()
      expect(t.activity, t.name).toBeDefined()
    }
  })

  it('connect checks the login with DataForSEO (free) before sealing it; a refused login is stored nowhere', async () => {
    const ok = setup()
    expect(await ok.run(ADA, 'search_console.dataforseo_connect', { login: 'ops@k.de', password: 'pw' })).toEqual({ connected: true, login: 'ops@k.de', balanceUsd: 42.5 })
    expect(ok.sent[0]).toMatchObject({ method: 'GET', path: '/v3/appendix/user_data', auth: `Basic ${Buffer.from('ops@k.de:pw').toString('base64')}` })
    expect(await ok.dfs.connection()).toMatchObject({ mode: 'own', login: 'ops@k.de', credentialsSealed: 'sealed(ops@k.de)', connectedBy: 'u-ada' })
    expect(await ok.dfs.spendSince(new Date(0))).toEqual({ costUsd: 0, ownUsd: 0, chargedEur: 0 })

    const bad = setup({ badLogin: true })
    await expect(bad.run(ADA, 'search_console.dataforseo_connect', { login: 'ops@k.de', password: 'wrong' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await bad.dfs.connection()).toBeNull()
  })

  it('status says what is missing; members read it, the login is never in it', async () => {
    const t = setup()
    expect(await t.run(ANNA, 'search_console.dataforseo_status')).toMatchObject({ connected: false, mode: null, missing: ['connection', 'monthly_limit', 'place'], monthToDateUsd: 0 })
    await t.ready({ trackRanks: true })
    const s = await t.run(ANNA, 'search_console.dataforseo_status')
    expect(s).toMatchObject({ connected: true, mode: 'own', login: 'ops@k.de', missing: ['target_domain'] })
    expect(JSON.stringify(s)).not.toContain('sealed')
  })

  it('research sends nothing without a login or a monthly limit', async () => {
    const t = setup()
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toMatchObject({ code: 'not_configured' })
    await t.dfs.setConnection({ mode: 'own', login: 'ops@k.de', credentialsSealed: 's', connectedBy: 'u-ada', connectedAt: new Date() })
    await t.dfs.saveSettings({ ...(await t.dfs.settings()), locationCode: 2276, languageCode: 'de' })
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toMatchObject({ code: 'not_configured' })
    expect(t.sent).toEqual([])
  })

  it('research: ideas with volume, months, difficulty and intent; a seed missing from the ideas gets Google Ads volume and Labs difficulty; the same research this month is not paid again', async () => {
    const t = setup()
    await t.ready()
    const out = (await t.run(ADA, 'search_console.keyword_research', { seeds: ['Team  Chat', 'slack alternative'] })) as {
      research: { id: number; seeds: string[]; found: number; costUsd: number }
      keywords: Array<{ keyword: string; status: string; searchVolume: number | null; keywordDifficulty: number | null; mainIntent: string | null; competition: string | null; months: unknown[]; google: unknown }>
    }
    expect(t.paths()).toEqual([
      '/v3/dataforseo_labs/google/keyword_ideas/live',
      '/v3/keywords_data/google_ads/search_volume/live',
      '/v3/dataforseo_labs/google/bulk_keyword_difficulty/live',
    ])
    expect(t.sent[0]!.body).toEqual([{ location_code: 2276, language_code: 'de', keywords: ['team chat', 'slack alternative'], limit: 100, order_by: ['keyword_info.search_volume,desc'] }])
    expect(t.sent[1]!.body).toEqual([{ location_code: 2276, language_code: 'de', keywords: ['slack alternative'] }])
    expect(out.research).toMatchObject({ seeds: ['team chat', 'slack alternative'], found: 3, costUsd: 0.1075, chargedEur: 0 })
    expect(out.keywords.map((k) => [k.keyword, k.status, k.searchVolume, k.keywordDifficulty, k.mainIntent])).toEqual([
      ['team chat', 'idea', 2400, 41, 'commercial'],
      ['slack alternative', 'idea', 2900, 12, null],
      ['team chat app', 'idea', 880, 35, 'transactional'],
    ])
    expect(out.keywords[0]).toMatchObject({ competition: 'LOW', months: [{ year: 2026, month: 10, searchVolume: 2300 }, { year: 2026, month: 11, searchVolume: 2400 }], google: null })

    await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat', 'slack alternative'] })
    expect(t.sent).toHaveLength(3)
    expect((await t.dfs.spendSince(new Date('2026-12-01T00:00:00Z'))).ownUsd).toBeCloseTo(0.1075)
    expect(t.cloud).toEqual([])
  })

  it('a decision survives the next research; decide refuses unknown ids', async () => {
    const t = setup()
    await t.ready()
    const out = (await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })) as { keywords: Array<{ id: number; keyword: string }> }
    const chat = out.keywords.find((k) => k.keyword === 'team chat')!
    await t.run(ADA, 'search_console.keywords_decide', { ids: [chat.id], status: 'target' })
    t.setNow('2027-01-03T10:00:00Z')
    await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })
    expect((await t.dfs.keywords({ status: 'target' })).map((k) => k.keyword)).toEqual(['team chat'])
    await expect(t.run(ADA, 'search_console.keywords_decide', { ids: [chat.id, 424242], status: 'dismissed' })).rejects.toMatchObject({ code: 'data_not_found' })
  })

  it('keywords shows what Search Console reports for exactly that query over the last 28 days', async () => {
    const t = setup()
    await t.ready()
    const p = await t.search.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u-ada', queryDimensions: { country: false, device: false } }, new Date())
    await t.search.replaceDay(p.id, '2026-12-10', [], [
      { day: '2026-12-10', page: 'https://k.de/chat', query: 'team chat', country: null, device: null, clicks: 3, impressions: 100, position: 8 },
      { day: '2026-12-10', page: 'https://k.de/', query: 'team chat', country: null, device: null, clicks: 1, impressions: 100, position: 12 },
    ])
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['Team Chat', 'nobody searches this'] })
    const out = (await t.run(ANNA, 'search_console.keywords', { status: 'target' })) as { searchConsole: unknown; keywords: Array<{ keyword: string; google: unknown; metricsAt: unknown }> }
    expect(out.searchConsole).toEqual({ siteUrl: 'sc-domain:k.de', from: '2026-11-17', to: '2026-12-14' })
    expect(out.keywords.find((k) => k.keyword === 'team chat')).toMatchObject({ google: { clicks: 4, impressions: 200, ctr: 0.02, position: 10 }, metricsAt: null })
    expect(out.keywords.find((k) => k.keyword === 'nobody searches this')).toMatchObject({ google: { clicks: 0, impressions: 0, ctr: null, position: null } })
  })

  it('keyword_progress: each target before it became one and since — Search Console, ranks, weeks and its plans', async () => {
    const t = setup()
    await t.ready()
    const p = await t.search.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u-ada', queryDimensions: { country: false, device: false } }, new Date())
    const q = (d: string, clicks: number, impressions: number, position: number) => ({ day: d, page: 'https://k.de/chat', query: 'team chat', country: null, device: null, clicks, impressions, position })
    await t.search.replaceDay(p.id, '2026-11-01', [], [])
    await t.search.replaceDay(p.id, '2026-12-01', [], [q('2026-12-01', 2, 100, 15)])
    await t.search.replaceDay(p.id, '2027-01-05', [], [q('2027-01-05', 6, 120, 5)])
    // Synced, not settled yet (Google still changes the last days): not counted.
    await t.search.replaceDay(p.id, '2027-01-18', [], [q('2027-01-18', 99, 999, 1)])
    await t.search.replaceDay(p.id, '2027-01-19', [], [])

    // Targeted 2026-12-15 (setup's clock); keywords_add again later keeps that day.
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['Team Chat'] })
    const [chat] = await t.dfs.keywords({ status: 'target' })
    await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat app'] })
    const idea = (await t.dfs.keywords({ status: 'idea' }))[0]!
    t.setNow('2026-12-20T10:00:00Z')
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['team chat'] })

    // Ranks DataForSEO checked since.
    for (const [d, position] of [['2026-12-16', 14], ['2027-01-19', 6]] as const) {
      const task = { id: `t-${d}`, keywordId: chat!.id, day: d, engine: RANK_ENGINE, depth: 10 }
      await t.dfs.addSerpTasks([task], new Date())
      await t.dfs.saveRank(task, { position, url: 'https://k.de/chat' }, new Date())
    }
    // A keyword plan for it whose change went live, and one for another keyword.
    const plan = await t.plans.create({ propertyId: p.id, keyword: 'Team  Chat ', requestedBy: 'u-ada' }, new Date('2026-12-20T10:00:00Z'))
    const deploy = { state: 'live' as const, queuedAt: '2026-12-21T09:00:00.000Z', startedAt: '2026-12-21T09:00:00.000Z', endedAt: '2026-12-21T09:05:00.000Z', commit: 'abc', error: null, code: null }
    await t.plans.update(plan.id, { status: 'applied', applied: { app: 'site', repo: 'k/site', branch: 'main', parent: 'p0', commit: 'abc', url: 'https://github.com/k/site/commit/abc', by: 'u-ada', at: '2026-12-21T09:00:00.000Z', deploy } }, new Date())
    await t.plans.create({ propertyId: p.id, keyword: 'video calls', requestedBy: 'u-ada' }, new Date('2026-12-20T10:00:00Z'))

    t.setNow('2027-01-20T20:00:00Z')
    const out = (await t.run(ANNA, 'search_console.keyword_progress')) as { searchConsole: unknown; keywords: Array<Record<string, unknown> & { google: { change: { ctr: number } } }> }
    expect(out.searchConsole).toEqual({ siteUrl: 'sc-domain:k.de', settledThrough: '2027-01-16' })
    expect(out.keywords).toHaveLength(1)
    const k = out.keywords[0]!
    expect(k).toMatchObject({
      id: chat!.id,
      keyword: 'team chat',
      targetedBy: 'u-ada',
      targetedAt: '2026-12-15T10:00:00.000Z',
      targetedDay: '2026-12-15',
      google: {
        before: { from: '2026-11-17', to: '2026-12-14', metrics: { clicks: 2, impressions: 100, ctr: 0.02, position: 15 } },
        now: { from: '2026-12-20', to: '2027-01-16', metrics: { clicks: 6, impressions: 120, ctr: 0.05, position: 5 } },
        change: { clicks: 4, impressions: 20, position: -10 },
        comparableFrom: '2027-01-12',
      },
      rank: { first: { day: '2026-12-16', position: 14 }, latest: { day: '2027-01-19', position: 6 }, best: { day: '2027-01-19', position: 6 } },
      plans: [{ id: plan.id, status: 'applied', createdAt: '2026-12-20T10:00:00.000Z', liveAt: '2026-12-21T09:05:00.000Z' }],
    })
    expect(k.google.change.ctr).toBeCloseTo(0.03)

    // ids narrow it; an id that is no target is refused by name.
    expect(((await t.run(ANNA, 'search_console.keyword_progress', { ids: [chat!.id] })) as { keywords: unknown[] }).keywords).toHaveLength(1)
    await expect(t.run(ANNA, 'search_console.keyword_progress', { ids: [chat!.id, idea.id] })).rejects.toMatchObject({ code: 'data_not_found' })
  })

  it('keyword_progress without a Google property: ranks and weeks, no Search Console part', async () => {
    const t = setup()
    await t.ready()
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['team chat'] })
    const out = (await t.run(ANNA, 'search_console.keyword_progress')) as { searchConsole: unknown; keywords: Array<{ google: unknown; weeks: Array<{ google: unknown }>; rank: unknown }> }
    expect(out.searchConsole).toBeNull()
    expect(out.keywords[0]).toMatchObject({ google: null, rank: { first: null, latest: null, best: null } })
    expect(out.keywords[0]!.weeks.every((w) => w.google === null)).toBe(true)
  })

  it('a paid request is refused once the month reached the limit; answers already stored still come back', async () => {
    const t = setup()
    await t.ready({ monthlyLimitUsd: 0.05 })
    await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })
    await t.dfs.record({ hash: null, endpoint: 'x', response: {}, costUsd: 0.05, chargedEur: null, at: new Date('2026-12-15T09:00:00Z') })
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat app'] })).rejects.toMatchObject({ code: 'permission_denied' })
    const before = t.sent.length
    await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })
    expect(t.sent).toHaveLength(before)
  })

  it('settings_set validates the domain, place pairs and the LLM Responses model', async () => {
    const t = setup()
    await expect(t.run(ADA, 'search_console.dataforseo_settings_set', { targetDomain: 'https://k.de/x' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(t.run(ADA, 'search_console.dataforseo_settings_set', { locationCode: 2276 })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(t.run(ADA, 'search_console.dataforseo_settings_set', { geoEngines: ['chat_gpt_responses'] })).rejects.toMatchObject({ code: 'invalid_input' })
    const out = (await t.run(ADA, 'search_console.dataforseo_settings_set', { monthlyLimitUsd: 20, targetDomain: 'K.de.', locationCode: 2276, languageCode: 'de', rankDepth: 20 })) as { settings: DfsSettings }
    expect(out.settings).toMatchObject({ monthlyLimitUsd: 20, targetDomain: 'k.de', locationCode: 2276, languageCode: 'de', rankDepth: 20, updatedBy: 'u-ada' })
  })
})

describe('DataForSEO tick', () => {
  it('does nothing without a login or a monthly limit', async () => {
    const t = setup()
    await t.dfs.requestJobs(['refresh'])
    expect(await runDueDataForSeo({ store: t.dfs, gateway: t.deps.gateway, now: t.deps.now })).toEqual([])
    expect(t.sent).toEqual([])
  })

  it('refreshes targets added by name, once this month', async () => {
    const t = setup()
    await t.ready()
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['team chat'] })
    const tick = () => runDueDataForSeo({ store: t.dfs, gateway: t.deps.gateway, now: t.deps.now })
    expect((await tick()).map((o) => [o.job, o.ok])).toEqual([['refresh', true]])
    expect((await t.dfs.keywords({ status: 'target' }))[0]).toMatchObject({ keyword: 'team chat', searchVolume: 2900, keywordDifficulty: 12, competition: 'HIGH' })
    expect(await tick()).toEqual([])
    expect(t.paths()).toEqual(['/v3/keywords_data/google_ads/search_volume/live', '/v3/dataforseo_labs/google/bulk_keyword_difficulty/live'])
  })

  it('checks the targets’ ranks daily when switched on, and collects them when DataForSEO has them ready', async () => {
    const t = setup()
    await t.ready({ trackRanks: true, targetDomain: 'expedia.com' })
    const [k] = await t.dfs.upsertKeywords(
      [{ keyword: 'flights to sfo', locationCode: 2276, languageCode: 'de', metrics: { searchVolume: 1, competition: null, cpc: null, keywordDifficulty: null, mainIntent: null, months: [] } }],
      { status: 'target', by: 'u-ada', at: new Date('2026-12-15T09:00:00Z') },
    )
    const tick = () => runDueDataForSeo({ store: t.dfs, gateway: t.deps.gateway, now: t.deps.now })
    expect((await tick()).map((o) => [o.job, o.ok])).toEqual([['ranks', true]])
    expect(t.paths()).toEqual(['/v3/serp/google/organic/task_post'])
    t.setNow('2026-12-15T10:05:00Z')
    expect(await tick()).toEqual([])
    t.setNow('2026-12-15T10:11:00Z')
    expect((await tick()).map((o) => [o.job, o.ok])).toEqual([['collect', true]])
    expect(await t.dfs.rankings({})).toEqual([{ day: '2026-12-15', keywordId: k!.id, keyword: 'flights to sfo', engine: RANK_ENGINE, position: 2, url: 'https://www.expedia.com/lp/flights/jfk/sfo/new-york-to-san-francisco', depth: 10 }])
  })

  it('a failed job waits an hour unless run_now asks again', async () => {
    const t = setup()
    await t.ready({ trackRanks: true })
    await t.dfs.upsertKeywords([{ keyword: 'x', locationCode: 2276, languageCode: 'de', metrics: null }], { status: 'target', by: 'u-ada', at: new Date() })
    const tick = () => runDueDataForSeo({ store: t.dfs, gateway: t.deps.gateway, now: t.deps.now })
    const first = await tick()
    expect(first.find((o) => o.job === 'ranks')).toMatchObject({ ok: false, code: 'not_configured' })
    t.setNow('2026-12-15T10:30:00Z')
    expect((await tick()).map((o) => o.job)).not.toContain('ranks')
    await t.run(ADA, 'search_console.dataforseo_run_now', { jobs: ['ranks'] })
    expect((await tick()).map((o) => o.job)).toContain('ranks')
    expect((await t.dfs.schedule()).requested).toEqual([])
  })
})

describe('DataForSEO on eigenEnterprise’s data account (managed, decision S8)', () => {
  const tick = (t: ReturnType<typeof setup>) => runDueDataForSeo({ store: t.dfs, gateway: t.deps.gateway, now: t.deps.now })

  it('use_managed names the price, asks the Cloud first and refuses with its reason; nothing is stored then', async () => {
    const t = setup({ offer: { ok: false, code: 'not_hosted', reason: 'This server is not on eigenEnterprise’s hosting.' } })
    const tool = t.tools.find((x) => x.name === 'search_console.dataforseo_use_managed')!
    expect(tool.summary).toContain('billed from your credit at DataForSEO’s price + 20%')
    expect(tool.permission.roles).toEqual(['admin'])
    await expect(t.run(ADA, 'search_console.dataforseo_use_managed')).rejects.toMatchObject({
      code: 'not_configured',
      message: 'This server is not on eigenEnterprise’s hosting.',
      details: { reason: 'not_hosted' },
    })
    expect(await t.dfs.connection()).toBeNull()
    expect((await t.dfs.settings()).monthlyLimitEur).toBeNull()
  })

  it('use_managed replaces the own login, offers the €10 limit (or keeps / takes the one given); status shows the mode, no login', async () => {
    const t = setup()
    await t.ready()
    expect(await t.run(ADA, 'search_console.dataforseo_use_managed')).toEqual({ mode: 'managed', markup: MARKUP, usdToEur: USD_TO_EUR, monthlyLimitEur: 10 })
    expect(await t.dfs.connection()).toMatchObject({ mode: 'managed', connectedBy: 'u-ada' })
    expect((await t.dfs.settings()).monthlyLimitUsd).toBe(20)
    expect(await t.run(ADA, 'search_console.dataforseo_use_managed', { monthlyLimitEur: 25 })).toMatchObject({ monthlyLimitEur: 25 })
    expect(await t.run(ADA, 'search_console.dataforseo_use_managed')).toMatchObject({ monthlyLimitEur: 25 })
    const s = await t.run(ANNA, 'search_console.dataforseo_status')
    expect(s).toMatchObject({ connected: true, mode: 'managed', login: null, missing: [], settings: { monthlyLimitEur: 25, monthlyLimitUsd: 20 } })
    // No balance: user_data is never asked in managed mode.
    expect(t.sent).toEqual([])
    expect(t.cloud).toEqual([])
  })

  it('research goes through the Cloud with the same paths and envelope checks; chargedEur is recorded and the spend is in EUR', async () => {
    const t = setup()
    await t.readyManaged()
    const out = (await t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat', 'slack alternative'] })) as { research: { costUsd: number; chargedEur: number }; keywords: unknown[] }
    expect(t.cloudPaths()).toEqual([
      '/v3/dataforseo_labs/google/keyword_ideas/live',
      '/v3/keywords_data/google_ads/search_volume/live',
      '/v3/dataforseo_labs/google/bulk_keyword_difficulty/live',
    ])
    expect(t.cloud[0]).toMatchObject({ method: 'POST', body: [{ location_code: 2276, language_code: 'de', keywords: ['team chat', 'slack alternative'], limit: 100 }] })
    expect(t.sent).toEqual([])
    expect(out.keywords).toHaveLength(3)
    expect(out.research.costUsd).toBeCloseTo(0.1075)
    expect(out.research.chargedEur).toBeCloseTo(0.1075 * MARKUP * USD_TO_EUR)
    const spent = await t.dfs.spendSince(new Date('2026-12-01T00:00:00Z'))
    expect(spent).toMatchObject({ ownUsd: 0 })
    expect(spent.chargedEur).toBeCloseTo(0.1161)
    expect(await t.run(ANNA, 'search_console.dataforseo_status')).toMatchObject({ mode: 'managed', monthToDateUsd: 0, monthToDateEur: 0.1161 })
    const spend = (await t.run(ANNA, 'search_console.dataforseo_spend')) as { mode: string; totalUsd: number; totalEur: number; limitEur: number; byEndpoint: Array<{ mode: string }> }
    expect(spend).toMatchObject({ mode: 'managed', totalUsd: 0, totalEur: 0.1161, limitEur: 10 })
    expect(spend.byEndpoint.every((l) => l.mode === 'managed')).toBe(true)
  })

  it('the EUR limit guards managed mode (the USD limit does not count there); nothing runs without it', async () => {
    const t = setup()
    await t.readyManaged({ monthlyLimitEur: null, monthlyLimitUsd: 20 })
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toMatchObject({ code: 'not_configured', details: { reason: 'spending_limit_unset' } })
    await t.dfs.saveSettings({ ...(await t.dfs.settings()), monthlyLimitEur: 0.05 })
    await t.dfs.record({ hash: null, endpoint: 'x', response: {}, costUsd: 0.04, chargedEur: 0.05, at: new Date('2026-12-15T09:00:00Z') })
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toMatchObject({
      code: 'permission_denied',
      details: { reason: 'spending_limit_reached', mode: 'managed', currency: 'EUR' },
    })
    expect(t.cloud).toEqual([])
    await t.dfs.requestJobs(['refresh'])
    await t.dfs.saveSettings({ ...(await t.dfs.settings()), monthlyLimitEur: null })
    expect(await tick(t)).toEqual([])
  })

  it('a used-up credit: the click is refused with reason out_of_credit; a failed job keeps the reason and waits an hour like any other', async () => {
    const t = setup({ refuse: 'out_of_credit' })
    await t.readyManaged()
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toMatchObject({
      code: 'permission_denied',
      message: 'the Cloud refused: out_of_credit',
      details: { reason: 'out_of_credit', managed: true },
    })
    // Nothing was charged for a refusal: nothing recorded.
    expect(await t.dfs.spendSince(new Date(0))).toEqual({ costUsd: 0, ownUsd: 0, chargedEur: 0 })
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['team chat'] })
    expect((await tick(t)).map((o) => [o.job, o.ok, o.reason])).toEqual([['refresh', false, 'out_of_credit']])
    t.setNow('2026-12-15T10:30:00Z')
    expect(await tick(t)).toEqual([])
    const s = (await t.run(ANNA, 'search_console.dataforseo_status')) as { lastRuns: Record<string, { reason: string | null }> }
    expect(s.lastRuns.refresh!.reason).toBe('out_of_credit')
  })

  it('a managed answer that is not status 20000 is an error, its charge recorded all the same', async () => {
    const t = setup({ envelope: { version: '0.1', status_code: 40501, status_message: 'Invalid Field.', time: '0 sec.', cost: 0.01, tasks_count: 0, tasks_error: 0, tasks: [] } })
    await t.readyManaged()
    await expect(t.run(ADA, 'search_console.keyword_research', { seeds: ['team chat'] })).rejects.toThrow(/40501 Invalid Field/)
    const lines = await t.dfs.spendByEndpoint(new Date(0), null)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ endpoint: 'dataforseo_labs.google.keyword_ideas.live', mode: 'managed', requests: 1, costUsd: 0.01 })
    expect(lines[0]!.chargedEur).toBeCloseTo(0.0108)
  })

  it('disconnect ends managed mode: nothing more is sent, nothing billed', async () => {
    const t = setup()
    await t.readyManaged()
    await t.run(ADA, 'search_console.keywords_add', { keywords: ['team chat'] })
    expect(await t.run(ADA, 'search_console.dataforseo_disconnect')).toEqual({ disconnected: true })
    expect(await t.dfs.connection()).toBeNull()
    expect(await tick(t)).toEqual([])
    expect(t.cloud).toEqual([])
  })

  it('prices: DataForSEO’s USD prices; estimates × markup × rate in EUR managed, in USD own, none unconnected; availability always', async () => {
    const t = setup()
    type Prices = { mode: string | null; managed: { available: boolean }; checked: string; estimates: { currency: string; research100: { ideas: number; most: number }; rankPerTargetMonth: number } | null }
    const none = (await t.run(ANNA, 'search_console.dataforseo_prices')) as Prices
    expect(none).toMatchObject({ mode: null, managed: { available: true, markup: MARKUP, usdToEur: USD_TO_EUR }, checked: '2026-12-15', estimates: null })
    await t.ready()
    const own = (await t.run(ANNA, 'search_console.dataforseo_prices')) as Prices
    expect(own.estimates).toMatchObject({ currency: 'USD' })
    expect(own.estimates!.research100.ideas).toBeCloseTo(0.024)
    expect(own.estimates!.rankPerTargetMonth).toBeCloseTo(0.018)
    await t.readyManaged()
    const managed = (await t.run(ANNA, 'search_console.dataforseo_prices')) as Prices
    expect(managed.estimates).toMatchObject({ currency: 'EUR' })
    expect(managed.estimates!.research100.ideas).toBeCloseTo(0.024 * MARKUP * USD_TO_EUR)
    expect(managed.estimates!.research100.most).toBeGreaterThan(managed.estimates!.research100.ideas)
    // The Cloud is asked, never DataForSEO: prices cost nothing.
    expect(t.sent).toEqual([])
    expect(t.cloud).toEqual([])
  })
})
