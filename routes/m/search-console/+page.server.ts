import { randomUUID } from 'node:crypto'
import { error, fail, redirect } from '@sveltejs/kit'
import { KernelError } from '$lib/kernel/errors'
import type { ToolContext } from '$lib/kernel/types'
import type { Actions, PageServerLoad } from '$lib/module-kit/types'
import { getUserRole, isAdminRole, kernelRolesFor } from '$lib/server/auth/user-role'
import { appKernel } from '$lib/server/boot'
import { errorReport } from '$lib/server/errors/report'

/**
 * /m/search-console (SEO): Google | Bing | Both. Connect Google or paste a Bing key, pick the property,
 * see the last sync, and the last 28 days' top queries and pages; Both puts one site's two engines
 * side by side (never summed). A client of the search_console.* tools only (run as the signed-in member
 * through the kernel registry), so the CLI, MCP and the agent do exactly what this page does.
 */

type Engine = 'google' | 'bing'
type View = Engine | 'both'
type Property = Status['properties'][number]
type Status = {
  google: { configured: boolean; missing: string[] }
  you: { connected: boolean; account: string | null } | null
  bing: { connected: boolean; connectedBy: string | null; connectedAt: string | null }
  properties: Array<{
    engine: Engine
    siteUrl: string
    account: string | null
    connected: boolean
    syncedFrom: string | null
    syncedThrough: string | null
    syncRequested: boolean
    lastSync: { status: 'running' | 'ok' | 'failed'; startedAt: string; finishedAt: string | null; error: string | null } | null
  }>
}
type Metrics = { clicks: number; impressions: number; ctr: number | null; position: number | null }
type BingSites = { sites: Array<{ siteUrl: string; verified: boolean; added: boolean }> }
type Report = {
  range: { from: string; to: string }
  queries: Array<Metrics & { query: string }>
  pages: Array<Metrics & { page: string }>
}
type Sites = { account: string | null; sites: Array<{ siteUrl: string; permissionLevel: string; added: boolean }> }

async function member(locals: App.Locals): Promise<{ ctx: ToolContext; admin: boolean }> {
  if (!locals.user) error(401, 'Sign in to see Search Console.')
  const role = await getUserRole(locals.user.id)
  if (!role) error(403, 'Only a member of this company sees its Search Console.')
  return { ctx: { principal: { id: locals.user.id, kind: 'human', roles: kernelRolesFor(role) }, requestId: randomUUID() }, admin: isAdminRole(role) }
}

async function run<T>(ctx: ToolContext, tool: string, input: Record<string, unknown>): Promise<T> {
  return (await (await appKernel()).registry.execute(tool, input, ctx)) as T
}

type Done<T> = { ok: true; value: T } | { ok: false; failure: ReturnType<typeof refused> }
const refused = (action: string, attempted: string, tool: string, input: Record<string, unknown>, err: KernelError) =>
  fail(400, { action, ...errorReport(err, { attempted, tool, input, plain: () => err.message }) })

/** An action's tool call: a refusal (a KernelError, its message says what to do) is shown; anything else is a crash. */
async function act<T>(action: string, attempted: string, tool: string, input: Record<string, unknown>, ctx: ToolContext): Promise<Done<T>> {
  try {
    return { ok: true, value: await run<T>(ctx, tool, input) }
  } catch (err) {
    if (!(err instanceof KernelError)) throw err
    return { ok: false, failure: refused(action, attempted, tool, input, err) }
  }
}

const field = (form: FormData, name: string): string => {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}

const VIEWS: readonly View[] = ['google', 'bing', 'both']

/** The site a property is about: `sc-domain:example.com` and `https://www.example.com/` are both example.com (structural URL parsing). */
function hostOf(siteUrl: string): string {
  const host = siteUrl.startsWith('sc-domain:') ? siteUrl.slice('sc-domain:'.length) : new URL(siteUrl).hostname
  return host.toLowerCase().replace(/^www\./, '')
}

async function reportFor(ctx: ToolContext, p: Property): Promise<Report> {
  const input = { siteUrl: p.siteUrl, engine: p.engine, days: 28, limit: 25 }
  const [q, pg] = await Promise.all([
    run<{ range: { from: string; to: string }; queries: Array<Metrics & { query: string }> }>(ctx, 'search_console.top_queries', input),
    run<{ pages: Array<Metrics & { page: string }> }>(ctx, 'search_console.top_pages', input),
  ])
  return { range: q.range, queries: q.queries, pages: pg.pages }
}

const listingFailed = (attempted: string, tool: string, err: unknown) =>
  errorReport(err, { attempted, tool, input: {}, plain: (e) => (e instanceof Error ? e.message : String(e)) })

