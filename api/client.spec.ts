import { describe, expect, it } from 'vitest'
import { createSearchConsoleClient, SEARCH_CONSOLE_API, SearchConsoleApiError } from './client'

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

/** A fetch that answers from a queue of fixture responses and records each request. */
function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    const next = responses.shift()
    if (!next) throw new Error(`unexpected request ${String(url)}`)
    const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body)
    return new Response(text, { status: next.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const client = (responses: Array<{ status: number; body: unknown }>, token: () => Promise<string> = async () => 'tok-1') => {
  const f = fakeFetch(responses)
  return { ...f, api: createSearchConsoleClient({ getAccessToken: token, fetch: f.fetchImpl }) }
}

const row = (keys: string[], clicks = 1, impressions = 10, position = 3.5) => ({ keys, clicks, impressions, ctr: clicks / impressions, position })

const REQUEST = { startDate: '2026-12-01', endDate: '2026-12-01', dimensions: ['page', 'date'] as Array<'page' | 'date'>, type: 'web' as const, dataState: 'all' as const }

describe('Search Console API client', () => {
  it('lists sites with the bearer token', async () => {
    const { api, calls } = client([
      {
        status: 200,
        body: {
          siteEntry: [
            { siteUrl: 'sc-domain:kindred.de', permissionLevel: 'siteOwner' },
            { siteUrl: 'https://www.kindred.de/', permissionLevel: 'siteFullUser' },
          ],
        },
      },
    ])
    expect(await api.listSites()).toEqual([
      { siteUrl: 'sc-domain:kindred.de', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://www.kindred.de/', permissionLevel: 'siteFullUser' },
    ])
    expect(calls[0].url).toBe(`${SEARCH_CONSOLE_API}/sites`)
    expect(calls[0].headers.authorization).toBe('Bearer tok-1')
  })

  it('an account with no properties lists none (Google omits siteEntry)', async () => {
    const { api } = client([{ status: 200, body: {} }])
    expect(await api.listSites()).toEqual([])
  })

  it('lists sitemaps, the site URL encoded into the path, counts as numbers', async () => {
    const { api, calls } = client([
      {
        status: 200,
        body: {
          sitemap: [
            {
              path: 'https://www.kindred.de/sitemap.xml',
              lastSubmitted: '2026-11-01T10:00:00.000Z',
              lastDownloaded: '2026-12-08T03:00:00.000Z',
              isPending: false,
              isSitemapsIndex: false,
              type: 'sitemap',
              warnings: '0',
              errors: '2',
              contents: [{ type: 'web', submitted: '120', indexed: '0' }],
            },
          ],
        },
      },
    ])
    expect(await api.listSitemaps('sc-domain:kindred.de')).toEqual([
      {
        path: 'https://www.kindred.de/sitemap.xml',
        lastSubmitted: '2026-11-01T10:00:00.000Z',
        lastDownloaded: '2026-12-08T03:00:00.000Z',
        isPending: false,
        isSitemapsIndex: false,
        type: 'sitemap',
        warnings: 0,
        errors: 2,
        contents: [{ type: 'web', submitted: 120, indexed: 0 }],
      },
    ])
    expect(calls[0].url).toBe(`${SEARCH_CONSOLE_API}/sites/sc-domain%3Akindred.de/sitemaps`)
  })

  it('search analytics: posts the request with rowLimit 25000, startRow 0', async () => {
    const { api, calls } = client([{ status: 200, body: { rows: [row(['https://www.kindred.de/', '2026-12-01'], 4, 40, 2.5)] } }])
    expect(await api.searchAnalytics('https://www.kindred.de/', REQUEST)).toEqual([
      { keys: ['https://www.kindred.de/', '2026-12-01'], clicks: 4, impressions: 40, position: 2.5 },
    ])
    expect(calls[0]).toMatchObject({
      url: `${SEARCH_CONSOLE_API}/sites/https%3A%2F%2Fwww.kindred.de%2F/searchAnalytics/query`,
      method: 'POST',
      body: { ...REQUEST, rowLimit: 25000, startRow: 0 },
    })
  })

  it('search analytics: pages with startRow until a page comes back short', async () => {
    const full = Array.from({ length: 25000 }, (_, i) => row([`https://x.de/${i}`, '2026-12-01']))
    const { api, calls } = client([
      { status: 200, body: { rows: full } },
      { status: 200, body: { rows: [row(['https://x.de/last', '2026-12-01'])] } },
    ])
    const rows = await api.searchAnalytics('sc-domain:x.de', REQUEST)
    expect(rows).toHaveLength(25001)
    expect(calls.map((c) => (c.body as { startRow: number }).startRow)).toEqual([0, 25000])
  })

  it('search analytics: an exact multiple of 25000 ends on the empty page after it', async () => {
    const full = Array.from({ length: 25000 }, (_, i) => row([`https://x.de/${i}`, '2026-12-01']))
    const { api, calls } = client([
      { status: 200, body: { rows: full } },
      { status: 200, body: { responseAggregationType: 'byPage' } },
    ])
    expect(await api.searchAnalytics('sc-domain:x.de', REQUEST)).toHaveLength(25000)
    expect(calls).toHaveLength(2)
  })

  it('a row whose keys do not match the dimensions is a response error', async () => {
    const { api } = client([{ status: 200, body: { rows: [row(['only-one-key'])] } }])
    await expect(api.searchAnalytics('sc-domain:x.de', REQUEST)).rejects.toMatchObject({ name: 'SearchConsoleApiError', kind: 'response' })
  })

  it('a 2xx body in an unexpected shape is a response error', async () => {
    const { api } = client([{ status: 200, body: { rows: [{ keys: ['a', 'b'], clicks: 'many' }] } }])
    await expect(api.searchAnalytics('sc-domain:x.de', REQUEST)).rejects.toMatchObject({ kind: 'response' })
  })

  it('401 is an auth error (sign-in no longer valid)', async () => {
    const { api } = client([
      { status: 401, body: { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } } },
    ])
    const err = await api.listSites().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SearchConsoleApiError)
    expect(err).toMatchObject({ kind: 'auth', status: 401, reason: 'UNAUTHENTICATED' })
    expect((err as Error).message).toMatch(/connect Search Console again/)
  })

  it('403 without a quota reason is an auth error (no access to the property)', async () => {
    const { api } = client([
      {
        status: 403,
        body: {
          error: {
            code: 403,
            message: "User does not have sufficient permission for site 'sc-domain:x.de'.",
            status: 'PERMISSION_DENIED',
            errors: [{ reason: 'forbidden', message: 'x' }],
          },
        },
      },
    ])
    await expect(api.listSitemaps('sc-domain:x.de')).rejects.toMatchObject({ kind: 'auth', status: 403, reason: 'forbidden' })
  })

  it('403 for a token without the Search Console scope says the permission was left unticked', async () => {
    const { api } = client([
      {
        status: 403,
        body: {
          error: {
            code: 403,
            message: 'Request had insufficient authentication scopes.',
            status: 'PERMISSION_DENIED',
            errors: [{ reason: 'insufficientPermissions', message: 'x' }],
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        },
      },
    ])
    const err = await api.listSites().catch((e: unknown) => e)
    expect(err).toMatchObject({ kind: 'auth', status: 403, reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' })
    expect((err as Error).message).toMatch(/does not include Search Console access.*connect again/)
  })

  it('403 with a quota reason, and 429, are quota errors', async () => {
    const a = client([{ status: 403, body: { error: { code: 403, message: 'Quota exceeded', errors: [{ reason: 'quotaExceeded' }] } } }])
    await expect(a.api.listSites()).rejects.toMatchObject({ kind: 'quota', reason: 'quotaExceeded' })
    const b = client([{ status: 429, body: { error: { code: 429, message: 'Too many requests', status: 'RESOURCE_EXHAUSTED' } } }])
    await expect(b.api.searchAnalytics('sc-domain:x.de', REQUEST)).rejects.toMatchObject({ kind: 'quota', status: 429, reason: 'RESOURCE_EXHAUSTED' })
  })

  it('any other non-2xx (also with a body that is not JSON) is an http error with its status', async () => {
    const { api } = client([{ status: 502, body: '<html>Bad Gateway</html>' }])
    await expect(api.listSites()).rejects.toMatchObject({ kind: 'http', status: 502 })
  })

  it('a token that cannot be had is an auth error, and nothing is sent to Google', async () => {
    const { api, calls } = client([], async () => {
      throw new Error('connection revoked')
    })
    await expect(api.listSites()).rejects.toMatchObject({ kind: 'auth', message: expect.stringMatching(/connection revoked/) })
    expect(calls).toEqual([])
  })
})
