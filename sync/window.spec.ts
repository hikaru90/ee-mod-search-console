import { describe, expect, it } from 'vitest'
import { addDays, addMonths, dayCount, dayIn, daysBetween } from './days'
import { lastCompleteDay, syncWindow } from './window'

// 2026-12-09 10:00 UTC = 02:00 on Dec 9 in Los Angeles: Google's yesterday is Dec 8.
const NOW = new Date('2026-12-09T10:00:00Z')

describe('days', () => {
  it('adds days across months and leap years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
  })

  it('adds months clamped to the month end', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addMonths('2026-12-08', -16)).toBe('2025-08-08')
  })

  it('lists inclusive day ranges', () => {
    expect(daysBetween('2026-12-06', '2026-12-08')).toEqual(['2026-12-06', '2026-12-07', '2026-12-08'])
    expect(daysBetween('2026-12-09', '2026-12-08')).toEqual([])
  })

  it('rejects what is not a day', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(/Not a day/)
    expect(() => addDays('yesterday', 1)).toThrow(/Not a day/)
  })

  it('reads the calendar day in a time zone', () => {
    expect(dayIn(NOW, 'America/Los_Angeles')).toBe('2026-12-09')
    expect(dayIn(new Date('2026-12-09T05:00:00Z'), 'America/Los_Angeles')).toBe('2026-12-08')
  })
})

describe('sync window', () => {
  it('ends on Google’s yesterday (Pacific time), not the UTC one', () => {
    expect(lastCompleteDay(NOW)).toBe('2026-12-08')
    // 05:00 UTC Dec 9 is still Dec 8 in Los Angeles: yesterday there is Dec 7.
    expect(lastCompleteDay(new Date('2026-12-09T05:00:00Z'))).toBe('2026-12-07')
  })

  it('first run backfills the 16 months Google keeps, ending yesterday', () => {
    const w = syncWindow(NOW, null)
    expect(w).toEqual({ kind: 'backfill', from: '2025-08-09', to: '2026-12-08' })
    expect(dayCount(w.from, w.to)).toBe(487)
  })

  it('a run the day after re-pulls the last 3 days', () => {
    expect(syncWindow(NOW, '2026-12-07')).toEqual({ kind: 'incremental', from: '2026-12-06', to: '2026-12-08' })
  })

  it('a second run on the same day still re-pulls the last 3 days', () => {
    expect(syncWindow(NOW, '2026-12-08')).toEqual({ kind: 'incremental', from: '2026-12-06', to: '2026-12-08' })
  })

  it('missed runs catch up from the day after the last stored day', () => {
    expect(syncWindow(NOW, '2026-11-20')).toEqual({ kind: 'incremental', from: '2026-11-21', to: '2026-12-08' })
  })

  it('an interrupted backfill resumes where it stopped', () => {
    expect(syncWindow(NOW, '2025-12-31')).toEqual({ kind: 'incremental', from: '2026-01-01', to: '2026-12-08' })
  })

  it('offline longer than 16 months: resumes at Google’s oldest day, not before', () => {
    expect(syncWindow(NOW, '2024-01-01')).toEqual({ kind: 'incremental', from: '2025-08-09', to: '2026-12-08' })
  })
})
