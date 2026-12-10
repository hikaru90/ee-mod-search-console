import { z } from 'zod'
import type { Day } from '../types'

/**
 * A Bing Webmaster Tools API client (JSON endpoint, API key):
 * `https://ssl.bing.com/webmaster/api.svc/json/<Method>?apikey=<key>&siteUrl=<url>`
 * (learn.microsoft.com/en-us/bingwebmaster/getting-access; IWebmasterApi.GetUserSites, GetQueryStats,
 * GetPageStats, GetPageQueryStats). Answers are WCF JSON: `{ "d": [ … ] }`, dates as
 * `/Date(<ms><±hhmm>)/`.
 *
 * The API key and fetch are injected. The key never appears in an error message or a log: every
 * URL this client names is redacted (`apikey=<redacted>`), and Bing's own error text is checked
 * for it too.
 *
 * Every non-2xx answer is an explicit BingApiError: auth (401/403: the key is wrong or revoked),
 * quota (429), http (anything else); a 2xx body that is not the documented shape is `response`.
 * Nothing is retried here: the sync records the failure and the next run tries again.
 */

export const BING_API = 'https://ssl.bing.com/webmaster/api.svc/json'

export type BingErrorKind = 'auth' | 'quota' | 'http' | 'response'

export class BingApiError extends Error {
  constructor(
    readonly kind: BingErrorKind,
    message: string,
    readonly status: number | null,
  ) {
    super(message)
    this.name = 'BingApiError'
  }
}

export type BingClientDeps = { apiKey: string; fetch: typeof fetch }

export type BingSite = { siteUrl: string; verified: boolean }

/** One Bing stats row. `key` is the query (GetQueryStats, GetPageQueryStats) or the page URL (GetPageStats). */
export type BingStatsRow = {
  key: string
  /** The day Bing puts the row on (its own bucket; not necessarily one day of traffic). */
  day: Day
  clicks: number
  impressions: number
  avgClickPosition: number
  avgImpressionPosition: number
}

const siteSchema = z.object({ Url: z.string(), IsVerified: z.boolean() }).passthrough()
const statsSchema = z
  .object({
    Query: z.string(),
    Date: z.string(),
    Clicks: z.number(),
    Impressions: z.number(),
    AvgClickPosition: z.number(),
    AvgImpressionPosition: z.number(),
  })
  .passthrough()
const wrapped = <T extends z.ZodTypeAny>(item: T) => z.object({ d: z.array(item).nullable() })

const errorBody = z.object({ ErrorCode: z.number().optional(), Message: z.string().optional() }).passthrough()

/** Replaces the API key in anything this client may show (a URL, Bing's error text). */
export function redactApiKey(text: string, apiKey: string): string {
  let out = text.replace(/([?&]apikey=)[^&#\s]*/gi, '$1<redacted>')
  if (apiKey.length > 0) out = out.split(apiKey).join('<redacted>')
  return out
}

/**
 * `/Date(1316156400000-0700)/` → the calendar day in the offset Bing gives (2011-09-16): the day Bing
 * reports, as it reports it. No offset: UTC.
 */
export function bingDay(value: string): Day {
  const m = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(value)
  if (!m) throw new BingApiError('response', `Bing answered a date that is not /Date(…)/: ${value}`, 200)
  const ms = Number(m[1])
  let offsetMin = 0
  if (m[2]) {
    const sign = m[2][0] === '-' ? -1 : 1
    offsetMin = sign * (Number(m[2].slice(1, 3)) * 60 + Number(m[2].slice(3, 5)))
  }
  return new Date(ms + offsetMin * 60_000).toISOString().slice(0, 10)
}

export type BingClient = {
  /** GetUserSites: every site the key's user has in Bing Webmaster Tools, with whether it is verified. */
  userSites(): Promise<BingSite[]>
  /** GetQueryStats: the site's queries (key = query), Bing's whole history. */
  queryStats(siteUrl: string): Promise<BingStatsRow[]>
  /** GetPageStats: the site's pages (key = page URL), Bing's whole history. */
  pageStats(siteUrl: string): Promise<BingStatsRow[]>
  /** GetPageQueryStats: the queries that led to one page (key = query), Bing's whole history. */
  pageQueryStats(siteUrl: string, page: string): Promise<BingStatsRow[]>
}

export function createBingClient(deps: BingClientDeps): BingClient {
  if (!deps.apiKey.trim()) throw new BingApiError('auth', 'No Bing Webmaster API key', null)

  async function call<T>(method: string, params: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    const url = new URL(`${BING_API}/${method}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    url.searchParams.set('apikey', deps.apiKey)
    const shown = redactApiKey(url.toString(), deps.apiKey)
    let res: Response
    try {
      res = await deps.fetch(url.toString(), { method: 'GET', headers: { accept: 'application/json' } })
    } catch (cause) {
      throw new BingApiError('http', `Bing Webmaster API unreachable (${shown}): ${redactApiKey(cause instanceof Error ? cause.message : String(cause), deps.apiKey)}`, null)
    }
    const text = await res.text()
    let body: unknown = null
    if (text.length > 0) {
      try {
        body = JSON.parse(text)
      } catch {
        if (res.ok) throw new BingApiError('response', `Bing answered ${method} with a body that is not JSON`, res.status)
      }
    }
    if (!res.ok) {
      const e = errorBody.safeParse(body)
      const detail = redactApiKey((e.success && e.data.Message) || `HTTP ${res.status}`, deps.apiKey)
      if (res.status === 401 || res.status === 403)
        throw new BingApiError('auth', `Bing refused the API key (create a new one in Bing Webmaster Tools → Settings → API access): ${detail}`, res.status)
      if (res.status === 429) throw new BingApiError('quota', `Bing Webmaster API quota reached: ${detail}`, res.status)
      throw new BingApiError('http', `Bing Webmaster API ${method} failed (HTTP ${res.status}): ${detail}`, res.status)
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new BingApiError('response', `Bing answered ${method} in an unexpected shape: ${parsed.error.message}`, res.status)
    return parsed.data
  }

  const stats = async (method: string, params: Record<string, string>): Promise<BingStatsRow[]> => {
    const r = await call(method, params, wrapped(statsSchema))
    return (r.d ?? []).map((x) => ({
      key: x.Query,
      day: bingDay(x.Date),
      clicks: x.Clicks,
      impressions: x.Impressions,
      avgClickPosition: x.AvgClickPosition,
      avgImpressionPosition: x.AvgImpressionPosition,
    }))
  }

  return {
    async userSites() {
      const r = await call('GetUserSites', {}, wrapped(siteSchema))
      return (r.d ?? []).map((s) => ({ siteUrl: s.Url, verified: s.IsVerified }))
    },
    queryStats: (siteUrl) => stats('GetQueryStats', { siteUrl }),
    pageStats: (siteUrl) => stats('GetPageStats', { siteUrl }),
    // Bing's JSON sample passes `page` as a JSON string (quoted, slashes escaped): page=%22http%3a%5c%2f%5c%2f…%22.
    pageQueryStats: (siteUrl, page) => stats('GetPageQueryStats', { siteUrl, page: JSON.stringify(page).replace(/\//g, '\\/') }),
  }
}
