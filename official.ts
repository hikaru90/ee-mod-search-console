// Search Console as an official module (plan/phase-seo-modules.md §2): built by scripts/module-build
// into modules-dist/search-console/<version>/ and loaded by the core's module host. Its tables are its
// own (migrations/, schema mod_search_console, reached through ctx.data.db()); Google sign-in goes through
// the host OAuth service (oauthOf(ctx)); the Bing API key is sealed by the host (secretsOf(ctx)). It imports only the SDK. Display name: SEO. Its page /m/search-console is routes/, a client of its tools.
// start() arms the sync tick (every minute, outside any request): while the module is on, every due
// property syncs in the background (sync/schedule.ts: never synced, asked for by sync_now, or the
// daily run). stop() clears it.
import { defineOfficialModule, type OfficialModuleContext } from '../../contracts/sdk/official'
import { bindSearchConsole, searchConsoleDeps } from './live'
import { searchConsoleManifest } from './manifest'
import { runDueSyncs } from './sync/schedule'
import { createSearchConsoleTools } from './tools'
import { SEARCH_CONSOLE_MODULE_ID, SYNC_TICK_MS } from './types'

let tick: ReturnType<typeof setInterval> | null = null
let running: Promise<void> | null = null

function stop(): void {
  if (tick) clearInterval(tick)
  tick = null
}

/** One tick: nothing while the module is off or a pass still runs; otherwise every due property. */
export async function searchConsoleTick(ctx: Pick<OfficialModuleContext, 'activations'>): Promise<void> {
  if (running || !(await ctx.activations.get(SEARCH_CONSOLE_MODULE_ID))) return
  running = (async () => {
    for (const o of await runDueSyncs(await searchConsoleDeps())) {
      if (o.status === 'failed') console.error('[search-console] sync failed (recorded on the property; tried again tomorrow or on sync_now)', o)
      else if (o.status === 'synced') console.info('[search-console] synced', { propertyId: o.propertyId, window: o.window, days: o.days })
    }
  })()
  try {
    await running
  } finally {
    running = null
  }
}

export default defineOfficialModule({
  manifest: searchConsoleManifest,
  tools: (ctx: OfficialModuleContext) => {
    bindSearchConsole(ctx)
    return createSearchConsoleTools(searchConsoleDeps)
  },
  start: (ctx: OfficialModuleContext) => {
    bindSearchConsole(ctx)
    stop()
    tick = setInterval(() => {
      void searchConsoleTick(ctx).catch((err: unknown) => {
        // A property's failure is recorded inside; this is the tick itself (the db, the property list).
        console.error('[search-console] tick failed (tried again next tick)', err)
      })
    }, SYNC_TICK_MS)
  },
  stop,
})
