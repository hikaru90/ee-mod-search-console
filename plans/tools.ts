import { z } from 'zod'
import { toolRefusal, type Locale, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { normalizeKeyword } from '../keyword-plan/plan'
import { propertyOf } from '../properties'
import { keywordPlanOutput, metricsSchema, rangeSchema } from '../schemas'
import type { SearchConsoleDeps } from '../tools'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_ENGINES, type SearchConsoleProperty } from '../types'
import { lineDiff } from './diff'
import { applyPlan, undoPlan } from './jobs'
import { planMessages } from './messages'
import { CHANGE_GAPS, DEPLOY_STATES, PENDING_STATUSES, PLAN_STATUSES, type ChangeGap, type KeywordPlanRecord, type PlanSummary } from './types'
import { verdictText, type Verdict } from './verdict'
import { answerOf, hostsOf, siteAppFor, WEBSITE_TOOLS, writeCheckOut } from './website'

/**
 * The keyword plans' registry tools (plans/types.ts): the SEO page's "Plan for a keyword" box and the
 * plan page are clients of exactly these, so the CLI, MCP and the agent can do the same. Admin only,
 * as search_console.keyword_plan (each plan costs decisions and model calls; Apply changes the site).
 */

const ADMIN = { roles: ['admin'] }
const LOCALES: readonly Locale[] = ['en', 'de']

const siteUrlInput = z.string().min(1).optional().describe('The search property (e.g. sc-domain:example.com). Needed only when more than one is added.')
const engineInput = z.enum(SEARCH_ENGINES).optional().describe('google or bing. Needed only when the siteUrl (or no siteUrl) leaves more than one property.')
const idInput = z.object({ id: z.string().uuid().describe('The plan’s id (search_console.plan_list).') }).strict()

const planStartInput = z
  .object({
    keyword: z.string().trim().min(1).max(200).describe('The search term to rank better for, as people type it into Google.'),
    siteUrl: siteUrlInput,
    engine: engineInput,
  })
  .strict()
const planListInput = z.object({ siteUrl: siteUrlInput, engine: engineInput, limit: z.number().int().min(1).max(100).default(20) }).strict()

