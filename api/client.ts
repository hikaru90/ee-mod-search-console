import { z } from 'zod'
import { ROW_LIMIT } from '../types'

/**
 * A Search Console API client (webmasters v3): sites.list, sitemaps.list and
 * searchanalytics.query with pagination. The access token and fetch are injected: the token comes
 * from the host OAuth service (plan §2, decision S5), never from this module.
 *
 * Every non-2xx answer is an explicit SearchConsoleApiError, classified from Google's structured
 * error body (HTTP status, `error.status`, `error.errors[].reason`): auth (sign-in expired, revoked,
 * or no access to the property), quota (rate or daily limit), http (anything else). A 2xx body that
 * does not have the documented shape is a `response` error. Nothing is retried here: the sync
 * records the failure and the next run tries again.
 */

export const SEARCH_CONSOLE_API = 'https://www.googleapis.com/webmasters/v3'

export type SearchConsoleErrorKind = 'auth' | 'quota' | 'http' | 'response'

export class SearchConsoleApiError extends Error {
  constructor(
    readonly kind: SearchConsoleErrorKind,
    message: string,
    readonly status: number | null,
    readonly reason: string | null,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'SearchConsoleApiError'
  }
}

export type SearchConsoleClientDeps = {
  getAccessToken: () => Promise<string>
  fetch: typeof fetch
}

export type SearchAnalyticsDimension = 'date' | 'page' | 'query' | 'country' | 'device' | 'searchAppearance'

export type SearchAnalyticsRequest = {
  startDate: string
  endDate: string
  dimensions: SearchAnalyticsDimension[]
  /** Search type; this module reads web search only. */
  type: 'web'
  /** 'all' includes the newest (not yet final) days; the sync re-pulls them until they settle. */
  dataState: 'all' | 'final'
}

