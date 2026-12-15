import { describe, expect, it } from 'vitest'
import { chargeRate, charged, DFS_PRICES_USD, geoAskUsd, geoMonthUsd, numbersUsd, rankCheckUsd, ranksMonthUsd, researchUsd, WEEKS_PER_MONTH } from './prices'

/** The one price table (dataforseo.com/pricing, 2026-12-15) and the estimates every paid button shows. */

describe('DataForSEO prices', () => {
  it('research: the Labs task plus one item per idea; at most also the seeds’ own numbers', () => {
    expect(researchUsd(100, 0).ideas).toBeCloseTo(0.024)
    expect(researchUsd(100, 3).most).toBeCloseTo(0.024 + 0.09 + 0.012 + 3 * 0.00012)
  })

  it('numbers: one Google Ads task and one Labs difficulty task per 1,000 keywords, plus an item each', () => {
    expect(numbersUsd(0)).toBe(0)
    expect(numbersUsd(1)).toBeCloseTo(0.09 + 0.012 + 0.00012)
    expect(numbersUsd(1001)).toBeCloseTo(2 * (0.09 + 0.012) + 1001 * 0.00012)
  })

  it('ranks: one SERP price per 10 results, depth rounded up; a month is 30 daily checks', () => {
    expect(rankCheckUsd(10)).toBeCloseTo(0.0006)
    expect(rankCheckUsd(30)).toBeCloseTo(0.0018)
    expect(ranksMonthUsd(100, 10)).toBeCloseTo(1.8)
  })

  it('GEO: each engine its own price, asked weekly', () => {
    expect(geoAskUsd('chat_gpt_scraper')).toBe(DFS_PRICES_USD.llmScraperResult)
    expect(geoAskUsd('google_ai_overview')).toBeCloseTo(0.1 + 10 * 0.001)
    expect(geoAskUsd('chat_gpt_responses')).toBeCloseTo(0.0006 + 0.002)
    expect(geoMonthUsd(5, ['chat_gpt_scraper', 'google_ai_overview'])).toBeCloseTo(5 * (0.004 + 0.11) * WEEKS_PER_MONTH)
  })

  it('charged: own pays DataForSEO’s USD price; managed is EUR at markup × rate; never below a cent when it costs anything', () => {
    const own = chargeRate('own', null)!
    expect(own).toEqual({ mode: 'own', currency: 'USD', factor: 1 })
    expect(chargeRate('managed', null)).toBeNull()
    const managed = chargeRate('managed', { markup: 1.2, usdToEur: 0.9 })!
    expect(managed).toMatchObject({ currency: 'EUR' })
    expect(managed.factor).toBeCloseTo(1.08)
    expect(charged(1, managed)).toBe(1.08)
    expect(charged(0.0006, managed)).toBe(0.01)
    expect(charged(0, managed)).toBe(0)
  })
})
