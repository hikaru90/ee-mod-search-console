import { describe, expect, it } from 'vitest'
import { GW, gwPlan, HUB } from './site-fixture'
import { verdictOf, verdictText } from './verdict'

describe('verdict and outlook', () => {
  it('the real case: Google shows the hub at 88, the subpage answers it — one sentence, and the honest outlook for a page that far back', () => {
    const v = verdictOf(gwPlan())
    expect(v).toMatchObject({ shown: { url: HUB, position: 88 }, target: GW, outlookBand: 'deep', links: 1, recheckAfterDays: 56 })
    const en = verdictText(v, 'en')
    expect(en.verdict).toBe(
      'For “google workspace alternative unternehmen” Google shows /alternativen at position 88, but /alternativen/google-workspace is the page that answers it: the change adds the sections it lacks for this search and links to it from a related page.',
    )
    expect(en.outlook).toMatch(/^At position 88, changes on the page alone rarely bring it into the top 10: that takes links and mentions from other websites\./)
    expect(en.outlook).toContain('56 days')
    const de = verdictText(v, 'de')
    expect(de.verdict).toContain('zeigt Google /alternativen auf Position 88, aber /alternativen/google-workspace ist die Seite')
    expect(de.outlook).toContain('dafür braucht es Links und Erwähnungen von anderen Websites')
  })

  it('the same page shown and improved; page 1 and page 2 outlooks; title lever', () => {
    const shownGw = gwPlan({
      levers: ['title', 'content'],
      pages: [{ url: GW, title: null, fit: 'answers', keyword: { clicks: 3, impressions: 300, ctr: 0.01, position: 6.4 }, share: 1, contentRead: true }],
      linkFrom: [],
    })
    const v = verdictOf(shownGw)
    expect(v.outlookBand).toBe('page1')
    expect(verdictText(v, 'en').verdict).toBe(
      'Google shows /alternativen/google-workspace at position 6 for “google workspace alternative unternehmen”: the change rewrites its title and search description and adds the sections it lacks for this search.',
    )
    expect(verdictText(v, 'en').outlook).toMatch(/^On page 1/)
    const p2 = verdictOf({ ...shownGw, pages: [{ ...shownGw.pages[0]!, keyword: { clicks: 0, impressions: 50, ctr: 0, position: 14 } }] })
    expect(verdictText(p2, 'en').outlook).toMatch(/likely, not certain/)
  })

  it('not shown at all: the absent outlook; a new page under its parent', () => {
    const none = verdictOf(gwPlan({ pages: [] }))
    expect(none.outlookBand).toBe('absent')
    expect(verdictText(none, 'en').verdict).toMatch(/^Google shows none of your pages for “google workspace alternative unternehmen” yet, and \/alternativen\/google-workspace is the page that answers it/)
    expect(verdictText(none, 'en').outlook).toMatch(/^Google does not show your site for this search yet\. A page change alone rarely brings it into the top 10/)
    const fresh = verdictOf(
      gwPlan({ move: 'new_page', levers: ['new_page', 'internal_links'], target: null, parent: gwPlan().target, written: { newPage: { slug: 'x', title: 'Google Workspace Alternative für Unternehmen' } } }),
    )
    expect(verdictText(fresh, 'en').verdict).toBe(
      'For “google workspace alternative unternehmen” Google shows /alternativen at position 88, but no page of yours answers it: the change adds a new page under /alternativen/google-workspace, “Google Workspace Alternative für Unternehmen”, linked from a related page.',
    )
  })

  it('nothing worth doing says so plainly', () => {
    expect(verdictText(verdictOf(gwPlan({ move: 'not_worth_it', reason: 'other_website', levers: [] })), 'en')).toEqual({
      verdict: 'People who search “google workspace alternative unternehmen” are looking for another website: a change on yours would not win them.',
      outlook: 'Nothing to apply.',
    })
    expect(verdictText(verdictOf(gwPlan({ move: 'not_worth_it', reason: 'already_top', levers: [] })), 'de').verdict).toMatch(/schon unter den ersten 3/)
  })
})
