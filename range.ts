import { addDays, addMonths, assertDay } from './sync/days'
import { searchConsoleMessages, type SearchConsoleMessageKey } from './messages'
import type { Day, DayRange } from './types'

/**
 * The SEO page's date range (structure only): a preset like Search Console's own (last 7 / 28 days,
 * last 3 / 6 / 12 / 16 months) or a custom from–to. It lives in the URL (`range=3m` or
 * `from=…&to=…`), so a range is a link; the days it covers go to search_console.top_queries /
 * top_pages as from/to, the same input the CLI and the agent give.
 */

export const RANGE_PRESETS = ['7d', '28d', '3m', '6m', '12m', '16m'] as const
export type RangePreset = (typeof RANGE_PRESETS)[number]
export type RangeChoice = { kind: 'preset'; preset: RangePreset } | { kind: 'custom'; from: Day; to: Day }

export const DEFAULT_RANGE = { kind: 'preset', preset: '28d' } as const satisfies RangeChoice

const SPAN: Record<RangePreset, { days: number } | { months: number }> = {
  '7d': { days: 7 },
  '28d': { days: 28 },
  '3m': { months: 3 },
  '6m': { months: 6 },
  '12m': { months: 12 },
  '16m': { months: 16 },
}

/** A range in the URL the page cannot read: the message says what is wrong. */
export class RangeParamError extends Error {
  constructor(
    readonly key: SearchConsoleMessageKey,
    readonly params: Record<string, string> = {},
  ) {
    super(searchConsoleMessages.t(key, 'en', params))
  }
}

function dayParam(name: string, value: string): Day {
  try {
    return assertDay(value)
  } catch {
    throw new RangeParamError('sc_err_range_day', { name, value })
  }
}

export function rangeChoiceOf(params: URLSearchParams): RangeChoice {
  const preset = params.get('range')
  const from = params.get('from')
  const to = params.get('to')
  if (preset !== null && (from !== null || to !== null)) throw new RangeParamError('sc_err_range_both')
  if (preset !== null) {
    if (!(RANGE_PRESETS as readonly string[]).includes(preset))
      throw new RangeParamError('sc_err_range_unknown', { preset, presets: RANGE_PRESETS.join(', ') })
    return { kind: 'preset', preset: preset as RangePreset }
  }
  if (from === null && to === null) return DEFAULT_RANGE
  if (from === null || to === null) throw new RangeParamError('sc_err_range_from_to')
  const f = dayParam('from', from)
  const t = dayParam('to', to)
  if (f > t) throw new RangeParamError('sc_err_from_after_to', { from: f, to: t })
  return { kind: 'custom', from: f, to: t }
}

/** The days a choice covers when `last` is the newest complete day. */
export function rangeDays(choice: RangeChoice, last: Day): DayRange {
  if (choice.kind === 'custom') return { from: choice.from, to: choice.to }
  const span = SPAN[choice.preset]
  const from = 'days' in span ? addDays(last, -(span.days - 1)) : addDays(addMonths(last, -span.months), 1)
  return { from, to: last }
}

/** The URL params for a choice (the default needs none). */
export function rangeParams(choice: RangeChoice): Record<string, string> {
  if (choice.kind === 'custom') return { from: choice.from, to: choice.to }
  return choice.preset === DEFAULT_RANGE.preset ? {} : { range: choice.preset }
}

export const sameRange = (a: RangeChoice, b: RangeChoice): boolean =>
  a.kind === 'preset' && b.kind === 'preset' ? a.preset === b.preset : a.kind === 'custom' && b.kind === 'custom' && a.from === b.from && a.to === b.to
