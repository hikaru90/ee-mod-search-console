import { describe, expect, it } from 'vitest'
import { fromSiteInventory, type InventoryLink, type InventoryPage } from './site-read'

const AT = new Date('2026-12-09T06:00:00Z')
const inv = (url: string, more: Partial<InventoryPage> = {}): InventoryPage => ({
  url, finalUrl: url, statusCode: 200, canonical: null, noindex: false, title: 'T', h1: 'H1', h2s: ['A', 'B'], mainText: 'text', error: null, fetchedAt: AT, ...more,
})
const link = (fromUrl: string, toUrl: string, inChrome = false): InventoryLink => ({ fromUrl, toUrl, anchor: 'a', nofollow: false, inChrome })

describe('fromSiteInventory', () => {
  it('is null for a site never read', () => {
    expect(fromSiteInventory([], [])).toBeNull()
  })

  it('keeps pages Google may show at the address they stand for; redirects and canonicals become aliases; noindex, errors and non-2xx are excluded', () => {
    const later = new Date('2026-12-09T07:00:00Z')
    const read = fromSiteInventory(
      [
        inv('https://k.de/a/'),
        inv('https://k.de/a?utm=x', { canonical: 'https://k.de/a/' }),
        inv('http://k.de/old', { finalUrl: 'https://k.de/new', fetchedAt: later }),
        inv('https://k.de/no', { noindex: true }),
        inv('https://k.de/gone', { statusCode: 404 }),
        inv('https://k.de/err', { error: 'timeout', statusCode: null, finalUrl: null }),
      ],
      [link('https://k.de/new', 'https://k.de/a?utm=x'), link('https://k.de/new', 'https://k.de/a', true)],
    )!
    expect(read.readAt).toEqual(later)
    expect(read.pages).toEqual([
      { url: 'https://k.de/a', title: 'T', headings: ['H1', 'A', 'B'], text: 'text' },
      { url: 'https://k.de/new', title: 'T', headings: ['H1', 'A', 'B'], text: 'text' },
    ])
    expect([...read.aliases]).toEqual([['https://k.de/a?utm=x', 'https://k.de/a'], ['http://k.de/old', 'https://k.de/new']])
    expect([...read.excluded].sort()).toEqual(['https://k.de/err', 'https://k.de/gone', 'https://k.de/no'])
    // Content links only, between the addresses pages stand for.
    expect(read.links).toEqual([{ fromUrl: 'https://k.de/new', toUrl: 'https://k.de/a', anchor: 'a' }])
  })
})
