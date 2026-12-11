import { describe, expect, it } from 'vitest'
import { DEFAULT_RANGE, rangeChoiceOf, rangeDays, rangeParams, RangeParamError } from './range'

const q = (s: string) => new URLSearchParams(s)

describe('rangeChoiceOf', () => {
  it('is the last 28 days when the URL names no range', () => {
    expect(rangeChoiceOf(q(''))).toEqual(DEFAULT_RANGE)
    expect(DEFAULT_RANGE).toEqual({ kind: 'preset', preset: '28d' })
  })

  it('reads a preset', () => {
    expect(rangeChoiceOf(q('range=3m'))).toEqual({ kind: 'preset', preset: '3m' })
  })

  it('refuses a preset it does not know', () => {
    expect(() => rangeChoiceOf(q('range=2y'))).toThrow(RangeParamError)
  })

  it('reads a custom range', () => {
    expect(rangeChoiceOf(q('from=2026-10-01&to=2026-10-31'))).toEqual({ kind: 'custom', from: '2026-10-01', to: '2026-10-31' })
  })

  it('refuses half a custom range, a non-day, and from after to', () => {
    expect(() => rangeChoiceOf(q('from=2026-10-01'))).toThrow(RangeParamError)
    expect(() => rangeChoiceOf(q('from=2026-02-30&to=2026-03-01'))).toThrow(RangeParamError)
    expect(() => rangeChoiceOf(q('from=2026-10-31&to=2026-10-01'))).toThrow(RangeParamError)
  })

  it('refuses a preset and a custom range together', () => {
    expect(() => rangeChoiceOf(q('range=7d&from=2026-10-01&to=2026-10-31'))).toThrow(RangeParamError)
  })
})

describe('rangeDays', () => {
  const last = '2026-12-10'

  it('counts day presets back from the last complete day, inclusive', () => {
    expect(rangeDays({ kind: 'preset', preset: '7d' }, last)).toEqual({ from: '2026-12-04', to: last })
    expect(rangeDays({ kind: 'preset', preset: '28d' }, last)).toEqual({ from: '2026-11-13', to: last })
  })

  it('counts month presets in calendar months', () => {
    expect(rangeDays({ kind: 'preset', preset: '3m' }, last)).toEqual({ from: '2026-09-11', to: last })
    expect(rangeDays({ kind: 'preset', preset: '16m' }, last)).toEqual({ from: '2025-08-11', to: last })
  })

  it('keeps a custom range as given', () => {
    expect(rangeDays({ kind: 'custom', from: '2026-10-01', to: '2026-10-31' }, last)).toEqual({ from: '2026-10-01', to: '2026-10-31' })
  })
})

describe('rangeParams', () => {
  it('leaves the default out of the URL', () => {
    expect(rangeParams(DEFAULT_RANGE)).toEqual({})
  })

  it('names a preset or a custom range', () => {
    expect(rangeParams({ kind: 'preset', preset: '6m' })).toEqual({ range: '6m' })
    expect(rangeParams({ kind: 'custom', from: '2026-10-01', to: '2026-10-31' })).toEqual({ from: '2026-10-01', to: '2026-10-31' })
  })
})
