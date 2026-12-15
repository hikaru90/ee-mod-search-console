<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- the status filter and one research are this page + a query string */
  import Settings from '@lucide/svelte/icons/settings'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, Input, PageFrame, PageHeader, resolve, Textarea, uiLocale, type PageProps } from 'eigen-sdk/official/ui'
  import BuyCredit from '../../../../components/buy-credit.svelte'
  import KeywordTable from '../../../../components/keyword-table.svelte'
  import SeoTabs from '../../../../components/seo-tabs.svelte'
  import { DFS_LOCATIONS, dfsMessages } from '../../../../dataforseo/messages'
  import { chargeRate, charged, geoMonthUsd, numbersUsd, ranksMonthUsd, researchUsd, type ChargeRate } from '../../../../dataforseo/prices'
  import { DEFAULT_RESEARCH_IDEAS, limitOf, MAX_SEEDS, type DfsCurrency } from '../../../../dataforseo/types'
  import { searchConsoleMessages } from '../../../../messages'
  import type { actions, load } from './+page.server'

  /**
   * SEO → Keywords (DataForSEO): find keywords around a few search terms, see how often each is searched
   * and how hard it is, and decide which ones the company targets. Every number and button is a
   * search_console.* tool (keyword_research, keywords, keywords_decide, keywords_add, plan_start, geo_*).
   * Every paid button shows its estimate before the click, in the connection's money (dataforseo_prices:
   * EUR as the credit is charged on eigenEnterprise's data account, USD on the company's own login); a used-up
   * credit shows "Buy credit" instead of an error.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(dfsMessages, uiLocale)
  const sc = messageFns(searchConsoleMessages, uiLocale)
  const settingsHref = resolve('/m/search-console/settings')
  const when = (iso: string) => new Date(iso).toLocaleDateString(uiLocale(), { dateStyle: 'medium' })
  const usd = (n: number) => n.toLocaleString(uiLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const ATTEMPTED = {
    research: () => m.dfs_attempted_research(),
    decide: () => m.dfs_attempted_decide(),
    add: () => m.dfs_attempted_add(),
    plan: () => m.dfs_attempted_plan(),
    geo: () => m.dfs_attempted_geo(),
  } as const
  const FILTERS = [
    { id: 'target', label: () => m.dfs_filter_target() },
    { id: 'idea', label: () => m.dfs_filter_idea() },
    { id: 'dismissed', label: () => m.dfs_filter_dismissed() },
  ] as const
  const EMPTY = { target: () => m.dfs_empty_target(), idea: () => m.dfs_empty_idea(), dismissed: () => m.dfs_empty_dismissed() } as const
  const JOB = { collect: () => m.dfs_job_collect(), ranks: () => m.dfs_job_ranks(), refresh: () => m.dfs_job_refresh(), geo: () => m.dfs_job_geo() } as const
  const ENGINE: Record<string, () => string> = {
    chat_gpt_scraper: () => m.dfs_geo_engine_chat_gpt_scraper(),
    google_ai_overview: () => m.dfs_geo_engine_google_ai_overview(),
    chat_gpt_responses: () => m.dfs_geo_engine_chat_gpt_responses(),
  }

  const failure = $derived(form && 'error' in form ? form : null)
  const s = $derived(data.dfs.settings)
  const mode = $derived(data.dfs.mode)
  /** The monthly limit of the connection's mode (USD own, EUR managed). */
  const limit = $derived(mode === null ? null : limitOf(s, mode))
  const ready = $derived(data.dfs.connected && limit !== null)

  // ── Money: estimates before the click (dataforseo/prices.ts), spend in the mode's money ──
  const offer = $derived(data.prices?.managed ?? null)
  /** Own login: USD at DataForSEO's price; managed: EUR at the Cloud's markup × rate (none while the Cloud gives no price). */
  const rate = $derived<ChargeRate | null>(mode === null ? null : chargeRate(mode, offer !== null && offer.available === true ? offer : null))
  const money = (n: number, currency: DfsCurrency) => new Intl.NumberFormat(uiLocale(), { style: 'currency', currency }).format(n)
  const cost = (usd: number, r: ChargeRate) => money(charged(usd, r), r.currency)
  const researchEstimate = $derived(
    rate ? { amount: cost(researchUsd(DEFAULT_RESEARCH_IDEAS, 0).ideas, rate), most: cost(researchUsd(DEFAULT_RESEARCH_IDEAS, MAX_SEEDS).most, rate) } : null,
  )
  /** A typed list's length ("a, b" → 2), as the action splits it: structure, not meaning. */
  const listCount = (v: FormDataEntryValue | null, sep: RegExp) => (typeof v === 'string' ? v.split(sep).filter((x) => x.trim().length > 0).length : 0)
  let addCount = $state(0)
  const addEstimate = $derived(rate ? cost(numbersUsd(Math.max(1, addCount)), rate) : null)
  let questionCount = $state<number | null>(null)
  const geoCount = $derived(questionCount ?? data.questions.length)
  const geoEstimate = $derived(rate && s.geoEngines.length > 0 ? cost(geoMonthUsd(geoCount, s.geoEngines), rate) : null)
  /** Targets' daily ranks for a month, for the decide bar's Target (only with rank tracking on). */
  const rankEstimate = $derived(rate && s.trackRanks ? (n: number) => cost(ranksMonthUsd(n, s.rankDepth), rate) : null)
  const spendLine = $derived(
    mode === 'managed' && limit !== null
      ? m.dfs_spend_charged({ spent: money(data.dfs.monthToDateEur, 'EUR'), limit: money(limit, 'EUR') })
      : limit !== null
        ? m.dfs_spend({ spent: usd(data.dfs.monthToDateUsd), limit: usd(limit) })
        : null,
  )
  /** Where research asks, in words: the country and language names of the settings' codes. */
  const where = $derived.by(() => {
    if (s.locationCode === null || s.languageCode === null) return null
    const region = DFS_LOCATIONS.find((l) => l.code === s.locationCode)?.region
    const country = region ? (new Intl.DisplayNames([uiLocale()], { type: 'region' }).of(region) ?? region) : String(s.locationCode)
    const language = new Intl.DisplayNames([uiLocale()], { type: 'language' }).of(s.languageCode) ?? s.languageCode
    return { location: country, language }
  })
  const failedRuns = $derived(
    Object.entries(data.dfs.lastRuns)
      .filter(([, r]) => !r.ok)
      .map(([job, r]) => ({ job: job as keyof typeof JOB, error: r.error ?? '', reason: r.reason })),
  )
  /** The credit is used up (a click, a background job, or the Cloud says so now): one "Buy credit", no error. */
  const outOfCredit = $derived(
    failure?.reason === 'out_of_credit' ||
      failedRuns.some((r) => r.reason === 'out_of_credit') ||
      (mode === 'managed' && offer !== null && offer.available === false && offer.code === 'out_of_credit'),
  )
  let researching = $state(false)
  const filterHref = (status: string) => `?${new URLSearchParams({ status, ...(data.researchId !== null ? { research: String(data.researchId) } : {}), ...(data.site ? { site: data.site } : {}) }).toString()}`
  /** The newest answer per question × engine, as a lookup. */
  const geoBy = $derived(new Map(data.geo.map((r) => [`${r.questionId}|${r.engine}`, r])))
