import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyModuleMigrations, readModuleMigrations } from '$lib/module-host/migrations'
import { dropModuleDb, ModuleDatabases, type ModuleDbInfo } from '$lib/server/module-db'
import { PgSearchConsoleStore } from './db-store'
import { describeSearchConsoleStore } from './store-contract'
import { SEARCH_CONSOLE_MODULE_ID } from './types'

/**
 * The Postgres SearchConsoleStore on the test DB (:5433, core migration 0256 applied), AS THE
 * MODULE ROLE on its own schema mod_search_console, after the module's own migrations ran the way
 * the kernel runs them (src/lib/module-host/migrations.ts). Every test starts on empty tables.
 * Needs DATABASE_URL.
 */

const url = process.env.DATABASE_URL?.trim()
const PASSWORD = 'ab'.repeat(16)
const journal = JSON.parse(readFileSync(join(import.meta.dirname, 'migrations/meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] }

describe.skipIf(!url)('Search Console store (Postgres, module role)', () => {
  let owner: postgres.Sql
  let databases: ModuleDatabases
  let info: ModuleDbInfo
  let sql: postgres.Sql

  beforeAll(async () => {
    owner = postgres(url!, { prepare: false, max: 2, onnotice: () => {} })
    await dropModuleDb(owner, SEARCH_CONSOLE_MODULE_ID)
    databases = new ModuleDatabases({ owner, ownerUrl: url!, password: () => PASSWORD })
    info = await databases.provision(SEARCH_CONSOLE_MODULE_ID)
    sql = databases.sql(info)
    const applied = await applyModuleMigrations({
      sql,
      moduleId: SEARCH_CONSOLE_MODULE_ID,
      schema: info.name,
      migrations: await readModuleMigrations(import.meta.dirname, journal.entries.map((e) => e.tag)),
      dir: join('modules', SEARCH_CONSOLE_MODULE_ID, 'migrations'),
      log: () => {},
    })
    expect(applied).toEqual(['0001_init'])
  })
  afterAll(async () => {
    await databases?.close()
    if (owner) {
      await dropModuleDb(owner, SEARCH_CONSOLE_MODULE_ID)
      await owner.end()
    }
  })

  it('runs as the module role inside its own schema, which holds the four tables', async () => {
    const [who] = await sql`SELECT current_user AS u, current_schema() AS s`
    expect(who).toEqual({ u: 'mod_search_console', s: 'mod_search_console' })
    const tables = await owner`SELECT table_name FROM information_schema.tables WHERE table_schema = 'mod_search_console' ORDER BY table_name`
    expect(tables.map((r) => r.table_name)).toEqual(['daily_page', 'daily_query', 'page', 'property'])
  })

  describeSearchConsoleStore('Postgres', async () => {
    await sql`TRUNCATE property, page, daily_page, daily_query RESTART IDENTITY`
    return new PgSearchConsoleStore(sql)
  })
})
