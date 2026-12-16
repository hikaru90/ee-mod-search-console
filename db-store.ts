import type postgres from 'postgres'
import {
  SYNC_STALE_MS,
  type AddPropertyInput,
  type Day,
  type DayRange,
  type KeyedSums,
  type QueryDaySums,
  type PageDayRow,
  type PageRecord,
  type QueryDayRow,
  type SearchConsoleProperty,
  type SearchConsoleStore,
  type SyncStatus,
  type BingConnection,
  type SearchEngine,
} from './types'

/**
 * The SearchConsoleStore over the module's own tables (migrations/0001_init.sql), on the module
 * role's connection (`ctx.db()`: search_path = mod_search_console, so names are unqualified and no
 * core table is reachable). Semantics: types.ts; the shared spec: store-contract.ts.
 *
 * Days travel as `date::text` (YYYY-MM-DD, no time zone); sums as float8 (a JS number).
 */

type PropertyRow = {
  id: string
  engine: SearchEngine
  site_url: string
  connection_id: string
  query_country: boolean
  query_device: boolean
  synced_from: string | null
  synced_through: string | null
  sync_requested_at: Date | null
  sync_status: SyncStatus | null
  sync_started_at: Date | null
  sync_finished_at: Date | null
  sync_error: string | null
  created_at: Date
}

const PROPERTY_COLUMNS = `id::text, engine, site_url, connection_id, query_country, query_device, synced_from::text, synced_through::text,
  sync_requested_at, sync_status, sync_started_at, sync_finished_at, sync_error, created_at`

