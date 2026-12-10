import type { SearchConsoleDeps } from './tools'
import type { OfficialModuleContext } from '$lib/module-host/context'
import type { OAuthClient } from '$lib/server/oauth'
import { createBingClient } from './api/bing'
import { createSearchConsoleClient } from './api/client'
import { connectionOf } from './connection'
import { PgSearchConsoleStore } from './db-store'
import { BING_API_KEY_SECRET, SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_SCOPE } from './types'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * start), before anything can use it; tools, the background tick and the page read it here.
 *  - store: the module's own tables on its own role (`ctx.db()`, asked where the query runs);
 *  - oauth: the host OAuth client, declared once per load (Google, webmasters.readonly);
 *  - secrets: the host's seal for this module's secrets (the Bing API key is stored sealed);
 *  - API clients read with the grant's access token (refreshed by the host) or the opened Bing key.
 */

type Bound = { db: OfficialModuleContext['db']; oauth: OAuthClient; secrets: OfficialModuleContext['secrets'] }
let bound: Bound | null = null

export function bindSearchConsole(ctx: Pick<OfficialModuleContext, 'db' | 'oauth' | 'secrets'>): void {
  bound = {
    db: ctx.db,
    oauth: ctx.oauth.client(SEARCH_CONSOLE_MODULE_ID, { providers: { google: { scopes: [SEARCH_CONSOLE_SCOPE] } } }),
    secrets: ctx.secrets,
  }
}

function wired(): Bound {
  if (!bound) throw new Error('search-console: the module context is not bound (official.ts binds it when the module loads)')
  return bound
}

const httpFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) })

export async function searchConsoleDeps(): Promise<SearchConsoleDeps> {
  const { db, oauth, secrets } = wired()
  const store = new PgSearchConsoleStore(db())
  const clientForOwner = (ownerId: string) =>
    createSearchConsoleClient({ getAccessToken: () => oauth.accessToken(ownerId, 'google'), fetch: (input, init) => fetch(input, init) })
  const bingClientWithKey = (apiKey: string) => createBingClient({ apiKey, fetch: httpFetch })
  return {
    now: () => new Date(),
    store,
    oauth,
    clientForOwner,
    clientFor: (property) => clientForOwner(connectionOf(property.connectionId).ownerId),
    bingClientWithKey,
    sealBingKey: async (apiKey) => (await secrets.sealer(SEARCH_CONSOLE_MODULE_ID)).seal(BING_API_KEY_SECRET, apiKey),
    bingClient: async () => {
      const c = await store.bingConnection()
      if (!c) throw new Error('Bing Webmaster Tools is not connected (search_console.bing_connect)')
      const apiKey = (await secrets.sealer(SEARCH_CONSOLE_MODULE_ID)).open(BING_API_KEY_SECRET, c.apiKeySealed)
      return bingClientWithKey(apiKey)
    },
  }
}