const rowSchema = z.object({
  keys: z.array(z.string()).optional(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number(),
  position: z.number(),
})
export type SearchAnalyticsRow = { keys: string[]; clicks: number; impressions: number; position: number }

const queryResponse = z.object({ rows: z.array(rowSchema).optional(), responseAggregationType: z.string().optional() })

const sitesResponse = z.object({
  siteEntry: z.array(z.object({ siteUrl: z.string(), permissionLevel: z.string() })).optional(),
})
export type SearchConsoleSite = { siteUrl: string; permissionLevel: string }

const sitemapsResponse = z.object({
  sitemap: z
    .array(
      z.object({
        path: z.string(),
        lastSubmitted: z.string().optional(),
        lastDownloaded: z.string().optional(),
        isPending: z.boolean().optional(),
        isSitemapsIndex: z.boolean().optional(),
        type: z.string().optional(),
        warnings: z.union([z.string(), z.number()]).optional(),
        errors: z.union([z.string(), z.number()]).optional(),
        contents: z
          .array(z.object({ type: z.string(), submitted: z.union([z.string(), z.number()]).optional(), indexed: z.union([z.string(), z.number()]).optional() }))
          .optional(),
      }),
    )
    .optional(),
})
export type SearchConsoleSitemap = {
  path: string
  lastSubmitted: string | null
  lastDownloaded: string | null
  isPending: boolean
  isSitemapsIndex: boolean
  type: string | null
  warnings: number
  errors: number
  contents: Array<{ type: string; submitted: number | null; indexed: number | null }>
}

const errorBody = z.object({
  error: z.object({
    code: z.number().optional(),
    message: z.string().optional(),
    status: z.string().optional(),
    errors: z.array(z.object({ reason: z.string().optional(), message: z.string().optional() })).optional(),
    details: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
})

/** Google's ErrorInfo reason for a token without the API's scope (google.rpc.ErrorInfo, protocol enum). */
const SCOPE_MISSING = 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'

/** Google's documented quota reasons (errors[].reason) and gRPC status, as protocol enums. */
const QUOTA_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'])

function classify(status: number, body: unknown): SearchConsoleApiError {
  const parsed = errorBody.safeParse(body)
  const err = parsed.success ? parsed.data.error : null
  const reason = err?.errors?.find((e) => e.reason)?.reason ?? null
  const grpc = err?.status ?? null
  const detail = err?.message ?? `HTTP ${status}`
  if (status === 429 || grpc === 'RESOURCE_EXHAUSTED' || (reason !== null && QUOTA_REASONS.has(reason)))
    return new SearchConsoleApiError('quota', `Search Console quota reached: ${detail}`, status, reason ?? grpc)
  if (status === 403 && err?.details?.some((d) => d.reason === SCOPE_MISSING))
    return new SearchConsoleApiError(
      'auth',
      'Your Google sign-in does not include Search Console access (the permission was left unticked on Google’s screen): disconnect Google here and connect again, ticking every box.',
      status,
      SCOPE_MISSING,
    )
  if (status === 401 || status === 403)
    return new SearchConsoleApiError(
      'auth',
      status === 401
        ? `Search Console sign-in is no longer valid (connect Search Console again): ${detail}`
        : `This Google account has no access to the Search Console property: ${detail}`,
      status,
      reason ?? grpc,
    )
  return new SearchConsoleApiError('http', `Search Console API failed (HTTP ${status}): ${detail}`, status, reason ?? grpc)
}

const count = (v: string | number | undefined): number | null => {
  if (v === undefined) return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) throw new SearchConsoleApiError('response', `Search Console sitemaps: not a number: ${String(v)}`, 200, null)
  return n
}

export type SearchConsoleClient = {
  listSites(): Promise<SearchConsoleSite[]>
  listSitemaps(siteUrl: string): Promise<SearchConsoleSitemap[]>
  /** Every row of the request, page after page (rowLimit 25 000, startRow advancing) until a short page. */
  searchAnalytics(siteUrl: string, request: SearchAnalyticsRequest): Promise<SearchAnalyticsRow[]>
}

export function createSearchConsoleClient(deps: SearchConsoleClientDeps): SearchConsoleClient {
  async function call<T>(path: string, schema: z.ZodType<T>, init?: { method: 'POST'; body: unknown }): Promise<T> {
    let token: string
    try {
      token = await deps.getAccessToken()
    } catch (cause) {
      throw new SearchConsoleApiError(
        'auth',
        `No Google access token for Search Console: ${cause instanceof Error ? cause.message : String(cause)}`,
        null,
        null,
        { cause },
      )
    }
    const res = await deps.fetch(`${SEARCH_CONSOLE_API}${path}`, {
      method: init?.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(init ? { 'content-type': 'application/json' } : {}) },
      ...(init ? { body: JSON.stringify(init.body) } : {}),
    })
    const text = await res.text()
    let body: unknown = null
    if (text.length > 0) {
      try {
        body = JSON.parse(text)
      } catch {
        if (res.ok) throw new SearchConsoleApiError('response', `Search Console answered ${path} with a body that is not JSON`, res.status, null)
      }
    }
    if (!res.ok) throw classify(res.status, body)
    const parsed = schema.safeParse(body)
    if (!parsed.success)
      throw new SearchConsoleApiError('response', `Search Console answered ${path} in an unexpected shape: ${parsed.error.message}`, res.status, null)
    return parsed.data
  }

  const site = (siteUrl: string) => `/sites/${encodeURIComponent(siteUrl)}`

  return {
    async listSites() {
      const r = await call('/sites', sitesResponse)
      return (r.siteEntry ?? []).map((s) => ({ siteUrl: s.siteUrl, permissionLevel: s.permissionLevel }))
    },

    async listSitemaps(siteUrl) {
      const r = await call(`${site(siteUrl)}/sitemaps`, sitemapsResponse)
      return (r.sitemap ?? []).map((s) => ({
        path: s.path,
        lastSubmitted: s.lastSubmitted ?? null,
        lastDownloaded: s.lastDownloaded ?? null,
        isPending: s.isPending ?? false,
        isSitemapsIndex: s.isSitemapsIndex ?? false,
        type: s.type ?? null,
        warnings: count(s.warnings) ?? 0,
        errors: count(s.errors) ?? 0,
        contents: (s.contents ?? []).map((c) => ({ type: c.type, submitted: count(c.submitted), indexed: count(c.indexed) })),
      }))
    },

    async searchAnalytics(siteUrl, request) {
      const out: SearchAnalyticsRow[] = []
      for (let startRow = 0; ; startRow += ROW_LIMIT) {
        const r = await call(`${site(siteUrl)}/searchAnalytics/query`, queryResponse, {
          method: 'POST',
          body: { ...request, rowLimit: ROW_LIMIT, startRow },
        })
        const rows = r.rows ?? []
        for (const row of rows) {
          const keys = row.keys ?? []
          if (keys.length !== request.dimensions.length)
            throw new SearchConsoleApiError(
              'response',
              `Search Console row has ${keys.length} keys for ${request.dimensions.length} dimensions (${request.dimensions.join(',')})`,
              200,
              null,
            )
          out.push({ keys, clicks: row.clicks, impressions: row.impressions, position: row.position })
        }
        if (rows.length < ROW_LIMIT) return out
      }
    },
  }
}
