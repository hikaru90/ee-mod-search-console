import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { bindTestHost } from 'eigen-sdk/official/test-kernel'
import type { WriteInput, Written } from '../keyword-plan/write'
import { InMemorySearchConsoleStore } from '../memory-store'
import { InMemorySiteStore } from '../site/memory-store'
import type { PageDayRow, QueryDayRow } from '../types'
import { applyPlan, planRange, recheckWindows, requestSiteReadings, runDeploys, runPlanJobs, runRechecks, undoPlan, type PlanJobDeps } from './jobs'
import { InMemoryPlanStore } from './memory-store'
import { ALTERNATIVES, ALTERNATIVES_JS, AT, chatDouble, FEATURES, GOOD_EDITS, GW, HUB, sitePages, siteFiles } from './site-fixture'
import { WebsiteDouble } from './website-double'

const KEYWORD = 'google workspace alternative unternehmen'
const MIN = 60_000
const DAY = 24 * 60 * MIN
const BO: ToolContext = { principal: { id: 'u-bo', kind: 'human', roles: ['admin'] }, requestId: 'click' }

const pr = (day: string, page: string, clicks: number, impressions: number, position: number): PageDayRow => ({ day, page, clicks, impressions, position })
const qr = (day: string, page: string, query: string, clicks: number, impressions: number, position: number): QueryDayRow => ({ day, page, query, country: null, device: null, clicks, impressions, position })

/** The keyword plan's writer, faked: exactly the parts its levers ask for. */
function written(i: WriteInput): Written {
  const w: Written = {}
  if (i.levers.includes('title')) Object.assign(w, { title: 'Google Workspace Alternative für Unternehmen', description: 'd'.repeat(60) })
  if (i.levers.includes('content') || i.levers.includes('new_page')) w.sections = [{ heading: 'Für Unternehmen', covers: 'Wie Teams von Google Workspace umziehen.' }]
  if (i.levers.includes('internal_links')) w.links = i.linkFrom.map((p) => ({ fromUrl: p.url, anchor: 'Alternative zu Google Workspace', sentence: 'Die Alternative zu Google Workspace.' }))
  return w
}

async function world(answers: unknown[] = [GOOD_EDITS]) {
  let now = AT
  const store = new InMemorySearchConsoleStore()
  const property = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:k.de', connectionId: 'google:u-ada', queryDimensions: { country: false, device: false } }, AT)
  // Google shows the hub for the keyword at 88; the page that answers it is not shown.
  await store.replaceDay(property.id, '2026-12-01', [pr('2026-12-01', `${HUB}/`, 0, 40, 88)], [qr('2026-12-01', `${HUB}/`, KEYWORD, 0, 40, 88)])
  const site = new InMemorySiteStore()
  const plans = new InMemoryPlanStore()
  const website = new WebsiteDouble({ files: siteFiles() })
  const model = chatDouble(answers)
  const members = new Map<string, string[]>([
    ['u-ada', ['admin']],
    ['u-bo', ['admin']],
  ])
  const enginesFor: string[] = []
  const fits: Record<string, 'answers' | 'partly' | 'off_topic'> = { [GW]: 'answers', [HUB]: 'partly', [FEATURES]: 'off_topic' }
  const d: PlanJobDeps = {
    now: () => now,
    store,
    site,
    plans,
    keywordPlanFor: (ctx) => {
      enginesFor.push(ctx.principal.id)
      return {
        decideFit: async (i) => fits[i.url] ?? 'off_topic',
        decideIntent: async () => 'do' as const,
        decideRedundancy: async () => 'distinct' as const,
        write: async (i) => written(i),
      }
    },
    callTool: website.call,
    siteEditChat: model.chat,
    personCall: async (id) => (members.has(id) ? { principal: { id, kind: 'human', roles: members.get(id)! }, requestId: 'tick' } : null),
  }
  const read = async (at: Date) => {
    await site.requestCrawl(property.id, at)
    await site.beginCrawl(property.id, at)
    await site.finishCrawl(property.id, sitePages(at), [], at)
  }
  return {
    d,
    store,
    site,
    plans,
    website,
    model,
    members,
    enginesFor,
    property,
    read,
    at: () => now,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms)
      return now
    },
    ask: (requestedBy = 'u-ada') => plans.create({ propertyId: property.id, keyword: 'Google Workspace Alternative Unternehmen', requestedBy }, now),
  }
}

/** A world with a ready plan (the site read a minute before it was asked for). */
async function readyPlan() {
  const w = await world()
  await w.read(new Date(AT.getTime() - MIN))
  const p = await w.ask()
  expect(await runPlanJobs(w.d)).toEqual([{ id: p.id, status: 'ready' }])
  return { ...w, id: p.id }
}

beforeEach(() => bindTestHost())

