import type { SearchAnalyticsDimension, SearchAnalyticsRow, SearchConsoleClient } from '../api/client'
import type { Day, PageDayRow, QueryDayRow, SearchConsoleProperty, SearchConsoleStore } from '../types'
import { daysBetween } from './days'
import { syncWindow, type SyncWindow } from './window'

/**
 * One property's sync: the days of its window (window.ts), oldest first, one day at a time. Each
 * day is two Search Analytics requests — page totals (page,date) and query rows
 * (page,query,date[,country][,device]) — and one store.replaceDay, so a re-pulled day replaces what
 * was stored and an interrupted backfill resumes at the day after the last one stored.
 *
 * A failure stops the run at that day, is recorded on the property (search_console.status shows it)
 * and is thrown: nothing is skipped silently.
 */

export type SyncDeps = {
  now: () => Date
  store: SearchConsoleStore
  /** The API client for a property, reading through its OAuth connection (host OAuth service). */
  clientFor: (property: SearchConsoleProperty) => SearchConsoleClient
}

export type SyncOutcome =
  | { status: 'busy'; propertyId: string }
  | { status: 'synced'; propertyId: string; window: SyncWindow; days: number; pageRows: number; queryRows: number }

function keyIndex(dimensions: SearchAnalyticsDimension[], name: SearchAnalyticsDimension): number {
  const i = dimensions.indexOf(name)
  if (i < 0) throw new Error(`dimension ${name} not requested`)
  return i
}

function assertDayKey(row: SearchAnalyticsRow, i: number, day: Day): void {
  if (row.keys[i] !== day) throw new Error(`Search Console returned a row of ${row.keys[i]} for the request of ${day}`)
}

export async function pullDay(client: SearchConsoleClient, property: SearchConsoleProperty, day: Day): Promise<{ pages: PageDayRow[]; queries: QueryDayRow[] }> {
  const base = { startDate: day, endDate: day, type: 'web' as const, dataState: 'all' as const }

  const pageDims: SearchAnalyticsDimension[] = ['page', 'date']
  const pageRows = await client.searchAnalytics(property.siteUrl, { ...base, dimensions: pageDims })
  const pages = pageRows.map((r) => {
    assertDayKey(r, keyIndex(pageDims, 'date'), day)
    return { day, page: r.keys[keyIndex(pageDims, 'page')], clicks: r.clicks, impressions: r.impressions, position: r.position }
  })

  const queryDims: SearchAnalyticsDimension[] = [
    'page',
    'query',
    'date',
    ...(property.queryDimensions.country ? (['country'] as const) : []),
    ...(property.queryDimensions.device ? (['device'] as const) : []),
  ]
  const queryRows = await client.searchAnalytics(property.siteUrl, { ...base, dimensions: queryDims })
  const queries = queryRows.map((r) => {
    assertDayKey(r, keyIndex(queryDims, 'date'), day)
    return {
      day,
      page: r.keys[keyIndex(queryDims, 'page')],
      query: r.keys[keyIndex(queryDims, 'query')],
      country: property.queryDimensions.country ? r.keys[keyIndex(queryDims, 'country')] : null,
      device: property.queryDimensions.device ? r.keys[keyIndex(queryDims, 'device')] : null,
      clicks: r.clicks,
      impressions: r.impressions,
      position: r.position,
    }
  })
  return { pages, queries }
}

export async function syncProperty(deps: SyncDeps, propertyId: string): Promise<SyncOutcome> {
  const property = await deps.store.property(propertyId)
  if (!property) throw new Error(`No Search Console property ${propertyId}`)
  if (!(await deps.store.beginSync(propertyId, deps.now()))) return { status: 'busy', propertyId }
  const window = syncWindow(deps.now(), property.syncedThrough)
  const client = deps.clientFor(property)
  let days = 0
  let pageRows = 0
  let queryRows = 0
  try {
    for (const day of daysBetween(window.from, window.to)) {
      const { pages, queries } = await pullDay(client, property, day)
      await deps.store.replaceDay(propertyId, day, pages, queries)
      days += 1
      pageRows += pages.length
      queryRows += queries.length
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await deps.store.finishSync(propertyId, { status: 'failed', error: message }, deps.now())
    throw err
  }
  await deps.store.finishSync(propertyId, { status: 'ok' }, deps.now())
  return { status: 'synced', propertyId, window, days, pageRows, queryRows }
}

export type SyncAllOutcome = SyncOutcome | { status: 'failed'; propertyId: string; error: string }

/**
 * Every property, one after the other (the daily run). One property's failure does not stop the
 * others; it is recorded on that property and returned in its outcome.
 */
export async function syncAll(deps: SyncDeps): Promise<SyncAllOutcome[]> {
  const out: SyncAllOutcome[] = []
  for (const p of await deps.store.properties()) {
    try {
      out.push(await syncProperty(deps, p.id))
    } catch (err) {
      out.push({ status: 'failed', propertyId: p.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}