const statusOut = z.enum(PLAN_STATUSES)
const texts = z.object({ en: z.string(), de: z.string() })
const deployOut = z.object({
  state: z.enum(DEPLOY_STATES),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  commit: z.string().nullable(),
  error: z.string().nullable(),
  code: z.string().nullable(),
})
const committedOut = z.object({
  app: z.string(),
  repo: z.string(),
  branch: z.string(),
  parent: z.string(),
  commit: z.string(),
  url: z.string(),
  by: z.string(),
  at: z.string(),
  deploy: deployOut,
})
const verdictOut = z.object({
  keyword: z.string(),
  move: z.enum(['improve_page', 'add_section', 'new_page', 'not_worth_it']),
  reason: z.enum(['other_website', 'already_top']).nullable(),
  levers: z.array(z.enum(['title', 'content', 'internal_links', 'consolidate', 'new_page'])),
  shown: z.object({ url: z.string(), position: z.number().nullable(), clicks: z.number(), impressions: z.number() }).nullable(),
  target: z.string().nullable(),
  newPage: z.object({ parent: z.string().nullable(), title: z.string().nullable() }).nullable(),
  outlookBand: z.enum(['top3', 'page1', 'page2', 'deep', 'absent']),
  links: z.number(),
  recheckAfterDays: z.number(),
  /** The verdict sentence and the outlook, in every language the app speaks. */
  text: z.object({ en: z.object({ verdict: z.string(), outlook: z.string() }), de: z.object({ verdict: z.string(), outlook: z.string() }) }),
})
const hunkOut = z.object({
  oldStart: z.number(),
  oldLines: z.number(),
  newStart: z.number(),
  newLines: z.number(),
  lines: z.array(z.object({ op: z.enum([' ', '-', '+']), text: z.string() })),
})
const changeOut = z.object({
  app: z.string(),
  repo: z.string(),
  branch: z.string(),
  rev: z.string(),
  summary: z.string(),
  notDone: z.array(z.string()),
  /** Per file the line diff (3 lines of context); the files themselves: website.app_source_read. */
  files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number(), hunks: z.array(hunkOut) })),
})
const gapOut = z.object({ reason: z.enum(CHANGE_GAPS), hosts: z.array(z.string()), apps: z.array(z.string()), text: texts })
const recheckOut = z.object({
  at: z.string(),
  before: rangeSchema,
  after: rangeSchema,
  keyword: z.object({ before: metricsSchema, after: metricsSchema }),
  page: z.object({ url: z.string(), before: metricsSchema, after: metricsSchema }).nullable(),
})
const summaryFields = {
  id: z.string(),
  keyword: z.string(),
  status: statusOut,
  requestedBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
  verdict: verdictOut.nullable(),
  hasChange: z.boolean(),
  changeGap: gapOut.nullable(),
  applied: committedOut.nullable(),
  undo: committedOut.nullable(),
  recheckAt: z.string().nullable(),
  recheck: recheckOut.nullable(),
}
const planListOutput = z.object({ engine: z.enum(SEARCH_ENGINES), siteUrl: z.string(), plans: z.array(z.object(summaryFields)) })
const planGetOutput = z.object({
  engine: z.enum(SEARCH_ENGINES),
  siteUrl: z.string(),
  ...summaryFields,
  startedAt: z.string().nullable(),
  plan: keywordPlanOutput.omit({ engine: true, siteUrl: true }).nullable(),
  change: changeOut.nullable(),
})
const applyOutput = z.object({ id: z.string(), status: statusOut, commit: z.string(), url: z.string(), deploy: z.enum(DEPLOY_STATES) })
const siteSourceOutput = z.object({
  engine: z.enum(SEARCH_ENGINES),
  siteUrl: z.string(),
  hosts: z.array(z.string()),
  app: z.object({ name: z.string(), repo: z.string(), branch: z.string() }).nullable(),
  gap: gapOut.nullable(),
  write: z.object({ canWrite: z.boolean(), reason: z.string().nullable(), fixUrl: z.string().nullable() }).nullable(),
})

/** What the pages read (search_console.plan_list / plan_get / site_source answers). */
export type PlanListItem = z.infer<typeof planListOutput>['plans'][number]
export type PlanGet = z.infer<typeof planGetOutput>
export type SiteSource = z.infer<typeof siteSourceOutput>

const iso = (d: Date | null) => (d ? d.toISOString() : null)

export function gapView(g: ChangeGap | null) {
  if (!g) return null
  const text = (locale: Locale) => planMessages.t(`plan_gap_${g.reason}`, locale, { hosts: g.hosts.join(', '), apps: g.apps.join(', ') })
  return { ...g, text: { en: text('en'), de: text('de') } }
}

export function verdictView(v: Verdict | null) {
  if (!v) return null
  const [en, de] = LOCALES.map((l) => verdictText(v, l)) as [ReturnType<typeof verdictText>, ReturnType<typeof verdictText>]
  return { ...v, text: { en, de } }
}

function summaryView(r: PlanSummary | KeywordPlanRecord) {
  return {
    id: r.id,
    keyword: r.keyword,
    status: r.status,
    requestedBy: r.requestedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    finishedAt: iso(r.finishedAt),
    error: r.error,
    verdict: verdictView(r.verdict),
    hasChange: 'hasChange' in r ? r.hasChange : r.change !== null,
    changeGap: gapView(r.changeGap),
    applied: r.applied,
    undo: r.undo,
    recheckAt: iso(r.recheckAt),
    recheck: r.recheck,
  }
}

