import { randomUUID } from 'node:crypto'
import { error, fail, redirect } from '@sveltejs/kit'
import { KernelError } from '$lib/kernel/errors'
import type { ToolContext } from '$lib/kernel/types'
import type { Actions, PageServerLoad } from '$lib/module-kit/types'
import { getUserRole, isAdminRole, kernelRolesFor } from '$lib/server/auth/user-role'
import { appKernel } from '$lib/server/boot'
import { errorReport } from '$lib/server/errors/report'

/**
 * /m/search-console: connect Google, pick the property, see the last sync, and the last 28 days'
 * top queries and pages. A client of the search_console.* tools only (run as the signed-in member
 * through the kernel registry), so the CLI, MCP and the agent do exactly what this page does.
 */

type Status = {
  google: { configured: boolean; missing: string[] }
  you: { connected: boolean; account: string | null } | null
  properties: Array<{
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

export const load = (async ({ locals, url }) => {
  const { ctx, admin } = await member(locals)
  const status = await run<Status>(ctx, 'search_console.status', {})
  let sites: Sites | null = null
  let sitesError: ReturnType<typeof errorReport> | null = null
  if (admin && status.you?.connected) {
    try {
      sites = await run<Sites>(ctx, 'search_console.sites', {})
    } catch (err) {
      // Google refused (sign-in revoked, no access): shown on the page with what to do.
      sitesError = errorReport(err, {
        attempted: 'Listing the Search Console properties of your Google account',
        tool: 'search_console.sites',
        input: {},
        plain: (e) => (e instanceof Error ? e.message : String(e)),
      })
    }
  }
  const wanted = url.searchParams.get('site')
  const property = status.properties.find((p) => p.siteUrl === wanted) ?? status.properties[0] ?? null
  let report: {
    range: { from: string; to: string }
    queries: Array<Metrics & { query: string }>
    pages: Array<Metrics & { page: string }>
  } | null = null
  if (property) {
    const input = { siteUrl: property.siteUrl, days: 28, limit: 25 }
    const [q, p] = await Promise.all([
      run<{ range: { from: string; to: string }; queries: Array<Metrics & { query: string }> }>(ctx, 'search_console.top_queries', input),
      run<{ pages: Array<Metrics & { page: string }> }>(ctx, 'search_console.top_pages', input),
    ])
    report = { range: q.range, queries: q.queries, pages: p.pages }
  }
  return { admin, status, sites, sitesError, property, report }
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
    const siteUrl = field(await request.formData(), 'siteUrl')
    const out = await act<{ siteUrl: string }>('add', 'Adding a Search Console property', 'search_console.add_property', { siteUrl }, ctx)
    if (out.ok) redirect(303, `?site=${encodeURIComponent(out.value.siteUrl)}`)
    return out.failure
  },
  /** search_console.sync_now: asks; the background tick runs it. */
  sync: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const siteUrl = field(await request.formData(), 'siteUrl')
    const out = await act('sync', 'Asking for a Search Console sync', 'search_console.sync_now', { siteUrl }, ctx)
    return out.ok ? { action: 'sync' as const, ok: true as const } : out.failure
  },
  /** search_console.disconnect: the stored Google access goes; the numbers stay. */
  disconnect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act('disconnect', 'Disconnecting Search Console', 'search_console.disconnect', {}, ctx)
    return out.ok ? { action: 'disconnect' as const, ok: true as const } : out.failure
  },
} satisfies Actions
