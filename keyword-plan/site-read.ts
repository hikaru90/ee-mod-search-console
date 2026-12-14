/**
 * What the keyword plan reads of the site itself: every page Google may show, at the address it
 * stands for, with its title, headings and text, and the links pages make in their own content.
 * The source is the SEO module's site inventory (a crawl of the sitemap and Google's URLs;
 * site/), whose page and link rows `fromSiteInventory` takes
 * structurally (only the fields it reads), so its specs build rows without the crawl's other fields.
 */

/** One address for the same page: no trailing slash, no fragment, the host in lower case. Not a URL → as given. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url)
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : ''
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`
  } catch {
    return url
  }
}

export type SiteReadPage = {
  /** The address the page stands for (its canonical, else where fetching ended), urlKey-normalized. */
  url: string
  title: string | null
  /** H1 first, then the H2s. */
  headings: string[]
  text: string
}

export type SiteRead = {
  /** When the reading was taken (its newest page): how stale the text may be. */
  readAt: Date
  /** Pages Google may show (read, 2xx, not noindex, their own canonical). */
  pages: SiteReadPage[]
  /** Every other address of a page → the address it stands for (redirects, canonicals), urlKey-normalized. */
  aliases: ReadonlyMap<string, string>
  /** Addresses Google should not show (noindex, errors, non-2xx), urlKey-normalized: never a candidate. */
  excluded: ReadonlySet<string>
  /** Links in pages' own content (site navigation, header and footer left out), between page addresses. */
  links: { fromUrl: string; toUrl: string; anchor: string }[]
}

/** The inventory's page row (modules/search-console/site/types.ts SitePage), as far as the plan reads it. */
export type InventoryPage = {
  url: string
  finalUrl: string | null
  statusCode: number | null
  canonical: string | null
  noindex: boolean
  title: string | null
  h1: string | null
  h2s: string[]
  mainText: string
  error: string | null
  fetchedAt: Date
}

/** The inventory's link row (SiteLink). */
export type InventoryLink = { fromUrl: string; toUrl: string; anchor: string; nofollow: boolean; inChrome: boolean }

/** A page Google may show: read, 2xx, not noindex, its own canonical (or none) — the inventory's indexable(). */
function indexable(p: InventoryPage): boolean {
  return p.error === null && p.statusCode !== null && p.statusCode >= 200 && p.statusCode < 300 && !p.noindex && (p.canonical === null || p.canonical === (p.finalUrl ?? p.url))
}

/** The site reading from the inventory's last reading; null when the site was never read. */
export function fromSiteInventory(pages: readonly InventoryPage[], links: readonly InventoryLink[]): SiteRead | null {
  if (pages.length === 0) return null
  const standsFor = (p: InventoryPage) => urlKey(p.canonical ?? p.finalUrl ?? p.url)
  const aliases = new Map<string, string>()
  const excluded = new Set<string>()
  const read = new Map<string, SiteReadPage>()
  for (const p of pages) {
    const key = standsFor(p)
    for (const other of [p.url, p.finalUrl]) if (other && urlKey(other) !== key) aliases.set(urlKey(other), key)
    if (indexable(p)) {
      if (!read.has(key)) read.set(key, { url: key, title: p.title, headings: [p.h1, ...p.h2s].filter((h): h is string => !!h), text: p.mainText })
    } else if (p.error !== null || p.noindex || p.statusCode === null || p.statusCode < 200 || p.statusCode >= 300) {
      excluded.add(urlKey(p.url))
      if (p.finalUrl) excluded.add(urlKey(p.finalUrl))
    }
  }
  const at = (url: string) => {
    const k = urlKey(url)
    return aliases.get(k) ?? k
  }
  return {
    readAt: pages.reduce((a, p) => (p.fetchedAt > a ? p.fetchedAt : a), pages[0]!.fetchedAt),
    pages: [...read.values()],
    aliases,
    excluded,
    links: links.filter((l) => !l.inChrome).map((l) => ({ fromUrl: at(l.fromUrl), toUrl: at(l.toUrl), anchor: l.anchor })),
  }
}