function planView(r: KeywordPlanRecord, p: SearchConsoleProperty) {
  return {
    engine: p.engine,
    siteUrl: p.siteUrl,
    ...summaryView(r),
    startedAt: iso(r.startedAt),
    plan: r.plan,
    change: r.change
      ? {
          app: r.change.app,
          repo: r.change.repo,
          branch: r.change.branch,
          rev: r.change.rev,
          summary: r.change.summary,
          notDone: r.change.notDone,
          files: r.change.files.map((f) => ({ path: f.path, ...lineDiff(f.before, f.after) })),
        }
      : null,
  }
}

/** The person who asks: the tick acts as them later (their Jev and model costs, their permission on the Website tools). */
function askerOf(ctx: ToolContext): string {
  if (ctx.principal.kind !== 'human') throw toolRefusal('no_person', 'A keyword plan is asked for by a person (the tick acts as them later); this principal acts for no one.')
  return ctx.principal.id
}

async function planOf(d: SearchConsoleDeps, id: string): Promise<{ r: KeywordPlanRecord; p: SearchConsoleProperty }> {
  const r = await d.plans.get(id)
  if (!r) throw toolRefusal('data_not_found', `There is no keyword plan ${id} (search_console.plan_list lists them).`)
  const p = await d.store.property(r.propertyId)
  if (!p) throw new Error(`search-console: the plan ${id} names no property`)
  return { r, p }
}

