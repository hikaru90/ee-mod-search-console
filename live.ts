import { randomUUID } from 'node:crypto'
import type { SearchConsoleDeps } from './tools'
import {
  decisionsOf,
  hostedDataForSeoOf,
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
import { PgPlanStore } from './plans/db-store'
import { SITE_EDIT_TASK } from './keyword-plan/site-edit'
import { createDataForSeoClient, type Credentials } from './dataforseo/api'
import { PgDfsStore } from './dataforseo/db-store'
import { createDfsGateway } from './dataforseo/gateway'
import { createManagedClient, createModeClient } from './dataforseo/managed'
import type { DfsDeps } from './dataforseo/tools'
import { DFS_CREDENTIALS_SECRET, type DfsOwnConnection } from './dataforseo/types'
import { BING_API_KEY_SECRET, SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_SCOPE } from './types'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * start), before anything can use it; tools and the background tick read it here. All through the
 * SDK context the core's module host injects (plan/phase-module-repos.md R1, R3):
 *  - store: the module's own tables on its own role (`ctx.data.db()`, asked where the query runs);
 *  - oauth: the host OAuth client (`oauthOf(ctx)`), declared once per load (Google, webmasters.readonly);
 *  - secrets: the host's seal for this module's secrets (`secretsOf(ctx)`; the Bing API key is stored sealed);
 *  - site: the site inventory's tables (site/db-store.ts, same connection);
 *  - decisions: Clef on this module's kinds (`decisionsOf(ctx)`; suggest_subpages, keyword_plan);
 *  - llm: the gateway (`ctx.llm`), the keyword plan's writer and the site edit (task seo.site_edit);
 *  - plans: the keyword plans' table (plans/db-store.ts, same connection);
 *  - callTool: the website.* tools through the kernel registry, as the person a plan is for
 *    (`ctx.registry.execute`: their permission, their approval, their name on the commit);
 *  - personCall: a member as a registry caller with their real roles (`ctx.people.members()`), for the tick;
 *  - API clients read with the grant's access token (refreshed by the host) or the opened Bing key;
 *  - DataForSEO (dataforseo/): its tables on the same connection; each request the stored connection's
 *    way: the company's own login + password (sealed by the host like the Bing key) or eigenEnterprise's
 *    data account (`hostedDataForSeoOf(ctx)`, the host holds the box's token; billed from the credit);
 *    every request through the spending guard (dataforseo/gateway.ts).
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
    createSearchConsoleClient({ getAccessToken: () => oauth.accessToken(ownerId, 'google'), fetch: httpFetch })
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
    plans: new PgPlanStore(sql),
    callTool: (tool, input, call) => ctx.registry.execute(tool, input, { principal: call.principal, requestId: call.requestId }),
    siteEditChat: (call, messages) =>
      ctx.llm.chat({ userId: call.principal.id, messages, temperature: 0.2, maxTokens: 8000, task: SITE_EDIT_TASK, responseFormat: 'json_object' } as Parameters<OfficialModuleContext['llm']['chat']>[0]),
    personCall: async (personId) => {
      const m = (await ctx.people.members()).find((x) => x.id === personId)
      return m ? { principal: { id: m.id, kind: 'human', roles: [...m.roles] }, requestId: randomUUID() } : null
    },
  }
}

/** One enforced Clef decision of the keyword plan; anything but a decision fails loud (never a guess). */
async function decided<I, C extends string>(decisions: ModuleDecisions, kind: DecisionKindSpec<I, C>, input: I, userId: string, about: string): Promise<C> {
  const r = await decisions.decide(kind, input, { requestedBy: userId })
  if (r.outcome !== 'decided') throw new Error(`${kind.id} was not decided for ${about} (${r.outcome})`)
  return r.choice
}

/**
 * The keyword plan's engines as the calling person (the Clef and model calls' cost on them): Clef's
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

/** DataForSEO's live endpoints answer within seconds; the AI ones can take a minute or more. */
const dfsFetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(180_000) })

/**
 * DataForSEO's wiring (dataforseo/tools.ts DfsDeps): its store, the gateway over one client that sends
 * each request the stored connection's way (the own login opened per request, or eigenEnterprise's
 * data account through the host), and the host's hosted DataForSEO for its availability and price.
 */
export async function dataForSeoDeps(): Promise<DfsDeps> {
  const { ctx, db, secrets } = wired()
  const sql = db()
  const dfs = new PgDfsStore(sql)
  const sealer = () => secrets.sealer(SEARCH_CONSOLE_MODULE_ID)
  const opened = async (c: DfsOwnConnection): Promise<Credentials> => {
    const creds = JSON.parse((await sealer()).open(DFS_CREDENTIALS_SECRET, c.credentialsSealed)) as Partial<Credentials>
    if (typeof creds.login !== 'string' || typeof creds.password !== 'string') throw new Error('The stored DataForSEO login is unreadable: connect DataForSEO again (search_console.dataforseo_connect)')
    return { login: creds.login, password: creds.password }
  }
  const now = () => new Date()
  const hosted = () => hostedDataForSeoOf(ctx)
  const client = createModeClient({
    store: dfs,
    own: (c) => createDataForSeoClient(() => opened(c), dfsFetch),
    managed: () => createManagedClient(hosted),
  })
  return {
    now,
    dfs,
    gateway: createDfsGateway({ client, store: dfs, now }),
    hosted,
    clientWith: (c) => createDataForSeoClient(() => c, dfsFetch),
    sealCredentials: async (c) => (await sealer()).seal(DFS_CREDENTIALS_SECRET, JSON.stringify({ login: c.login, password: c.password })),
    search: new PgSearchConsoleStore(sql),
    plans: new PgPlanStore(sql),
  }
}
