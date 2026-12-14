import { describe, expect, it } from 'vitest'
import type { Metrics } from '../metrics'
import { benchmarkCtr, BENCHMARK_CTR, ctrCheck, dataWarnings, expectedCtr, siteCurve, wilsonUpper } from './ctr'

const m = (position: number, impressions: number, clicks: number): Metrics => ({ clicks, impressions, ctr: impressions ? clicks / impressions : null, position })

describe('benchmarkCtr', () => {
  it('is the table at whole positions, log-linear between them, none past page 1', () => {
    expect(benchmarkCtr(1)).toBe(0.12)
    expect(benchmarkCtr(0.6)).toBe(0.12)
    expect(benchmarkCtr(1.5)).toBeCloseTo(Math.sqrt(0.12 * 0.06), 10)
    expect(benchmarkCtr(10.4)).toBe(BENCHMARK_CTR[9])
    expect(benchmarkCtr(11)).toBeNull()
  })
})

describe('the site’s own curve', () => {
  it('buckets non-excluded queries by rounded position; little data stays near the benchmark, much data moves to the site', () => {
    const q = (key: string, clicks: number, impressions: number, position: number) => ({ key, clicks, impressions, positionWeight: position * impressions })
    const curve = siteCurve([q('brand', 900, 1000, 1), q('a', 30, 1000, 1.2), q('b', 1, 10, 30)], new Set(['brand']))
    expect(curve.impressions[0]).toBe(1000)
    expect(curve.clicks[0]).toBe(30)
    // 30 clicks of 1000 at #1 (3 %) with a prior worth 30 clicks at 12 % (250 impressions): (30+30)/(1000+250) = 4.8 %.
    expect(expectedCtr(1, curve)).toBeCloseTo(60 / 1250, 10)
    expect(expectedCtr(2, curve)).toBe(0.06) // no site data at #2: the benchmark
    expect(expectedCtr(1, null)).toBe(0.12)
  })
})

describe('wilsonUpper', () => {
  it('bounds a CTR from above (95 %)', () => {
    expect(wilsonUpper(0, 100)).toBeCloseTo(0.037, 3)
    expect(wilsonUpper(10, 100)).toBeCloseTo(0.174, 3)
    expect(wilsonUpper(0, 0)).toBe(1)
  })
})

describe('ctrCheck', () => {
  it('is below only when the bound proves it, with enough data; brand searches and page 2 are not judged', () => {
    expect(ctrCheck(m(1, 2000, 20), null, false).verdict).toBe('below') // 1 % at #1, expected 12 %
    expect(ctrCheck(m(1, 2000, 200), null, false).verdict).toBe('normal')
    expect(ctrCheck(m(5, 300, 0), null, false).verdict).toBe('not_enough_data') // 300 × 2.1 % = 6.3 expected clicks
    expect(ctrCheck(m(1, 80, 0), null, false).verdict).toBe('not_enough_data')
    expect(ctrCheck(m(1, 2000, 20), null, true)).toMatchObject({ verdict: 'not_applicable', expected: null })
    expect(ctrCheck(m(14, 5000, 0), null, false).verdict).toBe('not_applicable')
    expect(ctrCheck(null, null, false).verdict).toBe('not_applicable')
  })
})

describe('dataWarnings', () => {
  it('names the known faults a range crosses', () => {
    expect(dataWarnings({ from: '2026-09-01', to: '2026-11-30' })).toEqual([])
    expect(dataWarnings({ from: '2026-03-01', to: '2026-05-30' })).toEqual(['impressions_overcounted'])
    expect(dataWarnings({ from: '2025-08-01', to: '2025-10-30' })).toEqual(['impressions_overcounted', 'num100_change'])
  })
})
