import { describe, expect, it } from 'vitest'
import { readHtml, readSitemap, robotsSitemaps, sameSiteUrl } from './html'

const PAGE = `<!doctype html><html lang="de"><head>
<title>  SEO-Beratung | Kindred </title>
<meta name="description" content="Wir helfen bei SEO.">
<meta name="robots" content="index, follow">
<link rel="canonical" href="/seo/">
</head><body>
<header><nav><a href="/">Start</a><a href="https://www.k.de/kontakt#form">Kontakt</a></nav></header>
<main>
  <h1>SEO-Beratung</h1>
  <p>Wir prüfen   deine Website.</p>
  <h2>Audit</h2><p>Ein Audit zeigt Fehler.</p>
  <h2>Preise</h2>
  <script>var x = 1</script>
  <a href="/seo/audit" rel="nofollow">Zum Audit</a>
  <a href="/preise"><img src="p.png" alt="Preisliste"></a>
  <a href="https://other.com/x">Fremd</a>
  <a href="mailto:a@k.de">Mail</a>
</main>
<footer><a href="/impressum">Impressum</a></footer>
</body></html>`

describe('readHtml', () => {
  it('reads title, meta, canonical, lang, headings, main text and same-site links', () => {
    const r = readHtml(PAGE, { url: 'https://k.de/seo', xRobotsTag: null })
    expect(r).toMatchObject({
      title: 'SEO-Beratung | Kindred',
      metaDescription: 'Wir helfen bei SEO.',
      canonical: 'https://k.de/seo/',
      noindex: false,
      lang: 'de',
      h1: 'SEO-Beratung',
      h2s: ['Audit', 'Preise'],
    })
    expect(r.mainText).toBe('SEO-Beratung Wir prüfen deine Website. Audit Ein Audit zeigt Fehler. Preise Zum Audit Fremd Mail')
    expect(r.wordCount).toBe(15)
    expect(r.links).toEqual([
      { toUrl: 'https://k.de/', anchor: 'Start', nofollow: false, inChrome: true },
      { toUrl: 'https://www.k.de/kontakt', anchor: 'Kontakt', nofollow: false, inChrome: true },
      { toUrl: 'https://k.de/seo/audit', anchor: 'Zum Audit', nofollow: true, inChrome: false },
      { toUrl: 'https://k.de/preise', anchor: 'Preisliste', nofollow: false, inChrome: false },
      { toUrl: 'https://k.de/impressum', anchor: 'Impressum', nofollow: false, inChrome: true },
    ])
  })

  it('noindex from the robots meta or the X-Robots-Tag header', () => {
    expect(readHtml('<html><head><meta name="robots" content="noindex,follow"></head><body></body></html>', { url: 'https://k.de/i', xRobotsTag: null }).noindex).toBe(true)
    expect(readHtml('<html><body><p>x</p></body></html>', { url: 'https://k.de/i', xRobotsTag: 'noindex' }).noindex).toBe(true)
    expect(readHtml('<html><body><p>x</p></body></html>', { url: 'https://k.de/i', xRobotsTag: null })).toMatchObject({ noindex: false, title: null, canonical: null, h1: null, mainText: 'x' })
  })
})

describe('sitemaps and robots.txt', () => {
  it('reads a urlset and a sitemap index', () => {
    expect(readSitemap('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc> https://k.de/ </loc></url><url><loc>https://k.de/en</loc></url></urlset>')).toEqual({
      kind: 'urlset',
      locs: ['https://k.de/', 'https://k.de/en'],
    })
    expect(readSitemap('<sitemapindex><sitemap><loc>https://k.de/s1.xml</loc></sitemap></sitemapindex>')).toEqual({ kind: 'sitemapindex', locs: ['https://k.de/s1.xml'] })
    expect(() => readSitemap('<html></html>')).toThrow(/not a sitemap/)
  })
  it('finds the Sitemap: lines', () => {
    expect(robotsSitemaps('User-agent: *\nAllow: /\nSitemap: https://k.de/sitemap.xml\nsitemap:https://k.de/b.xml')).toEqual(['https://k.de/sitemap.xml', 'https://k.de/b.xml'])
  })
  it('keeps only same-site http(s) URLs, without fragment', () => {
    expect(sameSiteUrl('/a#b', 'https://k.de/x', 'k.de')).toBe('https://k.de/a')
    expect(sameSiteUrl('https://www.k.de/a', 'https://k.de/', 'k.de')).toBe('https://www.k.de/a')
    expect(sameSiteUrl('https://evil.com/a', 'https://k.de/', 'k.de')).toBeNull()
    expect(sameSiteUrl('javascript:void(0)', 'https://k.de/', 'k.de')).toBeNull()
  })
})
