import type { BingClient } from '../api/bing'
import type { SearchAnalyticsDimension, SearchAnalyticsRow, SearchConsoleClient } from '../api/client'
import { ROW_LIMIT, SYNC_CHUNK_DAYS, type Day, type DayRange, type PageDayRow, type QueryDayRow, type SearchConsoleProperty, type SearchConsoleStore } from '../types'
import { pullBing } from './bing'
import { daysBetween } from './days'
import { chunkRange, lastCompleteDay, syncWindows, type SyncOrder, type SyncWindow } from './window'

/**
 * One property's sync: the segments of its plan (window.ts) in chunks of up to SYNC_CHUNK_DAYS.
 * Backfills run newest-first so the default 28-day view has numbers after the first chunk while
 * older history fills in behind it; incremental/catch-up runs oldest-first. Each chunk is two
 * Search Analytics requests — page totals (page,date) and query rows
 * (page,query,date[,country][,device]) — and bisects automatically down to one day if a multi-day
 * chunk hits ROW_LIMIT so large properties are never truncated. Each day in the chunk is persisted
 * via store.replaceDay, so re-pulled days replace what was stored and an interrupted backfill
 * resumes without gaps.
 *
 * A failure stops the run at that chunk, is recorded on the property (search_console.status shows it)
 * and is thrown: nothing is skipped silently.
 *
 * A Bing property (engine 'bing') syncs differently: Bing answers its whole history (about 6 months)
 * in every call, so each run stores every day Bing gives (sync/bing.ts), replacing what was stored for
 * those days; the window is the first and last day Bing gave (Google's yesterday when Bing gave none).
 */

export type SyncDeps = {
  now: () => Date
  store: SearchConsoleStore
  /** The API client for a property, reading through its OAuth connection (host OAuth service). */
  clientFor: (property: SearchConsoleProperty) => SearchConsoleClient
  /** The Bing client on the company's Bing key; rejects (not connected) when there is none. */
  bingClient: () => Promise<BingClient>
}

export type SyncOutcome =
  | { status: 'busy'; propertyId: string }
  | { status: 'synced'; propertyId: string; window: SyncWindow; days: number; pageRows: number; queryRows: number }

function keyIndex(dimensions: SearchAnalyticsDimension[], name: SearchAnalyticsDimension): number {
  const i = dimensions.indexOf(name)
  if (i < 0) throw new Error(`dimension ${name} not requested`)
  return i
}

function assertDayInRange(row: SearchAnalyticsRow, i: number, range: DayRange): Day {
  const day = row.keys[i]
  if (day < range.from || day > range.to) {
    const asked = range.from === range.to ? range.from : `${range.from}..${range.to}`
    throw new Error(`Search Console returned a row of ${day} for the request of ${asked}`)
  }
  return day
}

type RangePull =
  | { saturated: true }
  | { saturated: false; pagesByDay: Map<Day, PageDayRow[]>; queriesByDay: Map<Day, QueryDayRow[]> }

export async function pullRange(client: SearchConsoleClient, property: SearchConsoleProperty, range: DayRange): Promise<RangePull> {
  const base = { startDate: range.from, endDate: range.to, type: 'web' as const, dataState: 'all' as const }

  const pageDims: SearchAnalyticsDimension[] = ['page', 'date']
  const pageRows = await client.searchAnalytics(property.siteUrl, { ...base, dimensions: pageDims })
  if (range.from < range.to && pageRows.length >= ROW_LIMIT) return { saturated: true }

  const queryDims: SearchAnalyticsDimension[] = [
    'page',
    'query',
    'date',
    ...(property.queryDimensions.country ? (['country'] as const) : []),
    ...(property.queryDimensions.device ? (['device'] as const) : []),
  ]
  const queryRows = await client.searchAnalytics(property.siteUrl, { ...base, dimensions: queryDims })
  if (range.from < range.to && queryRows.length >= ROW_LIMIT) return { saturated: true }

  const pageDateIdx = keyIndex(pageDims, 'date')
  const pageUrlIdx = keyIndex(pageDims, 'page')
  const pagesByDay = new Map<Day, PageDayRow[]>()
  for (const r of pageRows) {
    const day = assertDayInRange(r, pageDateIdx, range)
    const list = pagesByDay.get(day) ?? []
    list.push({ day, page: r.keys[pageUrlIdx], clicks: r.clicks, impressions: r.impressions, position: r.position })
    pagesByDay.set(day, list)
  }

  const queryDateIdx = keyIndex(queryDims, 'date')
  const queryUrlIdx = keyIndex(queryDims, 'page')
  const queryTextIdx = keyIndex(queryDims, 'query')
  const countryIdx = property.queryDimensions.country ? keyIndex(queryDims, 'country') : -1
  const deviceIdx = property.queryDimensions.device ? keyIndex(queryDims, 'device') : -1
  const queriesByDay = new Map<Day, QueryDayRow[]>()
  for (const r of queryRows) {
    const day = assertDayInRange(r, queryDateIdx, range)
    const list = queriesByDay.get(day) ?? []
    list.push({
      day,
      page: r.keys[queryUrlIdx],
      query: r.keys[queryTextIdx],
      country: countryIdx >= 0 ? r.keys[countryIdx] : null,
      device: deviceIdx >= 0 ? r.keys[deviceIdx] : null,
      clicks: r.clicks,
      impressions: r.impressions,
      position: r.position,
    })
    queriesByDay.set(day, list)
  }

  return { saturated: false, pagesByDay, queriesByDay }
}