function toProperty(r: PropertyRow): SearchConsoleProperty {
  return {
    id: r.id,
    engine: r.engine,
    siteUrl: r.site_url,
    connectionId: r.connection_id,
    queryDimensions: { country: r.query_country, device: r.query_device },
    syncedFrom: r.synced_from,
    syncedThrough: r.synced_through,
    syncRequestedAt: r.sync_requested_at,
    lastSync:
      r.sync_status === null || r.sync_started_at === null
        ? null
        : { status: r.sync_status, startedAt: r.sync_started_at, finishedAt: r.sync_finished_at, error: r.sync_error },
    createdAt: r.created_at,
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const missing = (id: string) => new Error(`No Search Console property ${id}`)

export class PgSearchConsoleStore implements SearchConsoleStore {
  constructor(private readonly sql: postgres.Sql) {}

  async properties() {
    const rows = await this.sql.unsafe<PropertyRow[]>(`SELECT ${PROPERTY_COLUMNS} FROM property ORDER BY site_url COLLATE "C"`)
    return rows.map(toProperty)
  }

  async property(id: string) {
    if (!UUID.test(id)) return null
    const [row] = await this.sql.unsafe<PropertyRow[]>(`SELECT ${PROPERTY_COLUMNS} FROM property WHERE id = $1`, [id])
    return row ? toProperty(row) : null
  }

  private async mustExist(q: postgres.Sql | postgres.TransactionSql, id: string): Promise<void> {
    if (!UUID.test(id)) throw missing(id)
    const [row] = await q`SELECT 1 AS one FROM property WHERE id = ${id}`
    if (!row) throw missing(id)
  }

  async addProperty(input: AddPropertyInput, at: Date) {
    const [row] = await this.sql.unsafe<PropertyRow[]>(
      // No conflict target: the old UNIQUE (site_url) and the (engine, site_url) index both refuse a duplicate.
      `INSERT INTO property (engine, site_url, connection_id, query_country, query_device, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING ${PROPERTY_COLUMNS}`,
      [input.engine, input.siteUrl, input.connectionId, input.queryDimensions.country, input.queryDimensions.device, at],
    )
    if (!row) throw new Error(`Search Console property ${input.siteUrl} is already added`)
    return toProperty(row)
  }

  async requestSync(propertyId: string, at: Date) {
    if (!UUID.test(propertyId)) throw missing(propertyId)
    const rows = await this.sql`
      UPDATE property SET sync_requested_at = COALESCE(sync_requested_at, ${at}) WHERE id = ${propertyId} RETURNING id
    `
    if (rows.length === 0) throw missing(propertyId)
  }

  async beginSync(propertyId: string, at: Date) {
    if (!UUID.test(propertyId)) throw missing(propertyId)
    // One statement: two processes (both blue/green slots) cannot both take it.
    const staleBefore = new Date(at.getTime() - SYNC_STALE_MS)
    const taken = await this.sql`
      UPDATE property
      SET sync_status = 'running', sync_started_at = ${at}, sync_finished_at = NULL, sync_error = NULL, sync_requested_at = NULL
      WHERE id = ${propertyId}
        AND NOT (sync_status IS NOT DISTINCT FROM 'running' AND sync_started_at > ${staleBefore})
      RETURNING id
    `
    if (taken.length > 0) return true
    await this.mustExist(this.sql, propertyId)
    return false
  }

  async replaceDay(propertyId: string, day: Day, pages: PageDayRow[], queries: QueryDayRow[]) {
    for (const r of [...pages, ...queries]) if (r.day !== day) throw new Error(`Row of ${r.day} given to replaceDay(${day})`)
    await this.sql.begin(async (tx) => {
      await this.mustExist(tx, propertyId)
      const urls = [...new Set([...pages.map((r) => r.page), ...queries.map((r) => r.page)])]
      if (urls.length > 0)
        await tx`
          INSERT INTO page (property_id, url, first_seen)
          SELECT ${propertyId}::uuid, u, ${day}::date FROM unnest(${urls}::text[]) AS u
          ON CONFLICT (property_id, url) DO UPDATE SET first_seen = LEAST(page.first_seen, EXCLUDED.first_seen)
        `
      await tx`DELETE FROM daily_page WHERE property_id = ${propertyId} AND day = ${day}::date`
      await tx`DELETE FROM daily_query WHERE property_id = ${propertyId} AND day = ${day}::date`
      if (pages.length > 0)
        await tx`
          INSERT INTO daily_page (property_id, day, page_id, clicks, impressions, position)
          SELECT ${propertyId}::uuid, ${day}::date, p.id, r.clicks, r.impressions, r.position
          FROM unnest(
            ${pages.map((r) => r.page)}::text[],
            ${pages.map((r) => r.clicks)}::int[],
            ${pages.map((r) => r.impressions)}::int[],
            ${pages.map((r) => r.position)}::float8[]
          ) AS r(url, clicks, impressions, position)
          JOIN page p ON p.property_id = ${propertyId}::uuid AND p.url = r.url
        `
      if (queries.length > 0)
        await tx`
          INSERT INTO daily_query (property_id, day, page_id, query, country, device, clicks, impressions, position)
          SELECT ${propertyId}::uuid, ${day}::date, p.id, r.query, r.country, r.device, r.clicks, r.impressions, r.position
          FROM unnest(
            ${queries.map((r) => r.page)}::text[],
            ${queries.map((r) => r.query)}::text[],
            ${queries.map((r) => r.country)}::text[],
            ${queries.map((r) => r.device)}::text[],
            ${queries.map((r) => r.clicks)}::int[],
            ${queries.map((r) => r.impressions)}::int[],
            ${queries.map((r) => r.position)}::float8[]
          ) AS r(url, query, country, device, clicks, impressions, position)
          JOIN page p ON p.property_id = ${propertyId}::uuid AND p.url = r.url
        `
      await tx`
        UPDATE property
        SET synced_from = LEAST(synced_from, ${day}::date), synced_through = GREATEST(synced_through, ${day}::date)
        WHERE id = ${propertyId}
      `
    })
  }

  async finishSync(propertyId: string, outcome: { status: 'ok' } | { status: 'failed'; error: string }, at: Date) {
    await this.mustExist(this.sql, propertyId)
    const rows = await this.sql`
      UPDATE property
      SET sync_status = ${outcome.status}, sync_finished_at = ${at}, sync_error = ${outcome.status === 'failed' ? outcome.error : null}
      WHERE id = ${propertyId} AND sync_status IS NOT NULL
      RETURNING id
    `
    if (rows.length === 0) throw new Error(`Search Console property ${propertyId} has no sync to finish`)
  }

  async pageSums(propertyId: string, range: DayRange, filter?: { page?: string }) {
    return this.sql<KeyedSums[]>`
      SELECT p.url AS key, sum(d.clicks)::float8 AS clicks, sum(d.impressions)::float8 AS impressions,
        sum(d.position * d.impressions)::float8 AS "positionWeight"
      FROM daily_page d JOIN page p ON p.id = d.page_id
      WHERE d.property_id = ${propertyId} AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
        ${filter?.page !== undefined ? this.sql`AND p.url = ${filter.page}` : this.sql``}
      GROUP BY p.url
    `.then((rows) => rows.map((r) => ({ ...r })))
  }

  async pageSeries(propertyId: string, page: string, range: DayRange) {
    return this.sql<KeyedSums[]>`
      SELECT d.day::text AS key, sum(d.clicks)::float8 AS clicks, sum(d.impressions)::float8 AS impressions,
        sum(d.position * d.impressions)::float8 AS "positionWeight"
      FROM daily_page d JOIN page p ON p.id = d.page_id
      WHERE d.property_id = ${propertyId} AND p.url = ${page} AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY d.day
      ORDER BY d.day
    `.then((rows) => rows.map((r) => ({ ...r })))
  }

  async querySums(propertyId: string, range: DayRange, filter?: { page?: string }) {
    return this.sql<KeyedSums[]>`
      SELECT d.query AS key, sum(d.clicks)::float8 AS clicks, sum(d.impressions)::float8 AS impressions,
        sum(d.position * d.impressions)::float8 AS "positionWeight"
      FROM daily_query d
      ${filter?.page !== undefined ? this.sql`JOIN page p ON p.id = d.page_id AND p.url = ${filter.page}` : this.sql``}
      WHERE d.property_id = ${propertyId} AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY d.query
    `.then((rows) => rows.map((r) => ({ ...r })))
  }

  async queryPageSums(propertyId: string, range: DayRange, query: string) {
    return this.sql<KeyedSums[]>`
      SELECT p.url AS key, sum(d.clicks)::float8 AS clicks, sum(d.impressions)::float8 AS impressions,
        sum(d.position * d.impressions)::float8 AS "positionWeight"
      FROM daily_query d JOIN page p ON p.id = d.page_id
      WHERE d.property_id = ${propertyId} AND d.query = ${query} AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY p.url
    `.then((rows) => rows.map((r) => ({ ...r })))
  }

  async querySeries(propertyId: string, queries: string[], range: DayRange) {
    if (queries.length === 0) return []
    return this.sql<QueryDaySums[]>`
      SELECT d.query, d.day::text AS day, sum(d.clicks)::float8 AS clicks, sum(d.impressions)::float8 AS impressions,
        sum(d.position * d.impressions)::float8 AS "positionWeight"
      FROM daily_query d
      WHERE d.property_id = ${propertyId} AND d.query = ANY(${queries}::text[]) AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY d.query, d.day
      ORDER BY d.query COLLATE "C", d.day
    `.then((rows) => rows.map((r) => ({ ...r })))
  }

  async pages(propertyId: string): Promise<PageRecord[]> {
    const rows = await this.sql<{ url: string; first_seen: string; website_page_id: string | null }[]>`
      SELECT url, first_seen::text, website_page_id FROM page WHERE property_id = ${propertyId} ORDER BY url COLLATE "C"
    `
    return rows.map((r) => ({ url: r.url, firstSeen: r.first_seen, websitePageId: r.website_page_id }))
  }

  async bingConnection(): Promise<BingConnection | null> {
    const [row] = await this.sql<{ api_key_sealed: string; connected_by: string; connected_at: Date }[]>`
      SELECT api_key_sealed, connected_by, connected_at FROM bing_connection WHERE id = 1
    `
    return row ? { apiKeySealed: row.api_key_sealed, connectedBy: row.connected_by, connectedAt: row.connected_at } : null
  }

  async setBingConnection(c: BingConnection) {
    await this.sql`
      INSERT INTO bing_connection (id, api_key_sealed, connected_by, connected_at)
      VALUES (1, ${c.apiKeySealed}, ${c.connectedBy}, ${c.connectedAt})
      ON CONFLICT (id) DO UPDATE
      SET api_key_sealed = EXCLUDED.api_key_sealed, connected_by = EXCLUDED.connected_by, connected_at = EXCLUDED.connected_at
    `
  }

  async deleteBingConnection() {
    const rows = await this.sql`DELETE FROM bing_connection WHERE id = 1 RETURNING id`
    return rows.length > 0
  }
}
