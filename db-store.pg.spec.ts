import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PgSearchConsoleStore } from './db-store'
import { describeSearchConsoleStore } from './store-contract'
import { PgPlanStore } from './plans/db-store'
import { describePlanStore } from './plans/store-contract'
import { PgDfsStore } from './dataforseo/db-store'
import { describeDfsStore } from './dataforseo/store-contract'

/**
 * The Postgres SearchConsoleStore on a real Postgres (the core's test DB, :5433), AS THE MODULE ROLE
 * on its own schema mod_search_console, after this repo's migrations ran in journal order. Every test
 * starts on empty tables. Needs DATABASE_URL (a role that may create roles and schemas); skipped
 * without it.
 *
 * The role and schema are made the way the core's module-db provisions them (LOGIN, NOINHERIT,
 * search_path = its schema, which it owns), and each migration file runs in its own transaction
 * split on `--> statement-breakpoint`, as the core's module migration runner does. The core's
 * bookkeeping (drizzle.__ee_module_migrations) and add-only lint are the core's own tests, not here.
 */

const url = process.env.DATABASE_URL?.trim()
const ROLE = 'mod_search_console'
const MIGRATIONS = join(import.meta.dirname, 'migrations')
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] }

async function dropModuleDb(owner: postgres.Sql): Promise<void> {
  await owner.begin(async (tx) => {
    const [role] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${ROLE}`
    if (role) await tx`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = ${ROLE}`
    await tx.unsafe(`DROP SCHEMA IF EXISTS "${ROLE}" CASCADE`)
    // A core run on the same test DB leaves the module's bookkeeping policy and rows behind.
    const [book] = await tx`SELECT to_regclass('drizzle.__ee_module_migrations') AS t`
    if (book?.t) {
      await tx.unsafe(`DROP POLICY IF EXISTS "${ROLE}" ON drizzle.__ee_module_migrations`)
      await tx`DELETE FROM drizzle.__ee_module_migrations WHERE module_id = 'search-console'`
    }
    if (role) {
      await tx.unsafe(`DROP OWNED BY "${ROLE}"`)
      await tx.unsafe(`DROP ROLE "${ROLE}"`)
    }
  })
}

describe.skipIf(!url)('Search Console store (Postgres, module role)', () => {
  let owner: postgres.Sql
  let sql: postgres.Sql
  const applied: string[] = []

  beforeAll(async () => {
    owner = postgres(url!, { prepare: false, max: 2, onnotice: () => {} })
    await dropModuleDb(owner)
    const password = randomBytes(16).toString('hex')
    const [{ db }] = await owner<{ db: string }[]>`SELECT current_database() AS db`
    await owner.unsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`)
    await owner.unsafe(`ALTER ROLE "${ROLE}" SET search_path = "${ROLE}"`)
    await owner.unsafe(`GRANT CONNECT ON DATABASE "${db}" TO "${ROLE}"`)
    await owner.unsafe(`CREATE SCHEMA "${ROLE}" AUTHORIZATION "${ROLE}"`)

    const u = new URL(url!)
    u.username = ROLE
    u.password = password
    sql = postgres(u.toString(), { prepare: false, max: 2, onnotice: () => {} })
    for (const { tag } of journal.entries) {
      const statements = readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO "${ROLE}"`)
        for (const stmt of statements) await tx.unsafe(stmt)
      })
      applied.push(tag)
    }
  })
  afterAll(async () => {
    await sql?.end()
    if (owner) {
      await dropModuleDb(owner)
      await owner.end()
    }
  })

  it('runs every migration as the module role inside its own schema, which holds its tables', async () => {
    expect(applied).toEqual(['0001_init', '0002_bing', '0003_site', '0004_keyword_plans', '0005_dataforseo', '0006_dataforseo_managed'])
    const [who] = await sql`SELECT current_user AS u, current_schema() AS s`
    expect(who).toEqual({ u: ROLE, s: ROLE })
    const tables = await owner`SELECT table_name FROM information_schema.tables WHERE table_schema = ${ROLE} ORDER BY table_name`
    expect(tables.map((r) => r.table_name)).toEqual([
      'bing_connection',
      'daily_page',
      'daily_query',
      'dfs_connection',
      'dfs_geo_check',
      'dfs_geo_question',
      'dfs_keyword',
      'dfs_rank',
      'dfs_raw',
      'dfs_research',
      'dfs_research_keyword',
      'dfs_schedule',
      'dfs_serp_task',
      'dfs_settings',
      'dfs_spend',
      'dfs_volume',
      'keyword_plan',
      'page',
      'property',
      'site_crawl',
      'site_link',
      'site_page',
    ])
  })

  describeSearchConsoleStore('Postgres', async () => {
    await sql`TRUNCATE property, page, daily_page, daily_query, bing_connection, site_crawl, site_page, site_link, keyword_plan RESTART IDENTITY`
    return new PgSearchConsoleStore(sql)
  })

  describeDfsStore('Postgres', async () => {
    await sql`TRUNCATE dfs_connection, dfs_settings, dfs_schedule, dfs_keyword, dfs_research, dfs_research_keyword, dfs_volume, dfs_raw, dfs_spend,
      dfs_serp_task, dfs_rank, dfs_geo_question, dfs_geo_check RESTART IDENTITY CASCADE`
    // The migration's first rows: default settings, an empty schedule.
    await sql`INSERT INTO dfs_settings (id) VALUES (1)`
    await sql`INSERT INTO dfs_schedule (id) VALUES (1)`
    return new PgDfsStore(sql)
  })

  describePlanStore('Postgres', async () => {
    await sql`TRUNCATE property, keyword_plan CASCADE`
    const store = new PgSearchConsoleStore(sql)
    const a = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:a.de', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, new Date())
    const b = await store.addProperty({ engine: 'google', siteUrl: 'sc-domain:b.de', connectionId: 'google:u1', queryDimensions: { country: false, device: false } }, new Date())
    return { store: new PgPlanStore(sql), propertyId: a.id, otherPropertyId: b.id }
  })
})