</script>

<svelte:head><title>{docTitle(m.dfs_title())}</title></svelte:head>

<PageFrame testid="seo-keywords">
  <PageHeader title={sc.search_console_title()} part="search-console" infoLabel={m.dfs_title()}>
    {#snippet info()}<p class="text-sm">{m.dfs_intro()}</p>{/snippet}
    {#snippet actions()}
      <Button
        href={settingsHref}
        variant="outline"
        size="icon"
        class="size-10"
        aria-label={sc.search_console_settings()}
        title={sc.search_console_settings()}
        data-testid="seo-settings-link">
        <Settings class="size-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    {/snippet}
  </PageHeader>

  <SeoTabs current="keywords" />

  {#if outOfCredit}
    <BuyCredit class="mt-5" />
  {/if}
  {#if failure && failure.reason !== 'out_of_credit'}
    <ErrorNotice class="mt-5 text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
  {/if}
  {#if data.admin && mode === 'managed' && offer && offer.available === false && offer.code !== 'out_of_credit'}
    <p class="mt-5 text-xs text-destructive" role="status">{m.dfs_managed_unavailable({ reason: offer.reason })}</p>
  {/if}
  {#if data.pricesError}
    <ErrorNotice class="mt-5 text-xs" error={data.pricesError.error} agent={data.pricesError.agent} attempted={m.dfs_attempted_prices()} />
  {/if}

  {#if !ready}
    <section class="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-14 text-center" data-testid="dfs-setup">
      <h2 class="text-base font-medium">{m.dfs_title()}</h2>
      <p class="max-w-lg text-sm text-muted-foreground">
        {#if !data.dfs.connected}
          {data.admin ? m.dfs_not_connected_admin() : m.dfs_not_connected_member()}
        {:else}
          {m.dfs_limit_missing()}
        {/if}
      </p>
      {#if data.admin}<Button href={settingsHref} size="lg">{m.dfs_open_settings()}</Button>{/if}
    </section>
  {/if}

  {#if data.admin && ready}
    <section class="mt-6 space-y-3 rounded-2xl border border-border bg-card p-5" data-testid="dfs-research">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <div class="space-y-1">
          <h2 class="text-base font-medium">{m.dfs_research_title()}</h2>
          <p class="text-sm text-muted-foreground">{m.dfs_research_help()}</p>
        </div>
        {#if spendLine}
          <span class="text-xs text-muted-foreground tabular-nums" data-testid="dfs-spend">{spendLine}</span>
        {/if}
      </div>
      {#if where}
        <form
          method="post"
          action="?/research"
          class="flex flex-wrap items-center gap-2"
          use:enhance={() => {
            researching = true
            return async ({ update }) => {
              await update()
              researching = false
            }
          }}>
          <Input
            name="seeds"
            required
            autocomplete="off"
            aria-label={m.dfs_research_label()}
            placeholder={m.dfs_research_placeholder()}
            class="h-10 min-w-0 flex-1"
            data-testid="dfs-seeds" />
          <Button type="submit" class="h-10" disabled={researching} data-testid="dfs-research-start">{m.dfs_research_start()}</Button>
        </form>
        <p class="text-xs text-muted-foreground">
          {m.dfs_research_where(where)}
          {#if researchEstimate}· <span class="tabular-nums" data-testid="dfs-research-estimate">{m.dfs_estimate_research(researchEstimate)}</span>{/if}
          · <a href={settingsHref} class="underline-offset-2 hover:underline">{sc.search_console_settings()}</a>
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">
          {m.dfs_place_missing()} <a href={settingsHref} class="underline underline-offset-2">{m.dfs_open_settings()}</a>
        </p>
      {/if}
      {#if data.researches.length > 0}
        <div class="space-y-1.5 pt-1">
          <h3 class="text-xs font-medium text-muted-foreground">{m.dfs_recent_research()}</h3>
          <ul class="flex flex-wrap gap-1.5" data-testid="dfs-researches">
            {#each data.researches as r (r.id)}
              <li>
                <a
                  href={`?${new URLSearchParams({ status: 'idea', research: String(r.id) }).toString()}`}
                  aria-current={data.researchId === r.id ? 'true' : undefined}
                  title={m.dfs_research_item({ n: r.found, when: when(r.at) })}
                  class="inline-block rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted {data.researchId === r.id ? 'bg-muted font-medium' : ''}">{r.seeds.join(', ')}</a>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </section>
  {/if}

  {#each failedRuns.filter((r) => r.reason !== 'out_of_credit') as f (f.job)}
    <p class="mt-4 text-xs text-destructive [overflow-wrap:anywhere]" role="status">{m.dfs_last_run_failed({ job: JOB[f.job]?.() ?? f.job, error: f.error })}</p>
  {/each}

  {#if data.dfs.connected || data.counts.target + data.counts.idea + data.counts.dismissed > 0}
    <section class="mt-6 overflow-hidden rounded-2xl border border-border bg-card" aria-label={m.dfs_title()}>
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-2 pt-2">
        <div class="flex" role="tablist" aria-label={m.dfs_filter_label()}>
          {#each FILTERS as f (f.id)}
            <a
              href={filterHref(f.id)}
              role="tab"
              aria-selected={data.filter === f.id}
              data-testid={`dfs-filter-${f.id}`}
              class="-mb-px border-b-2 px-4 py-2.5 text-sm transition-colors {data.filter === f.id
                ? 'border-foreground font-medium text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'}">
              {f.label()} <span class="text-xs text-muted-foreground tabular-nums">{data.counts[f.id]}</span>
            </a>
          {/each}
        </div>
        <p class="px-2 pb-2 text-xs text-muted-foreground">
          {#if data.searchConsole}
            {m.dfs_google_help({ site: data.searchConsole.siteUrl })}
          {:else}
            {m.dfs_google_no_property()}
          {/if}
        </p>
      </div>
      {#if data.research}
        <p class="border-b border-border px-4 py-2 text-xs text-muted-foreground" data-testid="dfs-one-research">
          {m.dfs_showing_research({ seeds: data.research.seeds.join(', ') })}
          <a href={`?${new URLSearchParams({ status: data.filter }).toString()}`} class="ml-1 font-medium text-foreground underline-offset-2 hover:underline">{m.dfs_show_all()}</a>
        </p>
      {/if}
      {#if data.keywords.length === 0}
        <p class="px-4 py-10 text-center text-sm text-muted-foreground">{EMPTY[data.filter]()}</p>
      {:else}
        {#key `${data.filter}|${data.researchId}`}
          <KeywordTable rows={data.keywords} status={data.filter} admin={data.admin} planSite={data.site} {rankEstimate} />
        {/key}
      {/if}
    </section>
  {/if}

  {#if data.admin && data.dfs.connected}
    <section class="mt-6 space-y-3 rounded-2xl border border-border bg-card p-5" data-testid="dfs-add">
      <h2 class="text-base font-medium">{m.dfs_add_title()}</h2>
      <form
        method="post"
        action="?/add"
        class="flex flex-wrap items-center gap-2"
        use:enhance
        oninput={(e) => (addCount = listCount(new FormData(e.currentTarget).get('keywords'), /[,\n]/))}>
        <Input name="keywords" required autocomplete="off" aria-label={m.dfs_add_label()} placeholder={m.dfs_add_placeholder()} class="h-10 min-w-0 flex-1" data-testid="dfs-add-keywords" />
        <Button type="submit" variant="outline" class="h-10" data-testid="dfs-add-start">{m.dfs_add_start()}</Button>
      </form>
      <p class="text-xs text-muted-foreground">
        {m.dfs_add_note()}
        {#if addEstimate}<span class="tabular-nums" data-testid="dfs-add-estimate">{m.dfs_estimate_add({ amount: addEstimate })}</span>{/if}
      </p>
    </section>
  {/if}

  {#if data.questions.length > 0 || (data.admin && data.dfs.connected)}
    <section class="mt-6 space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="dfs-geo">
      <div class="space-y-1">
        <h2 class="text-base font-medium">{m.dfs_geo_title()}</h2>
        <p class="text-sm text-muted-foreground">{m.dfs_geo_help()}</p>
        {#if s.geoEngines.length === 0}<p class="text-xs text-muted-foreground">{m.dfs_geo_off()}</p>{/if}
      </div>
      {#if data.questions.length > 0}
        {#if data.geo.length === 0}
          <p class="text-xs text-muted-foreground">{m.dfs_geo_none_yet()}</p>
        {/if}
        <ul class="divide-y divide-border rounded-xl border border-border text-sm" data-testid="dfs-geo-results">
          {#each data.questions as q (q.id)}
            <li class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
              <span class="min-w-0 [overflow-wrap:anywhere]">{q.question}</span>
              <span class="flex flex-wrap gap-1.5">
                {#each s.geoEngines as e (e)}
                  {@const r = geoBy.get(`${q.id}|${e}`)}
                  {#if r}
                    <span
                      class="rounded-full border border-border px-2 py-0.5 text-xs {r.cited ? 'font-medium text-foreground' : 'text-muted-foreground'}"
                      title={r.citedUrls.join('\n')}>
                      {ENGINE[e]?.() ?? e}: {r.status === 'no_data' ? m.dfs_geo_no_data() : r.cited ? m.dfs_geo_cited() : m.dfs_geo_not_cited()}
                    </span>
                  {/if}
                {/each}
              </span>
            </li>
          {/each}
        </ul>
        {#if data.latestWeek}<p class="text-xs text-muted-foreground">{data.latestWeek}</p>{/if}
      {/if}
      {#if data.admin && data.dfs.connected}
        <form
          method="post"
          action="?/geo"
          class="space-y-2"
          use:enhance
          oninput={(e) => (questionCount = listCount(new FormData(e.currentTarget).get('questions'), /\n/))}>
          <Textarea
            name="questions"
            rows={4}
            aria-label={m.dfs_geo_questions_label()}
            placeholder={m.dfs_geo_questions_label()}
            value={data.questions.map((q) => q.question).join('\n')}
            data-testid="dfs-geo-questions" />
          <Button type="submit" size="sm" variant="outline" data-testid="dfs-geo-save">{m.dfs_geo_save()}</Button>
          {#if geoEstimate}<span class="ml-2 text-xs text-muted-foreground tabular-nums" data-testid="dfs-geo-estimate">{m.dfs_estimate_geo_month({ amount: geoEstimate, n: geoCount })}</span>{/if}
          {#if form && 'ok' in form && form.action === 'geo'}<span class="ml-2 text-xs text-muted-foreground" role="status">{m.dfs_saved()}</span>{/if}
        </form>
      {/if}
    </section>
  {/if}
</PageFrame>
