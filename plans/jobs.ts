import { toolErrorCode, toolRefusal, type ChatMessage, type ToolContext } from 'eigen-sdk/official'
import { keywordPlan, type KeywordPlanDeps } from '../keyword-plan/plan'
import { fromSiteInventory, urlKey } from '../keyword-plan/site-read'
import { siteEdit, type SiteEditOutcome } from '../keyword-plan/site-edit'
import { emptySums, addSums, finalize } from '../metrics'
import { CRAWL_STALE_MS, type SiteCrawl, type SiteStore } from '../site/types'
import { addDays, dayIn } from '../sync/days'
import { lastCompleteDay } from '../sync/window'
import { GOOGLE_DAY_TIME_ZONE, REPULL_DAYS, type DayRange, type KeyedSums, type SearchConsoleStore } from '../types'
import {
  APPLYING_STALE_MS,
  DEFAULT_RECHECK_DAYS,
  DEPLOY_STALE_MS,
  DEPLOYS_PER_TICK,
  PLAN_RANGE_DAYS,
  PLANNING_STALE_MS,
  PLANS_PER_TICK,
  RECHECK_WINDOW_DAYS,
  SITE_FRESH_MS,
  type Committed,
  type DeployState,
  type KeywordPlanRecord,
  type PlanPatch,
  type PlanStore,
  type PlanSummary,
  type Recheck,
} from './types'
import { verdictOf } from './verdict'
import { answerOf, deployOut, sourceCommitOut, WEBSITE_TOOLS } from './website'

/**
 * The plan jobs (plans/types.ts): what the module's tick runs in the background and what Apply and
 * Undo do. Everything acts as a person: the tick as the member who asked (their Jev and model costs,
 * their permission on the Website tools), Apply and Undo as the person who clicked.
 */

