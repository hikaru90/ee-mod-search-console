import type { SearchConsoleDeps } from './tools'
import type { OfficialModuleContext } from '$lib/module-host/context'
import type { OAuthClient } from '$lib/server/oauth'
import { createSearchConsoleClient } from './api/client'
import { connectionOf } from './connection'
import { PgSearchConsoleStore } from './db-store'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_SCOPE } from './types'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * start), before anything can use it; tools, the background tick and the page read it here.
 *  - store: the module's own tables on its own role (`ctx.db()`, asked where the query runs);
 *  - oauth: the host OAuth client, declared once per load (Google, webmasters.readonly);
 *  - API clients read with the grant's access token (refreshed by the host).
 */

type Bound = { db: OfficialModuleContext['db']; oauth: OAuthClient }
let bound: Bound | null = null

export function bindSearchConsole(ctx: Pick<OfficialModuleContext, 'db' | 'oauth'>): void {
  bound = {
    db: ctx.db,
    oauth: ctx.oauth.client(SEARCH_CONSOLE_MODULE_ID, { providers: { google: { scopes: [SEARCH_CONSOLE_SCOPE] } } }),
  }
}

function wired(): Bound {
  if (!bound) throw new Error('search-console: the module context is not bound (official.ts binds it when the module loads)')
  return bound
}

export async function searchConsoleDeps(): Promise<SearchConsoleDeps> {
  const { db, oauth } = wired()
  const clientForOwner = (ownerId: string) =>
    createSearchConsoleClient({ getAccessToken: () => oauth.accessToken(ownerId, 'google'), fetch: (input, init) => fetch(input, init) })
  return {
    now: () => new Date(),
    store: new PgSearchConsoleStore(db()),
    oauth,
    clientForOwner,
    clientFor: (property) => clientForOwner(connectionOf(property.connectionId).ownerId),
  }
}