export const load = (async ({ locals, url }) => {
  const { ctx, admin } = await member(locals)
  const asked = url.searchParams.get('engine') ?? 'google'
  if (!VIEWS.includes(asked as View)) error(400, `Unknown view "${asked}": use google, bing or both.`)
  const view = asked as View
  const status = await run<Status>(ctx, 'search_console.status', {})
  const wanted = url.searchParams.get('site')
  const google = status.properties.filter((p) => p.engine === 'google')
  const bing = status.properties.filter((p) => p.engine === 'bing')

  let sites: Sites | null = null
  let sitesError: ReturnType<typeof errorReport> | null = null
  let bingSites: BingSites | null = null
  let bingSitesError: ReturnType<typeof errorReport> | null = null
  let property: Property | null = null
  let report: Report | null = null
  let bingProperty: Property | null = null
  let bingReport: Report | null = null
  const pairs: Array<{ host: string; google: Property; bing: Property }> = []
  let pair: (typeof pairs)[number] | null = null
  let both: { google: Report; bing: Report } | null = null

  if (view === 'google') {
    if (admin && status.you?.connected) {
      try {
        sites = await run<Sites>(ctx, 'search_console.sites', {})
      } catch (err) {
        // Google refused (sign-in revoked, no access): shown on the page with what to do.
        sitesError = listingFailed('Listing the Search Console properties of your Google account', 'search_console.sites', err)
      }
    }
    property = google.find((p) => p.siteUrl === wanted) ?? google[0] ?? null
    if (property) report = await reportFor(ctx, property)
  } else if (view === 'bing') {
    if (admin && status.bing.connected) {
      try {
        bingSites = await run<BingSites>(ctx, 'search_console.bing_sites', {})
      } catch (err) {
        // Bing refused (key revoked or wrong): shown on the page with what to do.
        bingSitesError = listingFailed('Listing the sites of your Bing Webmaster Tools account', 'search_console.bing_sites', err)
      }
    }
    bingProperty = bing.find((p) => p.siteUrl === wanted) ?? bing[0] ?? null
    if (bingProperty) bingReport = await reportFor(ctx, bingProperty)
  } else {
    // Both: a site with a Google and a Bing property, matched on its host.
    for (const g of google) {
      const host = hostOf(g.siteUrl)
      const b = bing.find((x) => hostOf(x.siteUrl) === host)
      if (b && !pairs.some((x) => x.host === host)) pairs.push({ host, google: g, bing: b })
    }
    pair = pairs.find((x) => x.host === wanted) ?? pairs[0] ?? null
    if (pair) {
      const [g, b] = await Promise.all([reportFor(ctx, pair.google), reportFor(ctx, pair.bing)])
      both = { google: g, bing: b }
    }
  }
  return { admin, view, status, sites, sitesError, property, report, bingSites, bingSitesError, bingProperty, bingReport, pairs, pair, both }
}) satisfies PageServerLoad

export const actions = {
  /** search_console.connect: off to Google's sign-in, back here afterwards. */
  connect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act<{ authorizationUrl: string }>('connect', 'Connecting Search Console', 'search_console.connect', {}, ctx)
    if (out.ok) redirect(303, out.value.authorizationUrl)
    return out.failure
  },
  /** search_console.add_property: the picked site; its backfill starts in the background. */
  add: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act<{ siteUrl: string }>('add', 'Adding a search property', 'search_console.add_property', { siteUrl, engine }, ctx)
    if (out.ok) redirect(303, `?engine=${encodeURIComponent(engine)}&site=${encodeURIComponent(out.value.siteUrl)}`)
    return out.failure
  },
  /** search_console.sync_now: asks; the background tick runs it. */
  sync: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act('sync', 'Asking for a search sync', 'search_console.sync_now', { siteUrl, engine }, ctx)
    return out.ok ? { action: 'sync' as const, ok: true as const } : out.failure
  },
  /** search_console.disconnect: the stored Google access goes; the numbers stay. */
  disconnect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act('disconnect', 'Disconnecting Search Console', 'search_console.disconnect', {}, ctx)
    return out.ok ? { action: 'disconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.bing_connect: the pasted Bing Webmaster Tools API key (redacted in any error report). */
  bingConnect: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const apiKey = field(await request.formData(), 'apiKey')
    const out = await act('bingConnect', 'Connecting Bing Webmaster Tools', 'search_console.bing_connect', { apiKey }, ctx)
    if (out.ok) redirect(303, '?engine=bing')
    return out.failure
  },
  /** search_console.bing_disconnect: the stored key goes; the numbers stay. */
  bingDisconnect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act('bingDisconnect', 'Disconnecting Bing Webmaster Tools', 'search_console.bing_disconnect', {}, ctx)
    return out.ok ? { action: 'bingDisconnect' as const, ok: true as const } : out.failure
  },
} satisfies Actions