export function createPlanTools(deps: () => Promise<SearchConsoleDeps>): ToolDescriptor[] {
  return [
    {
      name: 'search_console.plan_start',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Plan for ONE keyword, end to end, in the background (the SEO page’s "Plan for a keyword"): reads the site first when its last reading is missing or older than 7 days (status reading_site), works out the keyword plan as search_console.keyword_plan does (status planning), then writes the finished change to the site’s source: the Website app serving the property’s domain, the files holding the page’s title, heading and description (website.app_source_find/read), exact edits by the model, checked by code. Then status ready (or failed with the reason). Returns the plan’s id at once; follow it with search_console.plan_get, apply it with search_console.plan_apply. A plan for the same keyword still under way is returned instead of a second one. Costs up to ~40 decisions and two model calls, on you.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { keyword?: string }) => `Asked for an SEO plan for “${input.keyword ?? ''}”`,
      inputSchema: planStartInput,
      outputSchema: z.object({ id: z.string(), status: statusOut, keyword: z.string(), engine: z.enum(SEARCH_ENGINES), siteUrl: z.string() }),
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = planStartInput.parse(input)
        const by = askerOf(ctx)
        const d = await deps()
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const keyword = normalizeKeyword(i.keyword)
        const open = (await d.plans.list(p.id, 50)).find((x) => PENDING_STATUSES.includes(x.status) && normalizeKeyword(x.keyword) === keyword)
        const r = open ?? (await d.plans.create({ propertyId: p.id, keyword: i.keyword, requestedBy: by }, d.now()))
        return { id: r.id, status: r.status, keyword: r.keyword, engine: p.engine, siteUrl: p.siteUrl }
      },
    },
    {
      name: 'search_console.plan_list',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'The keyword plans of a property, newest first: keyword, status (queued, reading_site, planning, ready, failed, applying, applied, undone), the verdict and outlook (en + de) once planned, whether there is a change to apply (or why not), the Apply / Undo commits with their deploy state, and the re-check numbers once due.',
      auditClass: 'read',
      inputSchema: planListInput,
      outputSchema: planListOutput,
      permission: ADMIN,
      handler: async (_ctx, input) => {
        const i = planListInput.parse(input)
        const d = await deps()
        const p = await propertyOf(d, i.siteUrl, i.engine)
        return { engine: p.engine, siteUrl: p.siteUrl, plans: (await d.plans.list(p.id, i.limit)).map(summaryView) }
      },
    },
    {
      name: 'search_console.plan_get',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'One keyword plan, all of it: status and error, the verdict (which page Google shows now and where, which page should rank, what the change does) and the honest outlook (en + de), the keyword plan itself (numbers per page, levers, the written title/description/sections/links), the change to the site’s source (app, repo, branch, the commit it was read at, per file the line diff, what the change does not do) or why there is none, the Apply and Undo commits with their deploy state, and the re-check (the keyword’s numbers in the 28 days before the change went live and the latest 28 days).',
      auditClass: 'read',
      inputSchema: idInput,
      outputSchema: planGetOutput,
      permission: ADMIN,
      handler: async (_ctx, input) => {
        const { id } = idInput.parse(input)
        const { r, p } = await planOf(await deps(), id)
        return planView(r, p)
      },
    },
    {
      name: 'search_console.plan_apply',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Apply a ready keyword plan: commits its change to the site’s repository (website.app_source_commit, in your name; refused with conflict when the files changed since the plan read them — start a new plan then; not_configured when eigenEnterprise may not write to the repo, with the fix), then the site is deployed in the background within about a minute (website.app_deploy, as you; follow it with search_console.plan_get). On a plan whose deploy failed it deploys again without committing twice.',
      auditClass: 'external',
      approvalRisk: 'public',
      activity: (_input: unknown, output: unknown) => {
        const o = output as { commit?: string } | undefined
        return o?.commit ? `Applied an SEO plan to the website (${o.commit.slice(0, 7)})` : 'Tried to apply an SEO plan to the website'
      },
      inputSchema: idInput,
      outputSchema: applyOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        const { id } = idInput.parse(input)
        const d = await deps()
        return applyPlan(d, ctx, id)
      },
    },
    {
      name: 'search_console.plan_undo',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Undo an applied keyword plan: commits the reverse change (in your name; refused with conflict when the files changed since) and deploys the site again in the background. Only once the Apply deploy has finished. On a plan whose undo deploy failed it deploys again.',
      auditClass: 'external',
      approvalRisk: 'public',
      activity: (_input: unknown, output: unknown) => {
        const o = output as { commit?: string } | undefined
        return o?.commit ? `Undid an SEO plan on the website (${o.commit.slice(0, 7)})` : 'Tried to undo an SEO plan on the website'
      },
      inputSchema: idInput,
      outputSchema: applyOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        const { id } = idInput.parse(input)
        const d = await deps()
        return undoPlan(d, ctx, id)
      },
    },
    {
      name: 'search_console.site_source',
      module: SEARCH_CONSOLE_MODULE_ID,
      summary:
        'Where a keyword plan’s change would go: the Website app whose domains are the property’s host (sc-domain:k.de → k.de or www.k.de), its repository and branch, and whether eigenEnterprise may write to it (website.app_source_write_check; when not, the reason and the GitHub page that fixes it). No app, or several: says so.',
      auditClass: 'read',
      inputSchema: z.object({ siteUrl: siteUrlInput, engine: engineInput }).strict(),
      outputSchema: siteSourceOutput,
      permission: ADMIN,
      handler: async (ctx, input) => {
        const i = z.object({ siteUrl: siteUrlInput, engine: engineInput }).strict().parse(input)
        const d = await deps()
        const p = await propertyOf(d, i.siteUrl, i.engine)
        const call = (tool: string, x: Record<string, unknown>) => d.callTool(tool, x, ctx)
        const found = await siteAppFor(call, p.siteUrl)
        const hosts = hostsOf(p.siteUrl)
        if (!found.app) return { engine: p.engine, siteUrl: p.siteUrl, hosts, app: null, gap: gapView(found.gap), write: null }
        const w = answerOf(WEBSITE_TOOLS.sourceWriteCheck, writeCheckOut, await call(WEBSITE_TOOLS.sourceWriteCheck, { app: found.app.name }))
        return {
          engine: p.engine,
          siteUrl: p.siteUrl,
          hosts,
          app: found.app,
          gap: null,
          write: { canWrite: w.canWrite, reason: w.reason, fixUrl: w.fixUrl },
        }
      },
    },
  ]
}
