import type { KeyedSums, Sums } from './types'

/**
 * The maths of search numbers, in one place. Rows are summed (clicks, impressions and
 * position × impressions); CTR and average position are only ever derived from sums.
 */

export type Metrics = {
  clicks: number
  impressions: number
  /** clicks / impressions; null when nothing was shown. */
  ctr: number | null
  /** Impressions-weighted average position (1 = top); null when nothing was shown. */
  position: number | null
}

type Row = { clicks: number; impressions: number; position: number }

export const emptySums = (): Sums => ({ clicks: 0, impressions: 0, positionWeight: 0 })

function assertCount(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new Error(`Search Console row: ${name} must be a finite number ≥ 0, got ${value}`)
}

export function addRow(sums: Sums, row: Row): Sums {
  assertCount('clicks', row.clicks)
  assertCount('impressions', row.impressions)
  assertCount('position', row.position)
  return {
    clicks: sums.clicks + row.clicks,
    impressions: sums.impressions + row.impressions,
    positionWeight: sums.positionWeight + row.position * row.impressions,
  }
}

export const sumRows = (rows: Row[]): Sums => rows.reduce(addRow, emptySums())

export function addSums(a: Sums, b: Sums): Sums {
  return { clicks: a.clicks + b.clicks, impressions: a.impressions + b.impressions, positionWeight: a.positionWeight + b.positionWeight }
}

export function finalize(sums: Sums): Metrics {
  if (sums.impressions === 0) return { clicks: sums.clicks, impressions: 0, ctr: null, position: null }
  return {
    clicks: sums.clicks,
    impressions: sums.impressions,
    ctr: sums.clicks / sums.impressions,
    position: sums.positionWeight / sums.impressions,
  }
}

export type Change = {
  key: string
  before: Metrics
  after: Metrics
  clicksChange: number
  impressionsChange: number
  /** after − before: negative means it moved up (closer to 1). null when either period has no impressions. */
  positionChange: number | null
}

/** Ordered for a ranking: by click change, then impression change (both by size), then key. */
function bySize(a: Change, b: Change): number {
  return (
    Math.abs(b.clicksChange) - Math.abs(a.clicksChange) ||
    Math.abs(b.impressionsChange) - Math.abs(a.impressionsChange) ||
    a.key.localeCompare(b.key)
  )
}

/**
 * What rose and what fell from `before` to `after` (one row per key, e.g. per query or page): by
 * the change in clicks. Keys whose clicks did not change are in neither list. `limit` per list.
 */
export function changesBetween(before: KeyedSums[], after: KeyedSums[], limit: number): { rose: Change[]; fell: Change[] } {
  const prev = new Map(before.map((r) => [r.key, r]))
  const next = new Map(after.map((r) => [r.key, r]))
  const keys = new Set([...prev.keys(), ...next.keys()])
  const all: Change[] = []
  for (const key of keys) {
    const b = finalize(prev.get(key) ?? emptySums())
    const a = finalize(next.get(key) ?? emptySums())
    all.push({
      key,
      before: b,
      after: a,
      clicksChange: a.clicks - b.clicks,
      impressionsChange: a.impressions - b.impressions,
      positionChange: a.position === null || b.position === null ? null : a.position - b.position,
    })
  }
  return {
    rose: all.filter((c) => c.clicksChange > 0).sort(bySize).slice(0, limit),
    fell: all.filter((c) => c.clicksChange < 0).sort(bySize).slice(0, limit),
  }
}
