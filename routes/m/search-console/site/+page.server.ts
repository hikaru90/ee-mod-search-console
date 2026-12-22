import { randomUUID } from 'node:crypto'
import { readerLocale } from 'eigen-sdk/official'
import { searchConsoleMessages as msg } from '../../../../messages'
import { error, fail } from '@sveltejs/kit'
import { pageHost, toolErrorCode, type RegistryCall } from 'eigen-sdk/official'
import type { Actions, ModuleRequestEvent, PageServerLoad } from 'eigen-sdk/official/ui/types'

/**
 * /m/search-console/site (SEO → Site): the site inventory (what is on the site's pages) with
 * "Read site" (search_console.crawl_site), and "Suggest subpages" (search_console.suggest_subpages:
 * Clef judges the site's search queries against the pages). A client of the search_console.* tools
 * only, run as the signed-in member, so the CLI, MCP and the agent do exactly what this page does.
 */

type Crawl = { status: 'running' | 'ok' | 'failed'; startedAt: string; finishedAt: string | null; error: string | null }
type Property = {
  engine: 'google' | 'bing'
  siteUrl: string
  site: { pages: number; crawlRequested: boolean; lastCrawl: Crawl | null }
}
type Status = { properties: Property[] }
export type SitePageRow = {
  url: string
  page: string
  statusCode: number | null
  indexable: boolean
  noindex: boolean
  lang: string | null
  title: string | null
  h1: string | null
  h2s: string[]
  wordCount: number
  inSitemap: boolean
  inSearch: boolean
  linksIn: { content: number; chrome: number }
  error: string | null
}
type SitePages = { readAt: string; pages: SitePageRow[] }
type Metrics = { clicks: number; impressions: number; ctr: number | null; position: number | null }
export type Suggestions = {
  range: { from: string; to: string }
  siteReadAt: string
  considered: number
  suggestions: Array<Metrics & { path: string; parentPage: string; leadQuery: string; queries: Array<Metrics & { query: string }> }>
  answered: Array<{ query: string; landsOn: string | null }>
  notATopic: string[]
  undecided: string[]
}

async function member(event: { request: Request; locals: ModuleRequestEvent['locals'] }): Promise<RegistryCall> {
  const { locals } = event
  if (!locals.user) error(401, msg.t('sc_err_sign_in_pages', await readerLocale(event)))
  const m = await pageHost().member(locals.user.id)
  if (!m) error(403, msg.t('sc_err_members_only_pages', await readerLocale(event)))
  return { principal: { id: m.id, kind: 'human', roles: m.roles }, requestId: randomUUID() }
}

async function run<T>(ctx: RegistryCall, tool: string, input: Record<string, unknown>): Promise<T> {
  return (await pageHost().run(tool, input, ctx)) as T
}

/** A tool refusal (its message says what to do) as the action's failure; anything else is a crash. */
async function act<T>(action: string, attempted: string, tool: string, input: Record<string, unknown>, ctx: RegistryCall) {
  try {
    return { ok: true as const, value: await run<T>(ctx, tool, input) }
  } catch (err) {
    if (toolErrorCode(err) === null) throw err
    return { ok: false as const, failure: fail(400, { action, ...pageHost().errorReport(err, { attempted, tool, input, plain: () => (err as Error).message }) }) }
  }
}

const field = (form: FormData, name: string): string => {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}

export const load = (async ({ locals, request, url }) => {
  const ctx = await member({ request, locals })
  const status = await run<Status>(ctx, 'search_console.status', {})
  const wanted = url.searchParams.get('site')
  const properties = status.properties
  const property = properties.find((p) => p.siteUrl === wanted) ?? properties.find((p) => p.engine === 'google') ?? properties[0] ?? null
  let site: SitePages | null = null
  if (property && property.site.pages > 0) site = await run<SitePages>(ctx, 'search_console.site_pages', { siteUrl: property.siteUrl, engine: property.engine })
  return { properties, property, site }
}) satisfies PageServerLoad

export const actions = {
  /** search_console.crawl_site: asks; the background tick reads the site. */
  crawl: async ({ locals, request }) => {
    const ctx = await member({ request, locals })
    const form = await request.formData()
    const input = { siteUrl: field(form, 'siteUrl'), engine: field(form, 'engine') }
    const out = await act('crawl', 'Reading the website', 'search_console.crawl_site', input, ctx)
    return out.ok ? { action: 'crawl' as const, ok: true as const } : out.failure
  },
  /** search_console.suggest_subpages: Clef judges the queries against the pages (takes a while). */
  suggest: async ({ locals, request }) => {
    const ctx = await member({ request, locals })
    const form = await request.formData()
    const input = { siteUrl: field(form, 'siteUrl'), engine: field(form, 'engine') }
    const out = await act<Suggestions>('suggest', 'Suggesting subpages', 'search_console.suggest_subpages', input, ctx)
    return out.ok ? { action: 'suggest' as const, ok: true as const, suggestions: out.value } : out.failure
  },
} satisfies Actions
