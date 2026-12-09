import type { Day } from '../types'

/** Calendar-day arithmetic on YYYY-MM-DD strings (no time zones: a Day is a label). */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parts(day: Day): [number, number, number] {
  const m = DAY_RE.exec(day)
  if (!m) throw new Error(`Not a day (YYYY-MM-DD): ${day}`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const check = new Date(Date.UTC(y, mo - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) throw new Error(`Not a day: ${day}`)
  return [y, mo, d]
}

const fmt = (t: Date): Day => t.toISOString().slice(0, 10)

export function assertDay(day: string): Day {
  parts(day)
  return day
}

export function addDays(day: Day, n: number): Day {
  const [y, m, d] = parts(day)
  return fmt(new Date(Date.UTC(y, m - 1, d + n)))
}

/** The same day `n` months away, clamped to the month's last day (Mar 31 − 1 month = Feb 28/29). */
export function addMonths(day: Day, n: number): Day {
  const [y, m, d] = parts(day)
  const lastOfTarget = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate()
  return fmt(new Date(Date.UTC(y, m - 1 + n, Math.min(d, lastOfTarget))))
}

/** Inclusive list of days from `from` to `to` (empty when from > to). */
export function daysBetween(from: Day, to: Day): Day[] {
  const out: Day[] = []
  for (let d = assertDay(from); d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

/** Number of days from `from` to `to`, inclusive. */
export const dayCount = (from: Day, to: Day): number => daysBetween(from, to).length

/** The calendar day of instant `at` in `timeZone`. */
export function dayIn(at: Date, timeZone: string): Day {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at)
  const get = (type: string) => p.find((x) => x.type === type)?.value
  const day = `${get('year')}-${get('month')}-${get('day')}`
  return assertDay(day)
}
