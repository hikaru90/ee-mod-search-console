import { error, redirect } from '@sveltejs/kit'
import { readerLocale } from 'eigen-sdk/official'
import { searchConsoleMessages as msg } from '../../../messages'
import type { RegistryCall } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { act, field, member, run, type Engine, type Property, type Status } from '../../../page-server'
import type { PlanListItem } from '../../../plans/tools'
import { SEARCH_CONSOLE_PAGE } from '../../../types'
import { rangeChoiceOf, rangeDays, RangeParamError, type RangeChoice } from '../../../range'
import { lastCompleteDay, oldestKeptDay } from '../../../sync/window'
import type { DayRange } from '../../../types'

/**
 * /m/search-console (SEO): the numbers, like Search Console's Performance report. Google | Bing | Both,
 * a date range (a preset or from–to, in the URL), and the top queries and pages over it; Both puts one
 * site's two engines side by side (never summed). Connecting Google or Bing and adding properties live
 * on /m/search-console/settings. A client of the search_console.* tools only (run as the signed-in
 * member through the kernel registry), so the CLI, MCP and the agent see exactly what this page shows.
 * Admins also get "Plan for a keyword" (search_console.plan_start → the plan's own page) and the
 * property's recent plans (search_console.plan_list).
 */

type View = Engine | 'both'
type Metrics = { clicks: number; impressions: number; ctr: number | null; position: number | null }
type Report = {
  range: DayRange
  queries: Array<Metrics & { query: string }>
  pages: Array<Metrics & { page: string }>
}

const VIEWS: readonly View[] = ['google', 'bing', 'both']
/** Recent keyword plans shown under the box. */
const RECENT_PLANS = 8
/** Rows per table: enough to scroll through, as Search Console's own table. */
const ROWS = 100

/** The site a property is about: `sc-domain:example.com` and `https://www.example.com/` are both example.com (structural URL parsing). */
function hostOf(siteUrl: string): string {
  const host = siteUrl.startsWith('sc-domain:') ? siteUrl.slice('sc-domain:'.length) : new URL(siteUrl).hostname
  return host.toLowerCase().replace(/^www\./, '')
}

async function reportFor(ctx: RegistryCall, p: Property, days: DayRange): Promise<Report> {
  const input = { siteUrl: p.siteUrl, engine: p.engine, from: days.from, to: days.to, limit: ROWS }
  const [q, pg] = await Promise.all([
    run<{ range: DayRange; queries: Report['queries'] }>(ctx, 'search_console.top_queries', input),
    run<{ pages: Report['pages'] }>(ctx, 'search_console.top_pages', input),
  ])
  return { range: q.range, queries: q.queries, pages: pg.pages }
}

async function choiceOf(url: URL, event: { request: Request; locals: unknown }): Promise<RangeChoice> {
  try {
    return rangeChoiceOf(url.searchParams)
  } catch (err) {
    if (err instanceof RangeParamError) error(400, msg.t(err.key, await readerLocale(event), err.params))
    throw err
  }
}

export const load = (async ({ locals, request, url }) => {
  const { ctx, admin } = await member({ request, locals })
  const asked = url.searchParams.get('engine') ?? 'google'
  if (!VIEWS.includes(asked as View)) error(400, msg.t('sc_err_unknown_view', await readerLocale({ request, locals }), { asked }))
  const view = asked as View
  const choice = await choiceOf(url, { request, locals })
  const last = lastCompleteDay(new Date())
  const days = rangeDays(choice, last)
  const status = await run<Status>(ctx, 'search_console.status', {})
  const wanted = url.searchParams.get('site')

  const properties = view === 'both' ? [] : status.properties.filter((p) => p.engine === view)
  let property: Property | null = null
  let report: Report | null = null
  const pairs: Array<{ host: string; google: Property; bing: Property }> = []
  let pair: (typeof pairs)[number] | null = null
  let both: { google: Report; bing: Report } | null = null
  let recentPlans: PlanListItem[] = []

  if (view !== 'both') {
    property = properties.find((p) => p.siteUrl === wanted) ?? properties[0] ?? null
    if (property) report = await reportFor(ctx, property, days)
    if (property && admin)
      recentPlans = (await run<{ plans: PlanListItem[] }>(ctx, 'search_console.plan_list', { siteUrl: property.siteUrl, engine: property.engine, limit: RECENT_PLANS })).plans
  } else {
    // Both: a site with a Google and a Bing property, matched on its host.
    const google = status.properties.filter((p) => p.engine === 'google')
    const bing = status.properties.filter((p) => p.engine === 'bing')
    for (const g of google) {
      const host = hostOf(g.siteUrl)
      const b = bing.find((x) => hostOf(x.siteUrl) === host)
      if (b && !pairs.some((x) => x.host === host)) pairs.push({ host, google: g, bing: b })
    }
    pair = pairs.find((x) => x.host === wanted) ?? pairs[0] ?? null
    if (pair) {
      const [g, b] = await Promise.all([reportFor(ctx, pair.google, days), reportFor(ctx, pair.bing, days)])
      both = { google: g, bing: b }
    }
  }
  return {
    admin,
    view,
    choice,
    days,
    /** The days a custom range can name: what Google keeps (16 months) up to its last complete day. */
    bounds: { min: oldestKeptDay(last), max: last },
    anyProperty: status.properties.length > 0,
    properties,
    property,
    report,
    pairs,
    pair,
    both,
    recentPlans,
  }
}) satisfies PageServerLoad

export const actions = {
  /** search_console.plan_start: the plan runs in the background; its own page follows it. */
  plan: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const input = { keyword: field(form, 'keyword'), siteUrl: field(form, 'siteUrl'), engine: field(form, 'engine') }
    const out = await act<{ id: string }>('plan', 'Starting a keyword plan', 'search_console.plan_start', input, ctx)
    if (out.ok) redirect(303, `${SEARCH_CONSOLE_PAGE}/plans/${encodeURIComponent(out.value.id)}`)
    return out.failure
  },
} satisfies Actions