describe('keyword plan jobs: reading the site and working the plan out', () => {
  it('a plan waits for the site to be read, then is worked out as the person who asked and ends ready with the change', async () => {
    const w = await world()
    const p = await w.ask()
    expect(await requestSiteReadings(w.d)).toEqual([w.property.id]) // never read
    expect(await runPlanJobs(w.d)).toEqual([{ id: p.id, status: 'reading_site' }])
    expect((await w.plans.get(p.id))!.status).toBe('reading_site')
    expect(await runPlanJobs(w.d)).toEqual([]) // still waiting; nothing asked twice
    expect(await w.site.dueCrawls(w.at())).toEqual([w.property.id])

    await w.read(w.advance(MIN))
    w.advance(MIN)
    expect(await runPlanJobs(w.d)).toEqual([{ id: p.id, status: 'ready' }])
    const r = (await w.plans.get(p.id))!
    expect(r).toMatchObject({ status: 'ready', error: null, changeGap: null, startedAt: w.at(), finishedAt: w.at() })
    expect(r.plan).toMatchObject({ keyword: KEYWORD, move: 'improve_page', levers: ['content', 'internal_links'], target: { url: GW }, range: planRange(w.at()) })
    expect(r.verdict).toMatchObject({ shown: { url: HUB, position: 88 }, target: GW, outlookBand: 'deep' })
    expect(r.change!.files.map((f) => f.path)).toEqual([ALTERNATIVES_JS])
    expect(r.change!.files[0]!.before).toBe(ALTERNATIVES)
    // Everything as u-ada: Clef and the writer, the Website tools, the site edit's model call.
    expect(w.enginesFor).toEqual(['u-ada'])
    expect(new Set(w.website.calls.map((c) => c.by))).toEqual(new Set(['u-ada']))
    expect(w.model.asked.map((a) => a.by)).toEqual(['u-ada'])
  })

  it('reads the site by itself: never read, a week old; not while it is fresh or a reading is asked for', async () => {
    const w = await world()
    await w.read(AT)
    expect(await requestSiteReadings(w.d)).toEqual([])
    w.advance(6 * DAY)
    expect(await requestSiteReadings(w.d)).toEqual([])
    w.advance(1 * DAY)
    expect(await requestSiteReadings(w.d)).toEqual([w.property.id])
    expect(await requestSiteReadings(w.d)).toEqual([]) // asked already
  })

  it('a plan with a fresh reading is worked out at once; at most two plans per pass', async () => {
    const w = await world([GOOD_EDITS, GOOD_EDITS, GOOD_EDITS])
    await w.read(new Date(AT.getTime() - DAY))
    const a = await w.ask()
    w.advance(1000)
    const b = await w.ask()
    w.advance(1000)
    const c = await w.ask()
    expect((await runPlanJobs(w.d)).map((o) => o.id)).toEqual([a.id, b.id])
    expect((await w.plans.get(c.id))!.status).toBe('queued')
    expect((await runPlanJobs(w.d)).map((o) => o.id)).toEqual([c.id])
  })

  it('a reading that fails after the plan was asked for fails the plan with the reason', async () => {
    const w = await world()
    const p = await w.ask()
    await requestSiteReadings(w.d)
    await w.site.beginCrawl(w.property.id, w.advance(MIN))
    await w.site.failCrawl(w.property.id, 'https://k.de/sitemap.xml: HTTP 500', w.advance(MIN))
    expect(await runPlanJobs(w.d)).toEqual([{ id: p.id, status: 'failed', error: 'Reading the site failed: https://k.de/sitemap.xml: HTTP 500' }])
  })

  it('fails loud: the model’s edits twice unusable, the asker no member any more, planning interrupted', async () => {
    const bad = { ...GOOD_EDITS, edits: [{ path: ALTERNATIVES_JS, find: 'not in the file', replace: 'x' }] }
    const w = await world([bad, bad])
    await w.read(AT)
    const p = await w.ask()
    const [out] = await runPlanJobs(w.d)
    expect(out).toMatchObject({ id: p.id, status: 'failed', error: expect.stringMatching(/^The change to the site's source could not be made: edit 1: its find text does not occur/) })
    expect(await w.plans.get(p.id)).toMatchObject({ status: 'failed', change: null })

    const gone = await w.ask('u-gone')
    expect(await runPlanJobs(w.d)).toEqual([{ id: gone.id, status: 'failed', error: 'u-gone, who asked for this plan, is no member of the company any more.' }])

    const stuck = await w.ask()
    await w.plans.update(stuck.id, { status: 'planning', startedAt: w.at() }, w.at())
    w.advance(31 * MIN)
    await w.read(w.at())
    expect(await runPlanJobs(w.d)).toEqual([{ id: stuck.id, status: 'failed', error: 'Working out the plan was interrupted (the server restarted). Start the plan again.' }])

    const committing = await w.ask()
    await w.plans.update(committing.id, { status: 'applying' }, w.at())
    w.advance(14 * MIN)
    expect((await runPlanJobs(w.d)).filter((o) => o.id === committing.id)).toEqual([])
    w.advance(2 * MIN)
    expect((await runPlanJobs(w.d)).find((o) => o.id === committing.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Committing the change was interrupted/) })
  })

  it('without the Website module, or with no app for the site, the plan is ready without a change and says why', async () => {
    const w = await world()
    await w.read(AT)
    w.website.refuseNext.set('website.app_list', { code: 'module_inactive', message: 'The website module is off.' })
    const p = await w.ask()
    await runPlanJobs(w.d)
    expect(await w.plans.get(p.id)).toMatchObject({ status: 'ready', change: null, changeGap: { reason: 'no_app', hosts: ['k.de', 'www.k.de'] } })
    expect(w.model.asked).toEqual([])
  })
})

describe('keyword plan jobs: Apply, deploy, Undo', () => {
  it('Apply commits the change as the person who clicked, the tick deploys it as them, and the re-check is set', async () => {
    const w = await readyPlan()
    const out = await applyPlan(w.d, BO, w.id)
    expect(out).toEqual({ id: w.id, status: 'applied', commit: w.website.rev, url: `https://github.com/k/site/commit/${w.website.rev}`, deploy: 'queued' })
    const [commit] = w.website.of('website.app_source_commit')
    expect(commit!.by).toBe('u-bo')
    expect(commit!.input.message).toBe(`SEO: ${KEYWORD} — ${GOOD_EDITS.summary}`)
    const r = (await w.plans.get(w.id))!
    expect(commit!.input.changes).toEqual([{ path: ALTERNATIVES_JS, before: ALTERNATIVES, after: r.change!.files[0]!.after }])
    expect(w.website.files.get(ALTERNATIVES_JS)).toBe(r.change!.files[0]!.after)
    expect(r).toMatchObject({ status: 'applied', applied: { by: 'u-bo', app: 'site', deploy: { state: 'queued' } } })

    w.advance(MIN)
    expect(await runDeploys(w.d)).toEqual([{ id: w.id, which: 'applied', state: 'live' }])
    const deploy = w.website.of('website.app_deploy')
    expect(deploy.map((c) => [c.input, c.by])).toEqual([[{ name: 'site' }, 'u-bo']])
    const live = (await w.plans.get(w.id))!
    expect(live.applied!.deploy).toMatchObject({ state: 'live', commit: w.website.rev, startedAt: w.at().toISOString(), endedAt: w.at().toISOString() })
    expect(live.recheckAt).toEqual(new Date(w.at().getTime() + 56 * DAY))
    expect(await runDeploys(w.d)).toEqual([])
    await expect(applyPlan(w.d, BO, w.id)).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('Website refusals pass through unchanged and the plan stays ready: conflict, not_configured with the fix, approval_required', async () => {
    const w = await readyPlan()
    w.website.push(ALTERNATIVES_JS, `${ALTERNATIVES}// someone else\n`)
    await expect(applyPlan(w.d, BO, w.id)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('changed on main since it was read') })
    expect((await w.plans.get(w.id))!.status).toBe('ready')

    const v = await readyPlan()
    v.website.canWrite = { canWrite: false, reason: 'read-only key', fixUrl: 'https://github.com/k/site/settings/keys' }
    await expect(applyPlan(v.d, BO, v.id)).rejects.toMatchObject({ code: 'not_configured', message: expect.stringContaining('https://github.com/k/site/settings/keys') })
    v.website.canWrite = { canWrite: true, reason: null, fixUrl: null }
    v.website.refuseNext.set('website.app_source_commit', { code: 'approval_required', message: 'tool website.app_source_commit requires approval', details: { approvalId: 'ap-1' } })
    await expect(applyPlan(v.d, BO, v.id)).rejects.toMatchObject({ code: 'approval_required', details: { approvalId: 'ap-1' } })
    expect((await v.plans.get(v.id))!.status).toBe('ready')
    // Approved: the same click again goes through.
    expect(await applyPlan(v.d, BO, v.id)).toMatchObject({ status: 'applied' })
    await expect(applyPlan(v.d, { ...BO, principal: { ...BO.principal, kind: 'agent' } }, v.id)).rejects.toMatchObject({ code: 'no_person' })
    await expect(applyPlan(v.d, BO, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'data_not_found' })
  })

  it('a failed deploy is recorded with its reason; Apply again deploys again without a second commit', async () => {
    const w = await readyPlan()
    await applyPlan(w.d, BO, w.id)
    w.website.refuseNext.set('website.app_deploy', { code: 'approval_required', message: 'tool website.app_deploy requires approval' })
    expect(await runDeploys(w.d)).toEqual([{ id: w.id, which: 'applied', state: 'failed', error: 'tool website.app_deploy requires approval' }])
    expect((await w.plans.get(w.id))!.applied!.deploy).toMatchObject({ state: 'failed', code: 'approval_required' })
    await expect(undoPlan(w.d, BO, w.id)).resolves.toMatchObject({ status: 'undone' }) // a failed deploy does not block Undo
    const v = await readyPlan()
    await applyPlan(v.d, BO, v.id)
    v.website.refuseNext.set('website.app_deploy', { code: 'invalid_input', message: 'build failed' })
    await runDeploys(v.d)
    expect(await applyPlan(v.d, BO, v.id)).toMatchObject({ status: 'applied', deploy: 'queued' })
    expect(await runDeploys(v.d)).toEqual([{ id: v.id, which: 'applied', state: 'live' }])
    expect(v.website.of('website.app_source_commit')).toHaveLength(1)
  })

  it('a deploy running past an hour was interrupted', async () => {
    const w = await readyPlan()
    await applyPlan(w.d, BO, w.id)
    await w.plans.claimDeploy(w.id, 'applied', w.at())
    w.advance(61 * MIN)
    expect(await runDeploys(w.d)).toEqual([{ id: w.id, which: 'applied', state: 'failed', error: 'The deploy was interrupted (the server restarted). Deploy again.' }])
  })

  it('Undo waits for the deploy, then commits the reverse change and deploys it; the re-check is off', async () => {
    const w = await readyPlan()
    await applyPlan(w.d, BO, w.id)
    await expect(undoPlan(w.d, BO, w.id)).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/still being deployed/) })
    await runDeploys(w.d)
    const applied = (await w.plans.get(w.id))!
    const out = await undoPlan(w.d, BO, w.id)
    expect(out).toMatchObject({ status: 'undone', deploy: 'queued' })
    const undo = w.website.of('website.app_source_commit')[1]!
    expect(undo.input.message).toBe(`Undo SEO: ${KEYWORD} (reverts ${applied.applied!.commit.slice(0, 7)})`)
    expect(undo.input.changes).toEqual([{ path: ALTERNATIVES_JS, before: applied.change!.files[0]!.after, after: ALTERNATIVES }])
    expect(w.website.files.get(ALTERNATIVES_JS)).toBe(ALTERNATIVES)
    expect(await w.plans.get(w.id)).toMatchObject({ status: 'undone', recheckAt: null, undo: { by: 'u-bo', deploy: { state: 'queued' } } })
    expect(await runDeploys(w.d)).toEqual([{ id: w.id, which: 'undo', state: 'live' }])
    expect((await w.plans.get(w.id))!.recheckAt).toBeNull()
    await expect(undoPlan(w.d, BO, w.id)).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('keyword plan jobs: the re-check', () => {
  it('compares the 28 days before the change went live with the latest 28 settled days, once they no longer touch that day', async () => {
    const w = await readyPlan()
    await applyPlan(w.d, BO, w.id)
    w.advance(5 * MIN)
    await runDeploys(w.d)
    const liveAt = w.at()
    // After: the page that answers the search is shown now.
    await w.store.replaceDay(w.property.id, '2027-01-20', [pr('2027-01-20', GW, 2, 60, 30)], [qr('2027-01-20', GW, KEYWORD, 2, 60, 30), qr('2027-01-20', `${HUB}/`, KEYWORD, 0, 20, 70)])

    w.advance(56 * DAY)
    expect(recheckWindows(liveAt, w.at())).toEqual({ before: { from: '2026-11-16', to: '2026-12-13' }, after: { from: '2027-01-08', to: '2027-02-04' } })
    expect(await runRechecks(w.d)).toEqual([]) // the numbers are not synced through 2027-02-04 yet
    await w.store.replaceDay(w.property.id, '2027-02-04', [], [])
    expect(await runRechecks(w.d)).toEqual([w.id])
    expect((await w.plans.get(w.id))!.recheck).toEqual({
      at: w.at().toISOString(),
      before: { from: '2026-11-16', to: '2026-12-13' },
      after: { from: '2027-01-08', to: '2027-02-04' },
      keyword: { before: { clicks: 0, impressions: 40, ctr: 0, position: 88 }, after: { clicks: 2, impressions: 80, ctr: 2 / 80, position: (30 * 60 + 70 * 20) / 80 } },
      page: { url: GW, before: { clicks: 0, impressions: 0, ctr: null, position: null }, after: { clicks: 2, impressions: 60, ctr: 2 / 60, position: 30 } },
    })
    expect(await runRechecks(w.d)).toEqual([])
  })

  it('no windows while the newest 28 days still reach back to the day it went live', () => {
    expect(recheckWindows(new Date('2026-12-14T10:00:00Z'), new Date('2027-01-13T10:00:00Z'))).toBeNull()
  })
})
