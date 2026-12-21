import { redirect } from '@sveltejs/kit'
import { toolErrorCode, type PageErrorReport } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { act, field, listingFailed, member, run, type Status } from '../../../../page-server'
import { SEARCH_CONSOLE_PAGE } from '../../../../types'
import type { SiteSource } from '../../../../plans/tools'
import type { DfsPrices, DfsStatus } from '../../../../dataforseo/tools'
import { GEO_ENGINES } from '../../../../dataforseo/types'

/**
 * /m/search-console/settings: the SEO setup, out of the numbers' way. Sign in with Google (the
 * company's sign-in app) or paste the Bing Webmaster Tools key, add properties, see each property's
 * sync and ask for one, and (admins) where a keyword plan's change goes: the Website app serving each
 * property and whether eigenEnterprise may write to its repo (search_console.site_source), and how the
 * company reaches DataForSEO (eigenEnterprise's data account billed from the credit, or its own login)
 * with its spending limit and settings (search_console.dataforseo_*; the price of eigenEnterprise's data
 * account and the month's estimates from search_console.dataforseo_prices). Every button is a
 * search_console.* tool run as the signed-in member.
 */

type Sites = { account: string | null; sites: Array<{ siteUrl: string; permissionLevel: string; added: boolean }> }
type BingSites = { sites: Array<{ siteUrl: string; verified: boolean; added: boolean }> }

type Listed<T> = { value: T | null; error: PageErrorReport | null; reconnect: string | null }

/**
 * A listing that asks Google or Bing: a refusal (key wrong, no access) is shown on the page with what
 * to do. A Google sign-in that needs connecting again (not_configured: Google withdrew the access) is
 * no fault to report: its words go to `reconnect`, beside the Connect again button.
 */
async function listed<T>(wanted: boolean, attempted: string, tool: string, ask: () => Promise<T>, canReconnect = false): Promise<Listed<T>> {
  if (!wanted) return { value: null, error: null, reconnect: null }
  try {
    return { value: await ask(), error: null, reconnect: null }
  } catch (err) {
    if (canReconnect && toolErrorCode(err) === 'not_configured') return { value: null, error: null, reconnect: (err as Error).message }
    return { value: null, error: listingFailed(attempted, tool, err), reconnect: null }
  }
}

export const load = (async ({ locals, request }) => {
  const { ctx, admin } = await member({ request, locals })
  const [status, dfs] = await Promise.all([run<Status>(ctx, 'search_console.status', {}), run<DfsStatus>(ctx, 'search_console.dataforseo_status', {})])
  const [google, bing] = await Promise.all([
    listed(admin && status.you?.connected === true, 'Listing the Search Console properties of your Google account', 'search_console.sites', () =>
      run<Sites>(ctx, 'search_console.sites', {}), true,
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
  // DataForSEO's prices and whether eigenEnterprise's data account is available (asks the Cloud; admins choose).
  const prices = await listed(admin, 'Reading the DataForSEO prices', 'search_console.dataforseo_prices', () => run<DfsPrices>(ctx, 'search_console.dataforseo_prices', {}))
  return {
    admin,
    status,
    dfs,
    prices: prices.value,
    pricesError: prices.error,
    sites: google.value,
    sitesError: google.error,
    sitesReconnect: google.reconnect,
    bingSites: bing.value,
    bingSitesError: bing.error,
    sources: admin ? sources : [],
  }
}) satisfies PageServerLoad

export const actions = {
  /** search_console.connect: off to Google's sign-in, back here afterwards. */
  connect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const out = await act<{ authorizationUrl: string }>('connect', 'Connecting Search Console', 'search_console.connect', {}, ctx)
    if (out.ok) redirect(303, out.value.authorizationUrl)
    return out.failure
  },
  /** search_console.add_property: the picked site; its backfill starts in the background. Then to its numbers. */
  add: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act<{ siteUrl: string }>('add', 'Adding a search property', 'search_console.add_property', { siteUrl, engine }, ctx)
    if (out.ok) redirect(303, `${SEARCH_CONSOLE_PAGE}?engine=${encodeURIComponent(engine)}&site=${encodeURIComponent(out.value.siteUrl)}`)
    return out.failure
  },
  /** search_console.sync_now: asks; the background tick runs it. */
  sync: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const siteUrl = field(form, 'siteUrl')
    const engine = field(form, 'engine')
    const out = await act('sync', 'Asking for a search sync', 'search_console.sync_now', { siteUrl, engine }, ctx)
    return out.ok ? { action: 'sync' as const, ok: true as const, siteUrl } : out.failure
  },
  /** search_console.disconnect: the stored Google access goes; the numbers stay. */
  disconnect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const out = await act('disconnect', 'Disconnecting Search Console', 'search_console.disconnect', {}, ctx)
    return out.ok ? { action: 'disconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.bing_connect: the pasted Bing Webmaster Tools API key (redacted in any error report). */
  bingConnect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const apiKey = field(await request.formData(), 'apiKey')
    const out = await act('bingConnect', 'Connecting Bing Webmaster Tools', 'search_console.bing_connect', { apiKey }, ctx)
    return out.ok ? { action: 'bingConnect' as const, ok: true as const } : out.failure
  },
  /** search_console.bing_disconnect: the stored key goes; the numbers stay. */
  bingDisconnect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const out = await act('bingDisconnect', 'Disconnecting Bing Webmaster Tools', 'search_console.bing_disconnect', {}, ctx)
    return out.ok ? { action: 'bingDisconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.dataforseo_connect: the API login and password (checked with DataForSEO first; redacted in any error report). */
  dfsConnect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const out = await act<{ balanceUsd: number | null }>('dfsConnect', 'Connecting DataForSEO', 'search_console.dataforseo_connect', { login: field(form, 'login'), password: field(form, 'password') }, ctx)
    return out.ok ? { action: 'dfsConnect' as const, ok: true as const, balanceUsd: out.value.balanceUsd } : out.failure
  },
  /** search_console.dataforseo_use_managed: eigenEnterprise's data account, billed from the credit, with the confirmed monthly limit (EUR). */
  dfsUseManaged: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const limit = field(await request.formData(), 'monthlyLimitEur').trim()
    const input = limit === '' ? {} : { monthlyLimitEur: Number(limit.replace(',', '.')) }
    const out = await act('dfsUseManaged', 'Switching to eigenEnterprise’s data account', 'search_console.dataforseo_use_managed', input, ctx)
    return out.ok ? { action: 'dfsUseManaged' as const, ok: true as const } : out.failure
  },
  /** search_console.dataforseo_disconnect: either mode ends (the sealed login goes, or the credit is no longer billed); everything stored stays. */
  dfsDisconnect: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const out = await act('dfsDisconnect', 'Disconnecting DataForSEO', 'search_console.dataforseo_disconnect', {}, ctx)
    return out.ok ? { action: 'dfsDisconnect' as const, ok: true as const } : out.failure
  },
  /** search_console.dataforseo_settings_set: the whole form (an empty field clears it); the form carries the limit of the connection's mode only, so the other one stays. */
  dfsSettings: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const text = (name: string): string | null => field(form, name).trim() || null
    const amount = (name: string): Record<string, number | null> => {
      if (!form.has(name)) return {}
      const v = text(name)
      return { [name]: v === null ? null : Number(v.replace(',', '.')) }
    }
    const location = text('locationCode')
    const input = {
      ...amount('monthlyLimitUsd'),
      ...amount('monthlyLimitEur'),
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