async function syncRange(
  client: SearchConsoleClient,
  store: SearchConsoleStore,
  property: SearchConsoleProperty,
  range: DayRange,
  order: SyncOrder,
): Promise<{ days: number; pageRows: number; queryRows: number }> {
  const pulled = await pullRange(client, property, range)
  if (pulled.saturated) {
    const allDays = daysBetween(range.from, range.to)
    const mid = Math.floor(allDays.length / 2)
    const left: DayRange = { from: allDays[0], to: allDays[mid - 1] }
    const right: DayRange = { from: allDays[mid], to: allDays[allDays.length - 1] }
    const halves = order === 'newest-first' ? [right, left] : [left, right]
    let days = 0
    let pageRows = 0
    let queryRows = 0
    for (const half of halves) {
      const part = await syncRange(client, store, property, half, order)
      days += part.days
      pageRows += part.pageRows
      queryRows += part.queryRows
    }
    return { days, pageRows, queryRows }
  }

  const allDays = daysBetween(range.from, range.to)
  if (order === 'newest-first') allDays.reverse()
  let days = 0
  let pageRows = 0
  let queryRows = 0
  for (const day of allDays) {
    const pages = pulled.pagesByDay.get(day) ?? []
    const queries = pulled.queriesByDay.get(day) ?? []
    await store.replaceDay(property.id, day, pages, queries)
    days += 1
    pageRows += pages.length
    queryRows += queries.length
  }
  return { days, pageRows, queryRows }
}

export async function syncProperty(deps: SyncDeps, propertyId: string): Promise<SyncOutcome> {
  const property = await deps.store.property(propertyId)
  if (!property) throw new Error(`No Search Console property ${propertyId}`)
  if (!(await deps.store.beginSync(propertyId, deps.now()))) return { status: 'busy', propertyId }
  if (property.engine === 'bing') return syncBing(deps, property)
  const segments = syncWindows(deps.now(), property.syncedFrom, property.syncedThrough)
  let days = 0
  let pageRows = 0
  let queryRows = 0
  try {
    const client = deps.clientFor(property)
    for (const segment of segments) {
      for (const chunk of chunkRange(segment.from, segment.to, SYNC_CHUNK_DAYS, segment.order)) {
        const part = await syncRange(client, deps.store, property, chunk, segment.order)
        days += part.days
        pageRows += part.pageRows
        queryRows += part.queryRows
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await deps.store.finishSync(propertyId, { status: 'failed', error: message }, deps.now())
    throw err
  }
  await deps.store.finishSync(propertyId, { status: 'ok' }, deps.now())
  const from = segments.reduce((min, s) => (s.from < min ? s.from : min), segments[0].from)
  const to = segments.reduce((max, s) => (s.to > max ? s.to : max), segments[0].to)
  const window: SyncWindow = { kind: segments.some((s) => s.kind === 'backfill') ? 'backfill' : 'incremental', from, to }
  return { status: 'synced', propertyId, window, days, pageRows, queryRows }
}

async function syncBing(deps: SyncDeps, property: SearchConsoleProperty): Promise<SyncOutcome> {
  let days = 0
  let pageRows = 0
  let queryRows = 0
  let from: Day | null = null
  let to: Day | null = null
  try {
    const byDay = await pullBing(await deps.bingClient(), property.siteUrl)
    for (const [day, { pages, queries }] of byDay) {
      await deps.store.replaceDay(property.id, day, pages, queries)
      if (from === null || day < from) from = day
      if (to === null || day > to) to = day
      days += 1
      pageRows += pages.length
      queryRows += queries.length
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await deps.store.finishSync(property.id, { status: 'failed', error: message }, deps.now())
    throw err
  }
  await deps.store.finishSync(property.id, { status: 'ok' }, deps.now())
  const none = lastCompleteDay(deps.now())
  const window: SyncWindow = { kind: property.syncedThrough === null ? 'backfill' : 'incremental', from: from ?? none, to: to ?? none }
  return { status: 'synced', propertyId: property.id, window, days, pageRows, queryRows }
}
