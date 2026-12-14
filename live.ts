import type { SearchConsoleDeps } from './tools'
import {
  decisionsOf,
  oauthOf,
  secretsOf,
  type DecisionKindSpec,
  type ModuleDecisions,
  type ModuleOAuthClient,
  type ModuleSecrets,
  type OfficialModuleContext,
  type ToolContext,
} from 'eigen-sdk/official'
import { PAGE_FIT_DEF, PAGES_REDUNDANCY_DEF, QUERY_INTENT_DEF } from './keyword-plan/decision-kinds'
import type { KeywordPlanDeps } from './keyword-plan/plan'
import { KEYWORD_PLAN_TASK, parseWritten, writeMessages } from './keyword-plan/write'
import { createBingClient } from './api/bing'
import { createSearchConsoleClient } from './api/client'
import { connectionOf } from './connection'
import { PgSearchConsoleStore } from './db-store'
import { PgSiteStore } from './site/db-store'
import { BING_API_KEY_SECRET, SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_SCOPE } from './types'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * start), before anything can use it; tools and the background tick read it here. All through the
 * SDK context the core's module host injects (plan/phase-module-repos.md R1, R3):
 *  - store: the module's own tables on its own role (`ctx.data.db()`, asked where the query runs);
 *  - oauth: the host OAuth client (`oauthOf(ctx)`), declared once per load (Google, webmasters.readonly);
 *  - secrets: the host's seal for this module's secrets (`secretsOf(ctx)`; the Bing API key is stored sealed);
 *  - site: the site inventory's tables (site/db-store.ts, same connection);
 *  - decisions: Jev on this module's kinds (`decisionsOf(ctx)`; suggest_subpages, keyword_plan);
 *  - llm: the gateway (`ctx.llm`), the keyword plan's writer;
 *  - API clients read with the grant's access token (refreshed by the host) or the opened Bing key.
 */

type Bound = { ctx: OfficialModuleContext; db: () => ReturnType<OfficialModuleContext['data']['db']>; oauth: ModuleOAuthClient; secrets: ModuleSecrets; decisions: ModuleDecisions }
let bound: Bound | null = null

export function bindSearchConsole(ctx: OfficialModuleContext): void {
  bound = {
    ctx,
    db: () => ctx.data.db(),
    oauth: oauthOf(ctx).client(SEARCH_CONSOLE_MODULE_ID, { providers: { google: { scopes: [SEARCH_CONSOLE_SCOPE] } } }),
    secrets: secretsOf(ctx),
    decisions: decisionsOf(ctx),
  }
}

function wired(): Bound {
  if (!bound) throw new Error('search-console: the module context is not bound (official.ts binds it when the module loads)')
  return bound
}

const httpFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) })

export async function searchConsoleDeps(): Promise<SearchConsoleDeps> {
  const { ctx, db, oauth, secrets, decisions } = wired()
  const sql = db()
  const store = new PgSearchConsoleStore(sql)
  const clientForOwner = (ownerId: string) =>
    createSearchConsoleClient({ getAccessToken: () => oauth.accessToken(ownerId, 'google'), fetch: (input, init) => fetch(input, init) })
  const bingClientWithKey = (apiKey: string) => createBingClient({ apiKey, fetch: httpFetch })
  return {
    now: () => new Date(),
    store,
    site: new PgSiteStore(sql),
    oauth,
    clientForOwner,
    decide: <I, C extends string>(kind: DecisionKindSpec<I, C>, input: I, opts: { requestedBy: string }) => decisions.decide(kind, input, opts),
    clientFor: (property) => clientForOwner(connectionOf(property.connectionId).ownerId),
    bingClientWithKey,
    sealBingKey: async (apiKey) => (await secrets.sealer(SEARCH_CONSOLE_MODULE_ID)).seal(BING_API_KEY_SECRET, apiKey),
    bingClient: async () => {
      const c = await store.bingConnection()
      if (!c) throw new Error('Bing Webmaster Tools is not connected (search_console.bing_connect)')
      const apiKey = (await secrets.sealer(SEARCH_CONSOLE_MODULE_ID)).open(BING_API_KEY_SECRET, c.apiKeySealed)
      return bingClientWithKey(apiKey)
    },
    keywordPlanFor: (call) => keywordPlanEngines(ctx, decisions, call),
  }
}

/** One enforced Jev decision of the keyword plan; anything but a decision fails loud (never a guess). */
async function decided<I, C extends string>(decisions: ModuleDecisions, kind: DecisionKindSpec<I, C>, input: I, userId: string, about: string): Promise<C> {
  const r = await decisions.decide(kind, input, { requestedBy: userId })
  if (r.outcome !== 'decided') throw new Error(`${kind.id} was not decided for ${about} (${r.outcome})`)
  return r.choice
}

/**
 * The keyword plan's engines as the calling person (the Jev and model calls' cost on them): Jev's
 * three kinds and the writer. The site itself comes from the site inventory (tools.ts readSite).
 */
function keywordPlanEngines(ctx: OfficialModuleContext, decisions: ModuleDecisions, call: ToolContext): Omit<KeywordPlanDeps, 'store' | 'site'> {
  const userId = call.principal.id
  return {
    decideFit: (input) => decided(decisions, PAGE_FIT_DEF, input, userId, input.url),
    decideIntent: (input) => decided(decisions, QUERY_INTENT_DEF, input, userId, input.query),
    decideRedundancy: (input) => decided(decisions, PAGES_REDUNDANCY_DEF, input, userId, `${input.a.url} / ${input.b.url}`),
    write: async (input) => {
      const response = await ctx.llm.chat({ userId, messages: writeMessages(input), temperature: 0.3, task: KEYWORD_PLAN_TASK, responseFormat: 'json_object' } as Parameters<OfficialModuleContext['llm']['chat']>[0])
      return parseWritten(response, input)
    },
  }
}
