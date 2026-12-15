// Search Console as an official module (plan/phase-seo-modules.md §2): built by scripts/module-build
// into modules-dist/search-console/<version>/ and loaded by the core's module host. Its tables are its
// own (migrations/, schema mod_search_console, reached through ctx.data.db()); Google sign-in goes through
// the host OAuth service (oauthOf(ctx)); the Bing API key is sealed by the host (secretsOf(ctx)). It imports only the SDK. Display name: SEO. Its page /m/search-console is routes/, a client of its tools.
// start() arms the sync tick (every minute, outside any request): while the module is on, every due
// property syncs in the background (sync/schedule.ts: never synced, asked for by sync_now, or the
// daily run), every site reading search_console.crawl_site asked for (and the ones the module asks for
// itself: never read, a week old, a keyword plan waiting), the keyword plans (plans/jobs.ts: work out,
// deploy, re-check), and DataForSEO's jobs (dataforseo/schedule.ts: rank checks, the targets' monthly
// numbers, the weekly AI answers; nothing without a login and a monthly limit). stop() clears it.
// SEO is a paid feature (plan-gate.ts): without it in the company's plan, writes refuse and the tick rests.
import { defineOfficialModule, planOf, type OfficialModuleContext } from 'eigen-sdk/official'
import { bindSearchConsole, dataForSeoDeps, searchConsoleDeps } from './live'
import { runDueDataForSeo } from './dataforseo/schedule'
import { createDataForSeoTools } from './dataforseo/tools'
import { searchConsoleManifest } from './manifest'
import { gateWrites } from './plan-gate'
import { runDueCrawls } from './site/crawl'
import { runDueSyncs } from './sync/schedule'
import { requestSiteReadings, runDeploys, runPlanJobs, runRechecks } from './plans/jobs'
import { createSearchConsoleTools } from './tools'
import { SEARCH_CONSOLE_MODULE_ID, SYNC_TICK_MS } from './types'

let tick: ReturnType<typeof setInterval> | null = null
let running: Promise<void> | null = null

function stop(): void {
  if (tick) clearInterval(tick)
  tick = null
}

/** One tick: nothing while the module is off, the plan does not include SEO, or a pass still runs; otherwise every due property. */
export async function searchConsoleTick(ctx: OfficialModuleContext): Promise<void> {
  if (running || !(await ctx.activations.get(SEARCH_CONSOLE_MODULE_ID))) return
  if (!(await planOf(ctx).includes('seo'))) return
  running = (async () => {
    const d = await searchConsoleDeps()
    for (const o of await runDueSyncs(d)) {
      if (o.status === 'failed') console.error('[search-console] sync failed (recorded on the property; tried again tomorrow or on sync_now)', o)
      else if (o.status === 'synced') console.info('[search-console] synced', { propertyId: o.propertyId, window: o.window, days: o.days })
    }
    // Site readings: asked for (search_console.crawl_site), and by itself when a site was never read,
    // its reading is a week old, or a keyword plan waits for one (plans/jobs.ts).
    const asked = await requestSiteReadings(d)
    if (asked.length) console.info('[search-console] site reading asked for', { properties: asked })
    for (const o of await runDueCrawls({ now: d.now, store: d.store, site: d.site, fetch: (input, init) => fetch(input, init) })) {
      if (o.status === 'failed') console.error('[search-console] site reading failed (recorded; read again with crawl_site)', o)
      else if (o.status === 'read') console.info('[search-console] site read', o)
    }
    // Keyword plans: work out the waiting ones, deploy what was applied or undone, re-check the due ones.
    for (const o of await runPlanJobs(d)) {
      if (o.status === 'failed') console.error('[search-console] keyword plan failed (recorded on the plan)', o)
      else console.info('[search-console] keyword plan', o)
    }
    for (const o of await runDeploys(d)) {
      if (o.state === 'failed') console.error('[search-console] keyword plan deploy failed (recorded on the plan; Deploy again)', o)
      else console.info('[search-console] keyword plan deployed', o)
    }
    const rechecked = await runRechecks(d)
    if (rechecked.length) console.info('[search-console] keyword plans re-checked', { plans: rechecked })
    // DataForSEO: what is due (outcomes are kept in dfs_schedule.last_runs and shown on the Keywords tab).
    const dfs = await dataForSeoDeps()
    for (const o of await runDueDataForSeo({ store: dfs.dfs, gateway: dfs.gateway, now: dfs.now })) {
      if (o.ok) console.info('[search-console] dataforseo', { job: o.job, result: o.result })
      else console.error('[search-console] dataforseo job failed (kept in its last run; tried again in an hour or on run_now)', { job: o.job, code: o.code, reason: o.reason ?? null, error: o.error })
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
    return gateWrites([...createSearchConsoleTools(searchConsoleDeps), ...createDataForSeoTools(dataForSeoDeps)], () => planOf(ctx).assertIncluded('seo'))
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
