import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import Page from './+page.svelte'

const settings = { monthlyLimitEur: null, monthlyLimitUsd: 20, targetDomain: 'k.de', locationCode: null, languageCode: null, trackRanks: false, rankDepth: 20, geoEngines: [], llmResponsesModel: null }
const props = {
  data: {
    admin: true,
    status: { properties: [], google: { configured: true }, you: { connected: false }, bing: { connected: false } },
    sites: null, sitesError: null, sitesReconnect: null, bingSites: null, bingSitesError: null, prices: null, pricesError: null, sources: [],
    dfs: { connected: true, mode: 'own', login: 'ada', connectedAt: null, monthToDateUsd: 0, monthToDateEur: 0, targets: 5, activeQuestions: 3, settings },
  },
  form: null,
  params: {},
} as never

const posted = () => new FormData(page.getByTestId('seo-dfs-settings').element() as HTMLFormElement)

describe('SEO settings: the DataForSEO form shows what it will cost before Save', () => {
  it('a tick updates the month’s estimate and posts; another field’s change keeps it', async () => {
    render(Page, props)
    await expect.element(page.getByTestId('seo-dfs-ranks-estimate')).not.toBeInTheDocument()
    await page.getByRole('checkbox', { name: /Google rank daily/ }).click()
    await expect.element(page.getByTestId('seo-dfs-ranks-estimate')).toHaveTextContent('for 5 targets')
    expect(posted().get('trackRanks')).toBe('on')

    await page.getByRole('checkbox', { name: 'ChatGPT', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Google AI Overview' }).click()
    await expect.element(page.getByTestId('seo-dfs-geo-estimate')).toHaveTextContent('for 3 questions')
    expect(posted().getAll('geoEngines').sort()).toEqual(['chat_gpt_scraper', 'google_ai_overview'])

    // A native field's change re-reads the whole form: the ticks count there too.
    await page.getByTestId('seo-dfs-language').selectOptions('de')
    await expect.element(page.getByTestId('seo-dfs-ranks-estimate')).toBeInTheDocument()
    await page.getByRole('checkbox', { name: /Google rank daily/ }).click()
    await expect.element(page.getByTestId('seo-dfs-ranks-estimate')).not.toBeInTheDocument()
    expect(posted().get('trackRanks')).toBeNull()
  })
})
