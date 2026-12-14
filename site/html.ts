import { parseHTML } from 'linkedom'
import type { SiteLink } from './types'

/**
 * One HTML page read into the inventory's fields (structure only: elements and attributes, no meaning).
 *
 *  - title, <meta name="description">, <link rel="canonical"> (absolute), <html lang>,
 *    noindex from <meta name="robots"|"googlebot"> or the X-Robots-Tag header;
 *  - the first <h1>, every <h2> in order;
 *  - main text: the <main> element (else <article>, else <body>) without script, style, noscript,
 *    template, svg, nav, header, footer, aside, form; block elements kept apart by a space; whitespace
 *    collapsed; words = whitespace-separated tokens;
 *  - links: every <a href> to the same site (host equal ignoring a leading www.), absolute, without
 *    #fragment, http(s) only; anchor = its text (else an image's alt, else aria-label/title);
 *    nofollow from rel; inChrome = inside nav/header/footer.
 */

export type ReadHtml = {
  title: string | null
  metaDescription: string | null
  canonical: string | null
  noindex: boolean
  lang: string | null
  h1: string | null
  h2s: string[]
  mainText: string
  wordCount: number
  links: Omit<SiteLink, 'fromUrl'>[]
}

const STRIP = 'script, style, noscript, template, svg, nav, header, footer, aside, form'
const CHROME = 'nav, header, footer'
/** Elements whose text stands apart from its neighbours (a space around each, so `<h2>A</h2><p>B` reads "A B"). */
const BLOCKS = 'address, article, blockquote, br, dd, div, dl, dt, figcaption, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, section, table, td, th, tr, ul'

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()
const orNull = (s: string): string | null => (s === '' ? null : s)

/** Hostname without a leading `www.`, lower case. */
export const siteHost = (host: string): string => host.toLowerCase().replace(/^www\./, '')

/** An href as an absolute same-site http(s) URL without fragment; null for anything else. */
export function sameSiteUrl(href: string, base: string, host: string): string | null {
  let u: URL
  try {
    u = new URL(href, base)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (siteHost(u.hostname) !== host) return null
  u.hash = ''
  return u.toString()
}

const robotsNoindex = (v: string | null | undefined): boolean =>
  (v ?? '')
    .toLowerCase()
    .split(/[,\s]+/)
    .some((t) => t === 'noindex' || t === 'none')

export function readHtml(html: string, opts: { url: string; xRobotsTag: string | null }): ReadHtml {
  const { document } = parseHTML(html)
  const host = siteHost(new URL(opts.url).hostname)
  const meta = (name: string) =>
    [...document.querySelectorAll('meta[name]')].find((m) => (m.getAttribute('name') ?? '').toLowerCase() === name)?.getAttribute('content') ?? null

  const canonicalHref = [...document.querySelectorAll('link[rel]')].find((l) => (l.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))?.getAttribute('href')
  let canonical: string | null = null
  if (canonicalHref) {
    try {
      const c = new URL(canonicalHref, opts.url)
      c.hash = ''
      canonical = c.toString()
    } catch {
      canonical = null
    }
  }

  const links: ReadHtml['links'] = []
  for (const a of document.querySelectorAll('a[href]')) {
    const to = sameSiteUrl(a.getAttribute('href') ?? '', opts.url, host)
    if (!to) continue
    const img = a.querySelector('img[alt]')
    const anchor = clean(a.textContent) || clean(img?.getAttribute('alt')) || clean(a.getAttribute('aria-label')) || clean(a.getAttribute('title'))
    links.push({
      toUrl: to,
      anchor,
      nofollow: (a.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('nofollow'),
      inChrome: a.closest(CHROME) !== null,
    })
  }

  const root = document.querySelector('main') ?? document.querySelector('article') ?? document.body
  let mainText = ''
  if (root) {
    const copy = root.cloneNode(true) as Element
    for (const el of copy.querySelectorAll(STRIP)) el.remove()
    for (const el of copy.querySelectorAll(BLOCKS)) {
      el.before(document.createTextNode(' '))
      el.after(document.createTextNode(' '))
    }
    mainText = clean(copy.textContent)
  }

  return {
    title: orNull(clean(document.querySelector('title')?.textContent)),
    metaDescription: orNull(clean(meta('description'))),
    canonical,
    noindex: robotsNoindex(meta('robots')) || robotsNoindex(meta('googlebot')) || robotsNoindex(opts.xRobotsTag),
    lang: orNull(clean(document.documentElement?.getAttribute('lang'))),
    h1: orNull(clean(document.querySelector('h1')?.textContent)),
    h2s: [...document.querySelectorAll('h2')].map((h) => clean(h.textContent)).filter((t) => t !== ''),
    mainText,
    wordCount: mainText === '' ? 0 : mainText.split(' ').length,
    links,
  }
}

/** The <loc> URLs of a sitemap: `urlset` = pages, `sitemapindex` = more sitemaps. */
export function readSitemap(xml: string): { kind: 'urlset' | 'sitemapindex'; locs: string[] } {
  const { document } = parseHTML(`<root>${xml.replace(/^\s*<\?xml[^>]*\?>/, '')}</root>`)
  const index = document.querySelector('sitemapindex')
  const set = document.querySelector('urlset')
  if (!index && !set) throw new Error('not a sitemap (no <urlset> or <sitemapindex>)')
  const locs = [...(index ?? set)!.querySelectorAll('loc')].map((l) => clean(l.textContent)).filter((s) => s !== '')
  return { kind: index ? 'sitemapindex' : 'urlset', locs }
}

/** The `Sitemap:` lines of a robots.txt (absolute URLs). */
export function robotsSitemaps(robots: string): string[] {
  return robots
    .split(/\r?\n/)
    .map((l) => /^\s*sitemap\s*:\s*(\S+)/i.exec(l)?.[1])
    .filter((s): s is string => s !== undefined)
}
