import { redirect } from '@sveltejs/kit'
import type { PageErrorReport } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { act, field, listingFailed, member, run, type Status } from '../../../../page-server'
import { SEARCH_CONSOLE_PAGE } from '../../../../types'
import type { SiteSource } from '../../../../plans/tools'
import type { DfsStatus } from '../../../../dataforseo/tools'
import { GEO_ENGINES } from '../../../../dataforseo/types'

/**
 * /m/search-console/settings: the SEO setup, out of the numbers' way. Sign in with Google (the
 * company's sign-in app) or paste the Bing Webmaster Tools key, add properties, see each property's
 * sync and ask for one, and (admins) where a keyword plan's change goes: the Website app serving each
 * property and whether eigenEnterprise may write to its repo (search_console.site_source), and the
 * company's DataForSEO account with its spending limit and settings (search_console.dataforseo_*). Every
 * button is a search_console.* tool run as the signed-in member.
 */

type Sites = { account: string | null; sites: Array<{ siteUrl: string; permissionLevel: string; added: boolean }> }
type BingSites = { sites: Array<{ siteUrl: string; verified: boolean; added: boolean }> }

type Listed<T> = { value: T | null; error: PageErrorReport | null }

/** A listing that asks Google or Bing: a refusal (sign-in revoked, key wrong) is shown on the page with what to do. */
async function listed<T>(wanted: boolean, attempted: string, tool: string, ask: () => Promise<T>): Promise<Listed<T>> {
  if (!wanted) return { value: null, error: null }
  try {
    return { value: await ask(), error: null }
  } catch (err) {
    return { value: null, error: listingFailed(attempted, tool, err) }
  }
}

export const load = (async ({ locals }) => {
  const { ctx, admin } = await member(locals)
  const [status, dfs] = await Promise.all([run<Status>(ctx, 'search_console.status', {}), run<DfsStatus>(ctx, 'search_console.dataforseo_status', {})])
  const [google, bing] = await Promise.all([
    listed(admin && status.you?.connected === true, 'Listing the Search Console properties of your Google account', 'search_console.sites', () =>
      run<Sites>(ctx, 'search_console.sites', {}),
    ),
    listed(admin && status.bing.connected, 'Listing the sites of your Bing Webmaster Tools account', 'search_console.bing_sites', () =>
      run<BingSites>(ctx, 'search_console.bing_sites', {}),
    ),
  ])
  // Site source: one answer (or the refusal, with what to do) per property.
  const sources = await Promise.all(
    status.properties.map(async (p) => ({
      engine: p.engine,
      siteUrl: p.siteUrl,
      ...(await listed(admin, `Looking up the source of ${p.siteUrl}`, 'search_console.site_source', () =>
        run<SiteSource>(ctx, 'search_console.site_source', { siteUrl: p.siteUrl, engine: p.engine }),
      )),
    })),
  )
  return { admin, status, dfs, sites: google.value, sitesError: google.error, bingSites: bing.value, bingSitesError: bing.error, sources: admin ? sources : [] }
}) satisfies PageServerLoad

export const actions = {
  /** search_console.connect: off to Google's sign-in, back here afterwards. */
  connect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act<{ authorizationUrl: string }>('connect', 'Connecting Search Console', 'search_console.connect', {}, ctx)
    if (out.ok) redirect(303, out.value.authorizationUrl)
    return out.failure
  },
  /** search_console.add_property: the picked site; its backfill starts in the background. Then to its numbers. */
  add: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act<{ siteUrl: string }>('add', 'Adding a search property', 'search_console.add_property', { siteUrl, engine }, ctx)
    if (out.ok) redirect(303, `${SEARCH_CONSOLE_PAGE}?engine=${encodeURIComponent(engine)}&site=${encodeURIComponent(out.value.siteUrl)}`)
    return out.failure
  },
  /** search_console.sync_now: asks; the background tick runs it. */
  sync: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act('sync', 'Asking for a search sync', 'search_console.sync_now', { siteUrl, engine }, ctx)
    return out.ok ? { action: 'sync' as const, ok: true as const, siteUrl } : out.failure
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
    return out.ok ? { action: 'bingConnect' as const, ok: true as const } : out.failure
  },
  /** search_console.bing_disconnect: the stored key goes; the numbers stay. */
  bingDisconnect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act('bingDisconnect', 'Disconnecting Bing Webmaster Tools', 'search_console.bing_disconnect', {}, ctx)
    return out.ok ? { action: 'bingDisconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.dataforseo_connect: the API login and password (checked with DataForSEO first; redacted in any error report). */
  dfsConnect: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const out = await act<{ balanceUsd: number | null }>('dfsConnect', 'Connecting DataForSEO', 'search_console.dataforseo_connect', { login: field(form, 'login'), password: field(form, 'password') }, ctx)
    return out.ok ? { action: 'dfsConnect' as const, ok: true as const, balanceUsd: out.value.balanceUsd } : out.failure
  },
  /** search_console.dataforseo_disconnect: the sealed login goes; everything stored stays. */
  dfsDisconnect: async ({ locals }) => {
    const { ctx } = await member(locals)
    const out = await act('dfsDisconnect', 'Disconnecting DataForSEO', 'search_console.dataforseo_disconnect', {}, ctx)
    return out.ok ? { action: 'dfsDisconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.dataforseo_settings_set: the whole form (an empty field clears it). */
  dfsSettings: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const text = (name: string): string | null => field(form, name).trim() || null
    const limit = text('monthlyLimitUsd')
    const location = text('locationCode')
    const input = {
      monthlyLimitUsd: limit === null ? null : Number(limit.replace(',', '.')),
      targetDomain: text('targetDomain'),
      locationCode: location === null ? null : Number(location),
      languageCode: text('languageCode'),
      trackRanks: form.get('trackRanks') === 'on',
      rankDepth: Number(field(form, 'rankDepth') || '10'),
      geoEngines: form.getAll('geoEngines').filter((v): v is (typeof GEO_ENGINES)[number] => (GEO_ENGINES as readonly unknown[]).includes(v)),
      llmResponsesModel: text('llmResponsesModel'),
    }
    const out = await act('dfsSettings', 'Saving the DataForSEO settings', 'search_console.dataforseo_settings_set', input, ctx)
    return out.ok ? { action: 'dfsSettings' as const, ok: true as const } : out.failure
  },
} satisfies Actions
