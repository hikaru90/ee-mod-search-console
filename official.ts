// Search Console as an official module (plan/phase-seo-modules.md §2). NOT registered yet: there is
// no release.json, so the module host does not load it. It gets one when its two dependencies land:
//  - module tables (plan/phase-module-tables.md): the Postgres SearchConsoleStore over the module's
//    schema, from migrations/0001_init.sql;
//  - the host OAuth service (decision S5): `clientFor` reads a property's access token through its
//    connection, and search_console.connect adds a property.
// Until then `deps` is supplied by whoever wires it (specs pass the in-memory store).
import type { ToolDescriptor } from '$lib/kernel/types'
import { searchConsoleManifest } from './manifest'
import { createSearchConsoleTools, type SearchConsoleDeps } from './tools'

export function defineSearchConsoleModule(deps: () => Promise<SearchConsoleDeps>): {
  manifest: typeof searchConsoleManifest
  tools: () => ToolDescriptor[]
} {
  return { manifest: searchConsoleManifest, tools: () => createSearchConsoleTools(deps) }
}
