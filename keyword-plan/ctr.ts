import type { Metrics } from '../metrics'
import type { DayRange, KeyedSums } from '../types'

/**
 * What click-through rate a result "should" get at its position, and whether a page's CTR is
 * clearly below that — the evidence for a title rewrite (plan/phase-seo-modules.md §2.3, research
 * 2026-12-14). Arithmetic only.
 *
 * - The benchmark is a blended (desktop + mobile, AI Overview presence unknown) organic CTR curve
 *   from 2025–26 Search Console studies: First Page Sage 2026 (pos. 1 = 7.1 % blended, 22.6 % without
 *   an AI answer), SE Ranking 2026 (non-branded median pos. 1 = 9.0 %), Advanced Web Ranking Q2 2026
 *   (means, higher). The studies differ 3–5× by method, so the site's own curve outranks it.
 * - The site's own curve: its non-brand queries' clicks and impressions per rounded position,
 *   pulled toward the benchmark by a prior worth PRIOR_EXPECTED_CLICKS clicks (little data → the
 *   benchmark, much data → the site's own CTR).
 * - "Clearly below": the Wilson 95 % upper bound of the observed CTR is under half the expected CTR,
 *   only with enough data (MIN_IMPRESSIONS and MIN_EXPECTED_CLICKS); otherwise not_enough_data.
 *   Below position 10 no verdict: page-2 CTR is too thin to judge (page 2 gets ≈ 0.6 % of clicks).
 */

/** Positions 1–10, blended device, AI Overview presence unknown (sources above). */
export const BENCHMARK_CTR = [0.12, 0.06, 0.04, 0.028, 0.021, 0.016, 0.013, 0.011, 0.009, 0.008] as const
/** The benchmark's weight in the site's curve, as clicks it is worth. */
export const PRIOR_EXPECTED_CLICKS = 30
/** Fewer impressions tell nothing about a CTR. */
export const MIN_IMPRESSIONS = 100
/** Fewer expected clicks (impressions × expected CTR) cannot prove a CTR "below half" (Wilson, 95 %). */
export const MIN_EXPECTED_CLICKS = 15
/** "Clearly below" = the upper bound is under this share of the expected CTR. */
export const BELOW_SHARE = 0.5
const Z95 = 1.96

/** The benchmark CTR at a (fractional) average position: log-linear between whole positions; null past 10. */
export function benchmarkCtr(position: number): number | null {
  if (!Number.isFinite(position) || position > 10.5) return null
  const p = Math.min(10, Math.max(1, position))
  const lo = Math.floor(p)
  const hi = Math.ceil(p)
  const a = BENCHMARK_CTR[lo - 1]!
  if (lo === hi) return a
  const b = BENCHMARK_CTR[hi - 1]!
  const t = p - lo
  return Math.exp((1 - t) * Math.log(a) + t * Math.log(b))
}

/** Per whole position 1–10: the site's clicks and impressions (from its query rows, one row per query). */
export type SiteCurve = { clicks: number[]; impressions: number[] }

/** The site's own curve from its non-brand query sums (`exclude`: the keyword itself and brand queries). */
export function siteCurve(queries: readonly KeyedSums[], exclude: ReadonlySet<string>): SiteCurve {
  const clicks = Array<number>(10).fill(0)
  const impressions = Array<number>(10).fill(0)
  for (const q of queries) {
    if (exclude.has(q.key) || q.impressions === 0) continue
    const pos = q.positionWeight / q.impressions
    if (pos > 10.5) continue
    const i = Math.min(10, Math.max(1, Math.round(pos))) - 1
    clicks[i]! += q.clicks
    impressions[i]! += q.impressions
  }
  return { clicks, impressions }
}

/** The expected CTR at a position: the benchmark, scaled by the site's own CTR at that whole position (shrunk toward it). */
export function expectedCtr(position: number, curve: SiteCurve | null): number | null {
  const bench = benchmarkCtr(position)
  if (bench === null) return null
  if (!curve) return bench
  const i = Math.min(10, Math.max(1, Math.round(position))) - 1
  const b = BENCHMARK_CTR[i]!
  const own = (curve.clicks[i]! + PRIOR_EXPECTED_CLICKS) / (curve.impressions[i]! + PRIOR_EXPECTED_CLICKS / b)
  return bench * (own / b)
}

/** Wilson score interval's upper bound for clicks out of impressions (95 %). */
export function wilsonUpper(clicks: number, impressions: number, z = Z95): number {
  if (impressions <= 0) return 1
  const p = clicks / impressions
  const z2 = z * z
  const centre = p + z2 / (2 * impressions)
  const margin = z * Math.sqrt((p * (1 - p)) / impressions + z2 / (4 * impressions * impressions))
  return Math.min(1, (centre + margin) / (1 + z2 / impressions))
}

export type CtrVerdict = 'below' | 'normal' | 'not_enough_data' | 'not_applicable'

export type CtrCheck = {
  verdict: CtrVerdict
  /** The CTR expected at the page's position for this site (null: not on page 1, or a brand search). */
  expected: number | null
  /** The highest CTR the observed clicks are still consistent with (Wilson 95 %); null without impressions. */
  observedUpper: number | null
}

/** Is this page's CTR for the keyword clearly below what its position should give? Brand searches have their own baseline: not judged. */
export function ctrCheck(m: Metrics | null, curve: SiteCurve | null, brand: boolean): CtrCheck {
  if (!m || m.position === null || m.impressions === 0) return { verdict: 'not_applicable', expected: null, observedUpper: null }
  const observedUpper = wilsonUpper(m.clicks, m.impressions)
  const expected = brand ? null : expectedCtr(m.position, curve)
  if (expected === null) return { verdict: 'not_applicable', expected: null, observedUpper }
  if (m.impressions < MIN_IMPRESSIONS || m.impressions * expected < MIN_EXPECTED_CLICKS) return { verdict: 'not_enough_data', expected, observedUpper }
  return { verdict: observedUpper < BELOW_SHARE * expected ? 'below' : 'normal', expected, observedUpper }
}

/**
 * Known faults in Google's own numbers a range can cross (research 2026-12-14):
 *  - impressions over-counted by a logging error from 2025-05-13 to 2026-04-27 (clicks right, so CTR too low; Google did not correct it);
 *  - mid-September 2025 Google dropped the num=100 results parameter: scraper impressions vanished, average positions shifted.
 */
export const IMPRESSION_OVERCOUNT: DayRange = { from: '2025-05-13', to: '2026-04-27' }
export const NUM100_CHANGE = '2025-09-10'

export type DataWarning = 'impressions_overcounted' | 'num100_change'

export function dataWarnings(range: DayRange): DataWarning[] {
  const out: DataWarning[] = []
  if (range.from <= IMPRESSION_OVERCOUNT.to && range.to >= IMPRESSION_OVERCOUNT.from) out.push('impressions_overcounted')
  if (range.from < NUM100_CHANGE && range.to >= NUM100_CHANGE) out.push('num100_change')
  return out
}