export type PlanJobDeps = {
  now: () => Date
  store: Pick<SearchConsoleStore, 'properties' | 'property' | 'queryPageSums' | 'querySums' | 'pageSums'>
  site: SiteStore
  plans: PlanStore
  /** The keyword plan's engines as this call: Jev's kinds and the writer (keyword-plan/plan.ts). */
  keywordPlanFor: (ctx: ToolContext) => Omit<KeywordPlanDeps, 'store' | 'site'>
  /** A registry tool as this call (the website.* tools; live.ts: ctx.registry.execute). */
  callTool: (tool: string, input: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>
  /** The site edit's model call as this person (gateway task seo.site_edit, a JSON answer). */
  siteEditChat: (ctx: ToolContext, messages: ChatMessage[]) => Promise<unknown>
  /** A member as a registry caller (their real roles); null when they are no member (any more). */
  personCall: (personId: string) => Promise<ToolContext | null>
}

/** The plan's numbers: the last PLAN_RANGE_DAYS complete days, leaving out the days Google still revises. */
export function planRange(now: Date, days = PLAN_RANGE_DAYS): DayRange {
  const to = addDays(lastCompleteDay(now), -REPULL_DAYS)
  return { from: addDays(to, -(days - 1)), to }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const runningNow = (c: SiteCrawl, now: Date) => c.last?.status === 'running' && now.getTime() - c.last.startedAt.getTime() < CRAWL_STALE_MS
const freshReading = (c: SiteCrawl, now: Date) => c.last?.status === 'ok' && c.last.finishedAt !== null && now.getTime() - c.last.finishedAt.getTime() < SITE_FRESH_MS

// ── reading the site without being asked ─────────────────────────────────────────────────────────

/**
 * Asks for a site reading (the crawl the tick runs next) for every property whose site was never read,
 * whose last reading is a week old, or that a waiting plan needs read (its reading is not fresh and
 * none started since the plan was asked for). Never while one is asked for or running.
 */
export async function requestSiteReadings(d: Pick<PlanJobDeps, 'now' | 'store' | 'site' | 'plans'>): Promise<string[]> {
  const now = d.now()
  const waiting = await d.plans.inStatus(['queued', 'reading_site'])
  const out: string[] = []
  for (const p of await d.store.properties()) {
    const c = await d.site.crawl(p.id)
    if (c.requestedAt !== null || runningNow(c, now)) continue
    const last = c.last
    const lastEnd = last ? (last.finishedAt ?? last.startedAt) : null
    const stale = last === null || lastEnd === null || now.getTime() - lastEnd.getTime() >= SITE_FRESH_MS || last.status === 'running'
    const planWaits = waiting.some((w) => w.propertyId === p.id && (last === null || last.startedAt.getTime() < w.createdAt.getTime())) && !freshReading(c, now)
    if (stale || planWaits) {
      await d.site.requestCrawl(p.id, now)
      out.push(p.id)
    }
  }
  return out
}

// ── working plans out ──────────────────────────────────────────────────────────────────────────────

export type PlanOutcome = { id: string; status: 'ready' | 'failed' | 'reading_site'; error?: string }

/** One plan, from a fresh reading to ready (or failed with the reason). The caller holds it (status planning). */
async function workOut(d: PlanJobDeps, p: PlanSummary): Promise<PlanOutcome> {
  const fail = async (error: string): Promise<PlanOutcome> => {
    await d.plans.update(p.id, { status: 'failed', finishedAt: d.now(), error }, d.now(), ['planning'])
    return { id: p.id, status: 'failed', error }
  }
  const call = await d.personCall(p.requestedBy)
  if (!call) return fail(`${p.requestedBy}, who asked for this plan, is no member of the company any more.`)
  try {
    const property = await d.store.property(p.propertyId)
    if (!property) throw new Error(`no property ${p.propertyId}`)
    const [pages, links] = await Promise.all([d.site.pages(p.propertyId), d.site.links(p.propertyId)])
    const site = fromSiteInventory(pages, links)
    if (!site) throw new Error(`the reading of ${property.siteUrl} has no pages`)
    const plan = await keywordPlan({ store: d.store, ...d.keywordPlanFor(call), site: async () => site }, property, planRange(d.now()), p.keyword)
    const verdict = verdictOf(plan)
    const edit: SiteEditOutcome = await siteEdit(
      {
        call: (tool, input) => d.callTool(tool, input, call),
        chat: (messages) => d.siteEditChat(call, messages),
      },
      { siteUrl: property.siteUrl, plan, pages },
    )
    const done = await d.plans.update(
      p.id,
      { status: 'ready', finishedAt: d.now(), plan, verdict, change: edit.change, changeGap: edit.gap },
      d.now(),
      ['planning'],
    )
    if (!done) throw new Error('the plan left planning while it was worked out')
    return { id: p.id, status: 'ready' }
  } catch (err) {
    return fail(message(err))
  }
}

/**
 * The tick's pass over waiting plans, oldest first: a plan interrupted while planning fails; a plan
 * whose site reading is fresh is worked out (at most PLANS_PER_TICK per pass); a plan whose reading
 * failed after it was asked for fails with that reason; the others wait for the reading (reading_site).
 */
export async function runPlanJobs(d: PlanJobDeps): Promise<PlanOutcome[]> {
  const out: PlanOutcome[] = []
  for (const p of await d.plans.inStatus(['planning'])) {
    if (p.startedAt && d.now().getTime() - p.startedAt.getTime() > PLANNING_STALE_MS) {
      const error = 'Working out the plan was interrupted (the server restarted). Start the plan again.'
      if (await d.plans.update(p.id, { status: 'failed', finishedAt: d.now(), error }, d.now(), ['planning'])) out.push({ id: p.id, status: 'failed', error })
    }
  }
  // A commit (Apply or Undo) whose process ended mid-way: whether it reached the repo is unknown, so the plan says so.
  for (const p of await d.plans.inStatus(['applying'])) {
    if (d.now().getTime() - p.updatedAt.getTime() > APPLYING_STALE_MS) {
      const error = 'Committing the change was interrupted (the server restarted); whether it reached the repository is unknown. Look at the repository’s history, then start a new plan.'
      if (await d.plans.update(p.id, { status: 'failed', finishedAt: d.now(), error }, d.now(), ['applying'])) out.push({ id: p.id, status: 'failed', error })
    }
  }
  let worked = 0
  for (const p of await d.plans.inStatus(['queued', 'reading_site'])) {
    const now = d.now()
    const c = await d.site.crawl(p.propertyId)
    if (freshReading(c, now) && (await d.site.pages(p.propertyId)).length > 0) {
      if (worked >= PLANS_PER_TICK) continue
      const held = await d.plans.update(p.id, { status: 'planning', startedAt: now }, now, ['queued', 'reading_site'])
      if (!held) continue
      worked++
      out.push(await workOut(d, p))
      continue
    }
    const last = c.last
    if (last?.status === 'failed' && last.startedAt.getTime() >= p.createdAt.getTime() && c.requestedAt === null) {
      const error = `Reading the site failed: ${last.error ?? 'no reason given'}`
      if (await d.plans.update(p.id, { status: 'failed', finishedAt: now, error }, now, ['queued', 'reading_site'])) out.push({ id: p.id, status: 'failed', error })
      continue
    }
    if (c.requestedAt === null && !runningNow(c, now)) await d.site.requestCrawl(p.propertyId, now)
    if (p.status === 'queued' && (await d.plans.update(p.id, { status: 'reading_site' }, now, ['queued']))) out.push({ id: p.id, status: 'reading_site' })
  }
  return out
}

// ── Apply and Undo (search_console.plan_apply / plan_undo) ────────────────────────────────────────────

const queued = (at: Date): DeployState => ({ state: 'queued', queuedAt: at.toISOString(), startedAt: null, endedAt: null, commit: null, error: null, code: null })

async function mustPlan(d: Pick<PlanJobDeps, 'plans'>, id: string): Promise<KeywordPlanRecord> {
  const r = await d.plans.get(id)
  if (!r) throw toolRefusal('data_not_found', `There is no keyword plan ${id} (search_console.plan_list lists them).`)
  return r
}

/** The person a click is: Apply and Undo commit in their name (the assistant acting for a person is that person). */
function personOf(ctx: ToolContext): string {
  if (ctx.principal.kind !== 'human') throw toolRefusal('no_person', 'Applying a change to the site is a person’s decision; this principal acts for no one.')
  return ctx.principal.id
}

const commitMessage = (subject: string) => (subject.length <= 200 ? subject : `${subject.slice(0, 199)}…`)

/** The commit a Website answer describes, by this person now, its deploy queued for the tick. */
function committedOf(raw: unknown, by: string, at: Date): Committed {
  const c = answerOf(WEBSITE_TOOLS.sourceCommit, sourceCommitOut, raw)
  return { app: c.app, repo: c.repo, branch: c.branch, parent: c.parent, commit: c.commit, url: c.url, by, at: at.toISOString(), deploy: queued(at) }
}

export type ApplyResult = { id: string; status: KeywordPlanRecord['status']; commit: string; url: string; deploy: DeployState['state'] }

/**
 * Apply: the plan's change committed to the site's repo as the clicking person
 * (website.app_source_commit; its refusals pass through unchanged: conflict, not_configured with the
 * fix, approval_required), then its deploy queued for the tick. A plan whose deploy failed is deployed
 * again (nothing is committed twice).
 */
export async function applyPlan(d: Pick<PlanJobDeps, 'now' | 'plans' | 'callTool'>, ctx: ToolContext, id: string): Promise<ApplyResult> {
  const by = personOf(ctx)
  const r = await mustPlan(d, id)
  if (r.status === 'applied' && r.applied?.deploy.state === 'failed') {
    const again = await d.plans.update(id, { applied: { ...r.applied, deploy: queued(d.now()) } }, d.now(), ['applied'])
    if (!again) throw toolRefusal('data_conflict', 'The plan changed while its deploy was asked for again; reload it.')
    return { id, status: 'applied', commit: r.applied.commit, url: r.applied.url, deploy: 'queued' }
  }
  if (r.status !== 'ready') throw toolRefusal('invalid_input', `This plan is ${r.status.replace('_', ' ')}; only a ready plan is applied.`)
  if (!r.change) throw toolRefusal('not_configured', 'This plan has no change to the site’s source (search_console.plan_get says why); apply its text by hand.')
  const held = await d.plans.update(id, { status: 'applying' }, d.now(), ['ready'])
  if (!held) throw toolRefusal('data_conflict', 'The plan is being applied already.')
  const change = r.change
  let raw: unknown
  try {
    raw = await d.callTool(
      WEBSITE_TOOLS.sourceCommit,
      {
        app: change.app,
        message: commitMessage(`SEO: ${r.plan?.keyword ?? r.keyword} — ${change.summary}`),
        changes: change.files.map((f) => ({ path: f.path, before: f.before, after: f.after })),
      },
      ctx,
    )
  } catch (err) {
    await d.plans.update(id, { status: 'ready' }, d.now(), ['applying'])
    throw err
  }
  const applied = committedOf(raw, by, d.now())
  await d.plans.update(id, { status: 'applied', applied }, d.now(), ['applying'])
  return { id, status: 'applied', commit: applied.commit, url: applied.url, deploy: 'queued' }
}

/** Undo: the reverse change (after → before) committed as the clicking person, its deploy queued. */
export async function undoPlan(d: Pick<PlanJobDeps, 'now' | 'plans' | 'callTool'>, ctx: ToolContext, id: string): Promise<ApplyResult> {
  const by = personOf(ctx)
  const r = await mustPlan(d, id)
  if (r.status === 'undone' && r.undo?.deploy.state === 'failed') {
    const again = await d.plans.update(id, { undo: { ...r.undo, deploy: queued(d.now()) } }, d.now(), ['undone'])
    if (!again) throw toolRefusal('data_conflict', 'The plan changed while its deploy was asked for again; reload it.')
    return { id, status: 'undone', commit: r.undo.commit, url: r.undo.url, deploy: 'queued' }
  }
  if (r.status !== 'applied' || !r.applied || !r.change) throw toolRefusal('invalid_input', `This plan is ${r.status.replace('_', ' ')}; only an applied plan is undone.`)
  if (r.applied.deploy.state === 'queued' || r.applied.deploy.state === 'running')
    throw toolRefusal('invalid_input', 'The change is still being deployed; undo it once the deploy has finished.')
  const held = await d.plans.update(id, { status: 'applying' }, d.now(), ['applied'])
  if (!held) throw toolRefusal('data_conflict', 'The plan is being changed already.')
  const change = r.change
  let raw: unknown
  try {
    raw = await d.callTool(
      WEBSITE_TOOLS.sourceCommit,
      {
        app: change.app,
        message: commitMessage(`Undo SEO: ${r.plan?.keyword ?? r.keyword} (reverts ${r.applied.commit.slice(0, 7)})`),
        changes: change.files.map((f) => ({ path: f.path, before: f.after, after: f.before })),
      },
      ctx,
    )
  } catch (err) {
    await d.plans.update(id, { status: 'applied' }, d.now(), ['applying'])
    throw err
  }
  const undo = committedOf(raw, by, d.now())
  await d.plans.update(id, { status: 'undone', undo, recheckAt: null }, d.now(), ['applying'])
  return { id, status: 'undone', commit: undo.commit, url: undo.url, deploy: 'queued' }
}

// ── deploys ────────────────────────────────────────────────────────────────────────────────────────

const commitPatch = (which: 'applied' | 'undo', c: Committed): PlanPatch => (which === 'applied' ? { applied: c } : { undo: c })

export type DeployOutcome = { id: string; which: 'applied' | 'undo'; state: 'live' | 'failed'; error?: string }

/**
 * Runs the queued deploys of Apply and Undo (website.app_deploy {name: app}, as the person who
 * clicked; it builds the site, health-gated, and takes minutes), at most DEPLOYS_PER_TICK per pass.
 * A deploy running longer than DEPLOY_STALE_MS was interrupted and fails. Live after Apply → the
 * re-check is due recheckAfterDays later.
 */
export async function runDeploys(d: PlanJobDeps): Promise<DeployOutcome[]> {
  const out: DeployOutcome[] = []
  let ran = 0
  for (const s of await d.plans.deploys()) {
    for (const which of ['applied', 'undo'] as const) {
      const c = s[which]
      if (!c) continue
      const now = d.now()
      if (c.deploy.state === 'running' && c.deploy.startedAt && now.getTime() - Date.parse(c.deploy.startedAt) > DEPLOY_STALE_MS) {
        const error = 'The deploy was interrupted (the server restarted). Deploy again.'
        await d.plans.update(s.id, commitPatch(which, { ...c, deploy: { ...c.deploy, state: 'failed', endedAt: now.toISOString(), error } }), now)
        out.push({ id: s.id, which, state: 'failed', error })
        continue
      }
      if (c.deploy.state !== 'queued' || ran >= DEPLOYS_PER_TICK) continue
      if (!(await d.plans.claimDeploy(s.id, which, now))) continue
      ran++
      const started = now.toISOString()
      let deploy: DeployState
      const call = await d.personCall(c.by)
      if (!call) {
        deploy = { ...c.deploy, state: 'failed', startedAt: started, endedAt: d.now().toISOString(), error: `${c.by}, who clicked, is no member of the company any more.`, code: null }
      } else {
        try {
          const live = answerOf(WEBSITE_TOOLS.appDeploy, deployOut, await d.callTool(WEBSITE_TOOLS.appDeploy, { name: c.app }, call))
          deploy = { ...c.deploy, state: 'live', startedAt: started, endedAt: d.now().toISOString(), commit: live.commit, error: null, code: null }
        } catch (err) {
          deploy = { ...c.deploy, state: 'failed', startedAt: started, endedAt: d.now().toISOString(), error: message(err), code: toolErrorCode(err) }
        }
      }
      const latest = await d.plans.get(s.id)
      if (!latest || !latest[which]) throw new Error(`search-console: the plan ${s.id} lost its ${which} commit while deploying`)
      const recheckAt =
        which === 'applied' && deploy.state === 'live' && latest.status === 'applied'
          ? new Date(Date.parse(deploy.endedAt!) + (latest.verdict?.recheckAfterDays ?? DEFAULT_RECHECK_DAYS) * 24 * 60 * 60 * 1000)
          : undefined
      await d.plans.update(s.id, { ...commitPatch(which, { ...latest[which]!, deploy }), ...(recheckAt ? { recheckAt } : {}) }, d.now())
      out.push({ id: s.id, which, state: deploy.state as 'live' | 'failed', ...(deploy.error ? { error: deploy.error } : {}) })
    }
  }
  return out
}

// ── the re-check (numbers only) ──────────────────────────────────────────────────────────────────

const sumOf = (rows: readonly KeyedSums[]) => finalize(rows.reduce((s, r) => addSums(s, r), emptySums()))

/** The re-check's two windows for a change live since `liveAt`: the 28 days before that day, and the latest 28 settled days; null while the latter still reach back to the day it went live. */
export function recheckWindows(liveAt: Date, now: Date): { before: DayRange; after: DayRange } | null {
  const liveDay = dayIn(liveAt, GOOGLE_DAY_TIME_ZONE)
  const to = addDays(lastCompleteDay(now), -REPULL_DAYS)
  const after = { from: addDays(to, -(RECHECK_WINDOW_DAYS - 1)), to }
  if (after.from <= liveDay) return null
  return { before: { from: addDays(liveDay, -RECHECK_WINDOW_DAYS), to: addDays(liveDay, -1) }, after }
}

/**
 * Re-checks every applied plan that is due: the keyword's clicks, impressions, CTR and position in
 * the 28 days before the change went live and in the latest 28 settled days, across the site and on
 * the improved page. Waits while the newest window still touches the day it went live or the numbers
 * are not synced that far.
 */
export async function runRechecks(d: Pick<PlanJobDeps, 'now' | 'store' | 'plans'>): Promise<string[]> {
  const out: string[] = []
  for (const s of await d.plans.rechecksDue(d.now())) {
    const liveAt = s.applied?.deploy.state === 'live' && s.applied.deploy.endedAt ? new Date(s.applied.deploy.endedAt) : null
    if (!liveAt || !s.verdict) continue
    const w = recheckWindows(liveAt, d.now())
    if (!w) continue
    const property = await d.store.property(s.propertyId)
    if (!property || property.syncedThrough === null || property.syncedThrough < w.after.to) continue
    const [b, a] = await Promise.all([d.store.queryPageSums(s.propertyId, w.before, s.verdict.keyword), d.store.queryPageSums(s.propertyId, w.after, s.verdict.keyword)])
    const target = s.verdict.target
    const onTarget = (rows: KeyedSums[]) => rows.filter((r) => urlKey(r.key) === target)
    const recheck: Recheck = {
      at: d.now().toISOString(),
      before: w.before,
      after: w.after,
      keyword: { before: sumOf(b), after: sumOf(a) },
      page: target ? { url: target, before: sumOf(onTarget(b)), after: sumOf(onTarget(a)) } : null,
    }
    if (await d.plans.update(s.id, { recheck }, d.now(), ['applied'])) out.push(s.id)
  }
  return out
}
