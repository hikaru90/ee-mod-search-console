import { describe, expect, it, vi } from 'vitest'
import { BING_API, BingApiError, bingDay, createBingClient, redactApiKey } from './bing'

/**
 * Fixtures: the JSON response samples of Microsoft's docs, verbatim
 * (learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.getusersites,
 * .getpagestats, .getpagequerystats; fetched 2026-12-10).
 */
const DOCS_GET_USER_SITES = `{
"d":[
{
"__type":"Site:#Microsoft.Bing.Webmaster.Api",
"AuthenticationCode":"258CAD36B9EEE22F1CFDEB4C239D26BB",
"DnsVerificationCode":"258cad36b9eee22f1cfdeb4c239d26bb.example.com",
"IsVerified":false,
"Url":"http://example.com"
}]
}`
const DOCS_QUERY_STATS = `{
"d":[
{
"__type":"QueryStats:#Microsoft.Bing.Webmaster.Api",
"AvgClickPosition":18,
"AvgImpressionPosition":17,
"Clicks":15,
"Date":"/Date(1316156400000-0700)/",
"Impressions":100,
"Query":"query"
}]
}`

const KEY = 'sampleapikeyedecc1ea4ae341cc8b6'

function fakeFetch(status: number, body: string) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(body, { status, headers: { 'content-type': 'application/json' } }))
}

describe('Bing Webmaster client', () => {
  it('GetUserSites: the docs sample, the key in the query string', async () => {
    const f = fakeFetch(200, DOCS_GET_USER_SITES)
    const sites = await createBingClient({ apiKey: KEY, fetch: f as unknown as typeof fetch }).userSites()
    expect(sites).toEqual([{ siteUrl: 'http://example.com', verified: false }])
    const url = new URL(String(f.mock.calls[0][0]))
    expect(`${url.origin}${url.pathname}`).toBe(`${BING_API}/GetUserSites`)
    expect(url.searchParams.get('apikey')).toBe(KEY)
  })

  it('GetPageStats / GetQueryStats / GetPageQueryStats: the docs sample, the date on the day Bing gives', async () => {
    const f = fakeFetch(200, DOCS_QUERY_STATS)
    const c = createBingClient({ apiKey: KEY, fetch: f as unknown as typeof fetch })
    const row = { key: 'query', day: '2011-09-16', clicks: 15, impressions: 100, avgClickPosition: 18, avgImpressionPosition: 17 }
    expect(await c.pageStats('http://example.com')).toEqual([row])
    expect(await c.queryStats('http://example.com')).toEqual([row])
    expect(await c.pageQueryStats('http://example.com', 'http://example.com/url1.html')).toEqual([row])
    expect(new URL(String(f.mock.calls[0][0])).searchParams.get('siteUrl')).toBe('http://example.com')
    // As the docs' JSON sample: the page as a JSON string with escaped slashes.
    expect(new URL(String(f.mock.calls[2][0])).searchParams.get('page')).toBe('"http:\\/\\/example.com\\/url1.html"')
  })

  it('an empty answer is no rows', async () => {
    const c = createBingClient({ apiKey: KEY, fetch: fakeFetch(200, '{"d":[]}') as unknown as typeof fetch })
    expect(await c.pageStats('http://example.com')).toEqual([])
  })

  it('a refused key is an auth error that never names the key', async () => {
    const c = createBingClient({ apiKey: KEY, fetch: fakeFetch(401, `{"ErrorCode":3,"Message":"Invalid API key ${KEY}"}`) as unknown as typeof fetch })
    const err = await c.userSites().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BingApiError)
    expect((err as BingApiError).kind).toBe('auth')
    expect((err as Error).message).not.toContain(KEY)
  })

  it('a network failure names the URL without the key', async () => {
    const f = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    const err = await createBingClient({ apiKey: KEY, fetch: f as unknown as typeof fetch }).userSites().catch((e: unknown) => e)
    expect((err as Error).message).toContain('apikey=<redacted>')
    expect((err as Error).message).not.toContain(KEY)
  })

  it('quota, other HTTP failures and a wrong shape fail loud', async () => {
    const kind = async (status: number, body: string) =>
      ((await createBingClient({ apiKey: KEY, fetch: fakeFetch(status, body) as unknown as typeof fetch }).userSites().catch((e: unknown) => e)) as BingApiError).kind
    expect(await kind(429, '')).toBe('quota')
    expect(await kind(500, '')).toBe('http')
    expect(await kind(200, '{"x":1}')).toBe('response')
    expect(await kind(200, 'not json')).toBe('response')
  })

  it('refuses to start without a key', () => {
    expect(() => createBingClient({ apiKey: ' ', fetch })).toThrow(/No Bing Webmaster API key/)
  })
})

describe('bingDay', () => {
  it('reads /Date(ms±hhmm)/ as the day in that offset', () => {
    expect(bingDay('/Date(1316156400000-0700)/')).toBe('2011-09-16')
    expect(bingDay('/Date(1316156400000)/')).toBe('2011-09-16')
    expect(bingDay('/Date(1316131200000+0200)/')).toBe('2011-09-16')
  })
  it('refuses anything else', () => {
    expect(() => bingDay('2011-09-16')).toThrow(/not \/Date/)
  })
})

describe('redactApiKey', () => {
  it('redacts the apikey parameter and the key itself', () => {
    expect(redactApiKey(`https://x/y?siteUrl=a&apikey=${KEY}&b=1`, KEY)).toBe('https://x/y?siteUrl=a&apikey=<redacted>&b=1')
    expect(redactApiKey(`bad key ${KEY}`, KEY)).toBe('bad key <redacted>')
  })
})
