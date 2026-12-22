<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- a followed site links to the SEO page + its query string */
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, Checkbox, docTitle, enhance, ErrorNotice, Input, Label, NativeSelect, page, PageFrame, PageHeader, resolve, uiLocale, type PageProps, Heading } from 'eigen-sdk/official/ui'
  import { searchConsoleMessages } from '../../../../messages'
  import { planMessages } from '../../../../plans/messages'
  import BuyCredit from '../../../../components/buy-credit.svelte'
  import { DFS_LANGUAGES, DFS_LOCATIONS, dfsMessages } from '../../../../dataforseo/messages'
  import { chargeRate, charged, geoMonthUsd, ranksMonthUsd, type ChargeRate } from '../../../../dataforseo/prices'
  import { DEFAULT_MANAGED_LIMIT_EUR, GEO_ENGINES, RANK_DEPTHS, type GeoEngine } from '../../../../dataforseo/types'
  import type { Property } from '../../../../page-server'
  import type { actions, load } from './+page.server'

  /**
   * SEO settings: sign in with Google for Search Console (through the company's sign-in app), paste
   * the Bing Webmaster Tools key, add the sites to follow, and each site's sync. Every button is a
   * search_console.* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(searchConsoleMessages, uiLocale)
  const pm = messageFns(planMessages, uiLocale)
  const dm = messageFns(dfsMessages, uiLocale)
  const regionName = (region: string) => new Intl.DisplayNames([uiLocale()], { type: 'region' }).of(region) ?? region
  const languageName = (code: string) => new Intl.DisplayNames([uiLocale()], { type: 'language' }).of(code) ?? code
  const GEO_LABEL: Record<string, () => string> = {
    chat_gpt_scraper: () => dm.dfs_geo_engine_chat_gpt_scraper(),
    google_ai_overview: () => dm.dfs_geo_engine_google_ai_overview(),
    chat_gpt_responses: () => dm.dfs_geo_engine_chat_gpt_responses(),
  }
  /** The site's domain as a hint for DataForSEO's target domain (sc-domain:example.com or https://www.example.com/). */
  const domainHint = $derived.by(() => {
    const first = data.status.properties[0]?.siteUrl
    if (!first) return 'example.com'
    if (first.startsWith('sc-domain:')) return first.slice('sc-domain:'.length)
    try {
      return new URL(first).hostname.replace(/^www\./, '')
    } catch {
      return 'example.com'
    }
  })

  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  const SYNC_WORDS = {
    running: () => m.search_console_sync_running(),
    ok: () => m.search_console_sync_ok(),
    failed: () => m.search_console_sync_failed(),
  } as const
  const ATTEMPTED = {
    connect: () => m.search_console_attempted_connect(),
    add: () => m.search_console_attempted_add(),
    sync: () => m.search_console_attempted_sync(),
    disconnect: () => m.search_console_attempted_disconnect(),
    bingConnect: () => m.search_console_attempted_bing_connect(),
    bingDisconnect: () => m.search_console_attempted_bing_disconnect(),
    dfsConnect: () => dm.dfs_attempted_connect(),
    dfsUseManaged: () => dm.dfs_attempted_use_managed(),
    dfsDisconnect: () => dm.dfs_attempted_disconnect(),
    dfsSettings: () => dm.dfs_attempted_settings(),
  } as const

  // ── DataForSEO: the mode's money and the month's estimates (dataforseo/prices.ts, one price table) ──
  /** eigenEnterprise's data account: available (its markup and rate), or why not; null when the prices could not be read. */
  const offer = $derived(data.prices?.managed ?? null)
  const percentOf = (markup: number) => Math.round((markup - 1) * 100)
  /** How DataForSEO's USD price is charged in the connection's mode (null: not connected, or managed without a price today). */
  const rate = $derived<ChargeRate | null>(
    data.dfs.mode === null ? null : chargeRate(data.dfs.mode, offer !== null && offer.available === true ? offer : null),
  )
  const amount = (usd: number, r: ChargeRate) => new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: r.currency }).format(charged(usd, r))
  const eur = (n: number) => new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: 'EUR' }).format(n)
  /** What the form shows now (it changes before Save): rank tracking, depth and AI engines, for the month's estimate. */
  type Draft = { trackRanks: boolean; rankDepth: number; geoEngines: GeoEngine[] }
  let draft = $state<Draft | null>(null)
  const plan = $derived<Draft>(draft ?? { trackRanks: data.dfs.settings.trackRanks, rankDepth: data.dfs.settings.rankDepth, geoEngines: data.dfs.settings.geoEngines })
  function readDraft(e: Event & { currentTarget: HTMLFormElement }): void {
    const f = new FormData(e.currentTarget)
    draft = {
      trackRanks: f.get('trackRanks') === 'on',
      rankDepth: Number(f.get('rankDepth') ?? data.dfs.settings.rankDepth),
      geoEngines: f.getAll('geoEngines').filter((v): v is GeoEngine => (GEO_ENGINES as readonly unknown[]).includes(v)),
    }
  }
  /** A kit Checkbox fires no native `change` (readDraft never hears it), so a tick sets the draft itself. */
  function pickEngine(engine: GeoEngine, on: boolean): void {
    draft = { ...plan, geoEngines: GEO_ENGINES.filter((e) => (e === engine ? on : plan.geoEngines.includes(e))) }
  }
  const ranksMonth = $derived(rate && plan.trackRanks ? amount(ranksMonthUsd(data.dfs.targets, plan.rankDepth), rate) : null)
  const geoMonth = $derived(rate && plan.geoEngines.length > 0 ? amount(geoMonthUsd(data.dfs.activeQuestions, plan.geoEngines), rate) : null)

  const googleProps = $derived(data.status.properties.filter((p) => p.engine === 'google'))
  const bingProps = $derived(data.status.properties.filter((p) => p.engine === 'bing'))
  const googleToAdd = $derived((data.sites?.sites ?? []).filter((s) => !s.added))
  const bingToAdd = $derived(
    (data.bingSites?.sites ?? []).filter((s) => s.verified && !s.added && !bingProps.some((p) => p.siteUrl === s.siteUrl)),
  )
  const failure = $derived(form && 'error' in form ? form : null)
  const syncAsked = $derived(form && 'ok' in form && form.action === 'sync' ? form.siteUrl : null)
</script>

<svelte:head><title>{docTitle(m.search_console_settings_title())}</title></svelte:head>

{#snippet followed(props: Property[], testid: string)}
  {#if props.length > 0}
    <div class="space-y-2 border-t border-border pt-4">
      <Heading level={3}>{m.search_console_added_properties()}</Heading>
      <ul class="divide-y divide-border rounded-xl border border-border" data-testid={testid}>
        {#each props as p (p.siteUrl)}
          <li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
            <div class="min-w-0 space-y-0.5">
              <a
                href={`${resolve('/m/search-console')}?engine=${p.engine}&site=${encodeURIComponent(p.siteUrl)}`}
                class="text-sm font-medium [overflow-wrap:anywhere] hover:underline">{p.siteUrl}</a>
              {#if p.account}<p class="text-xs text-muted-foreground">{m.search_console_reads_through({ account: p.account })}</p>{/if}
              {#if !p.connected}<p class="text-xs text-destructive">{m.search_console_not_connected_property()}</p>{/if}
              <p class="text-xs text-muted-foreground">
                {p.syncedFrom && p.syncedThrough ? m.search_console_stored({ from: p.syncedFrom, through: p.syncedThrough }) : m.search_console_nothing_stored()}
              </p>
              <p class="text-xs text-muted-foreground" data-testid="search-console-last-sync">
                {#if p.lastSync}
                  {m.search_console_last_sync({ when: when(p.lastSync.startedAt) })} · {SYNC_WORDS[p.lastSync.status]()}
                  {#if p.lastSync.error}<span class="block text-destructive [overflow-wrap:anywhere]">{p.lastSync.error}</span>{/if}
                {:else}
                  {m.search_console_never_synced()}
                {/if}
              </p>
              {#if p.syncRequested || syncAsked === p.siteUrl}
                <p class="text-xs text-muted-foreground" role="status">{m.search_console_sync_requested()}</p>
              {/if}
            </div>
            <form method="post" action="?/sync" use:enhance>
              <input type="hidden" name="siteUrl" value={p.siteUrl} />
              <input type="hidden" name="engine" value={p.engine} />
              <Button type="submit" variant="outline" data-testid={`seo-sync-${p.engine}`}>{m.search_console_sync_now()}</Button>
            </form>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
{/snippet}

{#snippet addable(rows: Array<{ siteUrl: string }>, engine: 'google' | 'bing', empty: string, testid: string)}
  <div class="space-y-2">
    <Heading level={3}>{m.search_console_pick_site()}</Heading>
    {#if rows.length === 0}
      <p class="text-xs text-muted-foreground">{empty}</p>
    {:else}
      <ul class="divide-y divide-border rounded-xl border border-border" data-testid={testid}>
        {#each rows as s (s.siteUrl)}
          <li class="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
            <span class="[overflow-wrap:anywhere]">{s.siteUrl}</span>
            <form method="post" action="?/add" use:enhance>
              <input type="hidden" name="siteUrl" value={s.siteUrl} />
              <input type="hidden" name="engine" value={engine} />
              <Button type="submit" variant="outline">{m.search_console_add()}</Button>
            </form>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/snippet}

<PageFrame testid="search-console-settings">
  <PageHeader title={m.search_console_settings_title()} part="search-console" description={m.search_console_settings_intro()}>
    {#snippet actions()}
      <Button href={resolve('/m/search-console')} variant="outline" data-testid="seo-back">
        <ArrowLeft class="size-4" aria-hidden="true" />
        {m.search_console_back()}
      </Button>
    {/snippet}
  </PageHeader>

  <div class="mt-6 max-w-2xl space-y-6">
    {#if failure && failure.reason === 'out_of_credit'}
      <BuyCredit />
    {:else if failure}
      <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
    {/if}

    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="search-console-connection">
      <Heading level={2}>{m.search_console_google()}</Heading>
      {#if !data.status.google.configured}
        <!-- Hosted: Cloud's relay is the way and there is no Sign-in apps page; only say it is not reachable now. -->
        {#if page.data.shell?.hosted}
          <p class="text-sm text-muted-foreground" data-testid="search-console-relay-unreachable">{m.search_console_relay_unreachable()}</p>
        {:else}
          <p class="text-sm text-muted-foreground">
            {m.search_console_google_not_set_up()}
            <a class="underline underline-offset-2 hover:text-foreground" href={resolve('/settings/sign-in-apps')}>{m.search_console_sign_in_apps()}</a>
          </p>
        {/if}
      {:else if !data.admin}
        {#if googleProps.length === 0}<p class="text-sm text-muted-foreground">{m.search_console_admin_only()}</p>{/if}
      {:else if data.status.you?.connected}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm">
            {data.status.you.account ? m.search_console_connected_as({ account: data.status.you.account }) : m.search_console_connected_unknown()}
          </span>
          <form method="post" action="?/disconnect" use:enhance>
            <Button type="submit" variant="outline" data-testid="search-console-disconnect">{m.search_console_disconnect()}</Button>
          </form>
        </div>
        {#if data.sitesReconnect}
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-4" data-testid="search-console-reconnect">
            <p class="min-w-0 flex-1 text-sm text-muted-foreground">{data.sitesReconnect}</p>
            <form method="post" action="?/connect">
              <Button type="submit" data-testid="search-console-connect-again">{m.search_console_connect_again()}</Button>
            </form>
          </div>
        {:else if data.sitesError}
          <ErrorNotice class="text-xs" error={data.sitesError.error} agent={data.sitesError.agent} attempted={m.search_console_attempted_sites()} />
        {:else if data.sites}
          {@render addable(googleToAdd, 'google', m.search_console_no_sites(), 'search-console-sites')}
        {/if}
      {:else}
        <form method="post" action="?/connect">
          <Button type="submit" data-testid="search-console-connect">{m.search_console_connect()}</Button>
        </form>
      {/if}
      {@render followed(googleProps, 'seo-google-properties')}
    </section>

    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-bing-connection">
      <div class="space-y-1">
        <Heading level={2}>{m.search_console_bing()}</Heading>
        <p class="text-xs text-muted-foreground">{m.search_console_bing_periods_note()}</p>
      </div>
      {#if !data.admin}
        {#if !data.status.bing.connected}<p class="text-sm text-muted-foreground">{m.search_console_bing_admin_only()}</p>{/if}
      {:else if data.status.bing.connected}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm">
            {data.status.bing.connectedBy ? m.search_console_bing_connected_by({ name: data.status.bing.connectedBy }) : m.search_console_bing_connected()}{data.status.bing.connectedAt ? ` · ${when(data.status.bing.connectedAt)}` : ''}
          </span>
          <form method="post" action="?/bingDisconnect" use:enhance>
            <Button type="submit" variant="outline" data-testid="seo-bing-disconnect">{m.search_console_disconnect()}</Button>
          </form>
        </div>
        {#if data.bingSitesError}
          <ErrorNotice class="text-xs" error={data.bingSitesError.error} agent={data.bingSitesError.agent} attempted={m.search_console_attempted_bing_sites()} />
        {:else if data.bingSites}
          {@render addable(bingToAdd, 'bing', m.search_console_bing_no_sites(), 'seo-bing-sites')}
        {/if}
      {:else}
        <p class="text-sm text-muted-foreground">{m.search_console_bing_key_help()}</p>
        <form method="post" action="?/bingConnect" use:enhance class="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            name="apiKey"
            required
            autocomplete="off"
            aria-label={m.search_console_bing_key_label()}
            placeholder={m.search_console_bing_key_placeholder()}
            dictation={false}
            class="min-w-0 flex-1"
            data-testid="seo-bing-key" />
          <Button type="submit" data-testid="seo-bing-connect">{m.search_console_bing_connect()}</Button>
        </form>
      {/if}
      {@render followed(bingProps, 'seo-bing-properties')}
    </section>

    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-dataforseo">
      <div class="space-y-1">
        <Heading level={2}>{dm.dfs_settings_title()}</Heading>
        <p class="text-xs text-muted-foreground">{dm.dfs_settings_help()}</p>
      </div>
      {#if !data.admin}
        {#if !data.dfs.connected}<p class="text-sm text-muted-foreground">{dm.dfs_admin_only()}</p>{/if}
      {:else if data.dfs.connected}
        {@const d = data.dfs}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm" data-testid="seo-dfs-mode">
            {#if d.mode === 'managed'}
              {dm.dfs_managed_connected({ when: d.connectedAt ? when(d.connectedAt) : '' })}
              {#if offer && offer.available === true}
                <span class="block text-xs text-muted-foreground">{dm.dfs_managed_price({ percent: percentOf(offer.markup) })}</span>
              {/if}
            {:else}
              {dm.dfs_connected_as({ login: d.login ?? '', when: d.connectedAt ? when(d.connectedAt) : '' })}
              {#if form && 'ok' in form && form.action === 'dfsConnect' && form.balanceUsd !== null}
                <span class="block text-xs text-muted-foreground">{dm.dfs_balance({ balance: form.balanceUsd.toFixed(2) })}</span>
              {/if}
            {/if}
          </span>
          <form method="post" action="?/dfsDisconnect" use:enhance>
            <Button type="submit" variant="outline" data-testid="seo-dfs-disconnect">{d.mode === 'managed' ? dm.dfs_stop_managed() : m.search_console_disconnect()}</Button>
          </form>
        </div>
        {#if d.mode === 'managed' && offer && offer.available === false}
          {#if offer.code === 'out_of_credit'}
            {#if failure?.reason !== 'out_of_credit'}<BuyCredit />{/if}
          {:else}
            <p class="text-xs text-destructive" role="status">{dm.dfs_managed_unavailable({ reason: offer.reason })}</p>
          {/if}
        {/if}
        {#if data.pricesError}
          <ErrorNotice class="text-xs" error={data.pricesError.error} agent={data.pricesError.agent} attempted={dm.dfs_attempted_prices()} />
        {/if}
        <form method="post" action="?/dfsSettings" use:enhance onchange={readDraft} class="space-y-4 border-t border-border pt-4" data-testid="seo-dfs-settings">
          <div class="grid gap-4 sm:grid-cols-2">
            {#if d.mode === 'managed'}
              <div class="flex min-w-0 flex-col gap-1.5">
                <Label for="seo-dfs-limit-eur">{dm.dfs_limit_label_eur()}</Label>
                <Input
                  type="number"
                  id="seo-dfs-limit-eur" name="monthlyLimitEur"
                  min="1"
                  step="1"
                  value={d.settings.monthlyLimitEur ?? ''}
                  placeholder={String(DEFAULT_MANAGED_LIMIT_EUR)}
                  data-testid="seo-dfs-limit" />
                <span class="text-xs text-muted-foreground">{dm.dfs_limit_help_eur()} {dm.dfs_spent_charged({ spent: eur(d.monthToDateEur) })}</span>
              </div>
            {:else}
              <div class="flex min-w-0 flex-col gap-1.5">
                <Label for="seo-dfs-limit-usd">{dm.dfs_limit_label()}</Label>
                <Input
                  type="number"
                  id="seo-dfs-limit-usd" name="monthlyLimitUsd"
                  min="1"
                  step="1"
                  value={d.settings.monthlyLimitUsd ?? ''}
                  placeholder="20"
                  data-testid="seo-dfs-limit" />
                <span class="text-xs text-muted-foreground">{dm.dfs_limit_help()} {dm.dfs_spent({ spent: d.monthToDateUsd.toFixed(2) })}</span>
              </div>
            {/if}
            <div class="flex min-w-0 flex-col gap-1.5">
              <Label for="seo-dfs-domain">{dm.dfs_domain_label()}</Label>
              <Input
                type="text"
                id="seo-dfs-domain" name="targetDomain"
                dictation={false}
                value={d.settings.targetDomain ?? ''}
                placeholder={domainHint}
                autocomplete="off"
                data-testid="seo-dfs-domain" />
              <span class="text-xs text-muted-foreground">{dm.dfs_domain_help()}</span>
            </div>
            <div class="flex min-w-0 flex-col gap-1.5">
              <Label for="seo-dfs-location">{dm.dfs_location_label()}</Label>
              <NativeSelect id="seo-dfs-location" name="locationCode" containerClass="w-full" data-testid="seo-dfs-location">
                <option value="" selected={d.settings.locationCode === null}>{dm.dfs_choose()}</option>
                {#each DFS_LOCATIONS as l (l.code)}
                  <option value={l.code} selected={d.settings.locationCode === l.code}>{regionName(l.region)}</option>
                {/each}
                {#if d.settings.locationCode !== null && !DFS_LOCATIONS.some((l) => l.code === d.settings.locationCode)}
                  <option value={d.settings.locationCode} selected>{d.settings.locationCode}</option>
                {/if}
              </NativeSelect>
            </div>
            <div class="flex min-w-0 flex-col gap-1.5">
              <Label for="seo-dfs-language">{dm.dfs_language_label()}</Label>
              <NativeSelect id="seo-dfs-language" name="languageCode" containerClass="w-full" data-testid="seo-dfs-language">
                <option value="" selected={d.settings.languageCode === null}>{dm.dfs_choose()}</option>
                {#each DFS_LANGUAGES as code (code)}
                  <option value={code} selected={d.settings.languageCode === code}>{languageName(code)}</option>
                {/each}
                {#if d.settings.languageCode !== null && !DFS_LANGUAGES.includes(d.settings.languageCode)}
                  <option value={d.settings.languageCode} selected>{d.settings.languageCode}</option>
                {/if}
              </NativeSelect>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <div class="flex items-center gap-2">
              <Checkbox id="seo-dfs-track-ranks" name="trackRanks" checked={d.settings.trackRanks} onCheckedChange={(on) => (draft = { ...plan, trackRanks: on })} data-testid="seo-dfs-track-ranks" />
              <Label for="seo-dfs-track-ranks">{dm.dfs_track_ranks_label()}</Label>
            </div>
            <div class="flex items-center gap-2">
              <Label for="seo-dfs-depth" class="text-muted-foreground">{dm.dfs_depth_label()}</Label>
              <NativeSelect id="seo-dfs-depth" name="rankDepth">
                {#each RANK_DEPTHS as n (n)}<option value={n} selected={d.settings.rankDepth === n}>{n}</option>{/each}
              </NativeSelect>
            </div>
            {#if ranksMonth}
              <span class="text-xs text-muted-foreground tabular-nums" data-testid="seo-dfs-ranks-estimate">{dm.dfs_estimate_ranks({ amount: ranksMonth, n: d.targets })}</span>
            {/if}
          </div>
          <fieldset class="space-y-2 text-sm">
            <legend class="font-medium">{dm.dfs_geo_engines_label()}</legend>
            <div class="flex flex-wrap gap-x-6 gap-y-2">
              {#each GEO_ENGINES as e (e)}
                <div class="flex items-center gap-2">
                  <Checkbox id={`seo-dfs-geo-${e}`} name="geoEngines" value={e} checked={d.settings.geoEngines.includes(e)} onCheckedChange={(on) => pickEngine(e, on)} />
                  <Label for={`seo-dfs-geo-${e}`}>{GEO_LABEL[e]?.() ?? e}</Label>
                </div>
              {/each}
            </div>
            {#if geoMonth}
              <p class="text-xs text-muted-foreground tabular-nums" data-testid="seo-dfs-geo-estimate">{dm.dfs_estimate_geo({ amount: geoMonth, n: d.activeQuestions })}</p>
            {/if}
            <div class="flex flex-wrap items-center gap-2">
              <Label for="seo-dfs-llm-model" class="text-muted-foreground">{dm.dfs_llm_model_label()}</Label>
              <Input
                type="text"
                id="seo-dfs-llm-model"
                name="llmResponsesModel"
                dictation={false}
                value={d.settings.llmResponsesModel ?? ''}
                placeholder="gpt-4.1-mini"
                autocomplete="off"
                class="w-44" />
            </div>
          </fieldset>
          <div class="flex items-center gap-3">
            <Button type="submit" data-testid="seo-dfs-save">{dm.dfs_save()}</Button>
            {#if form && 'ok' in form && form.action === 'dfsSettings'}<span class="text-xs text-muted-foreground" role="status">{dm.dfs_saved()}</span>{/if}
          </div>
        </form>
      {:else}
        <!-- Not connected: eigenEnterprise's data account (only when the Cloud offers it) or the company's own login. -->
        <div class="space-y-3 rounded-xl border border-border p-4" data-testid="seo-dfs-managed">
          <Heading level={3}>{dm.dfs_choice_managed_title()}</Heading>
          {#if offer && offer.available === true}
            <p class="text-xs text-muted-foreground">{dm.dfs_choice_managed_help()}</p>
            <form method="post" action="?/dfsUseManaged" use:enhance class="space-y-3">
              <p class="text-sm" data-testid="seo-dfs-managed-price">{dm.dfs_choice_managed_price({ percent: percentOf(offer.markup) })}</p>
              <div class="flex flex-wrap items-end gap-2">
                <div class="flex min-w-0 flex-col gap-1.5">
                  <Label for="seo-dfs-limit-eur">{dm.dfs_limit_label_eur()}</Label>
                  <Input
                    type="number"
                    id="seo-dfs-limit-eur" name="monthlyLimitEur"
                    min="1"
                    step="1"
                    required
                    value={data.dfs.settings.monthlyLimitEur ?? DEFAULT_MANAGED_LIMIT_EUR}
                    class="w-32"
                    data-testid="seo-dfs-managed-limit" />
                </div>
                <Button type="submit" data-testid="seo-dfs-use-managed">{dm.dfs_use_managed()}</Button>
              </div>
            </form>
          {:else if offer && offer.available === false}
            <p class="text-xs text-muted-foreground" data-testid="seo-dfs-managed-unavailable">{dm.dfs_choice_managed_unavailable({ reason: offer.reason })}</p>
          {:else if data.pricesError}
            <ErrorNotice class="text-xs" error={data.pricesError.error} agent={data.pricesError.agent} attempted={dm.dfs_attempted_prices()} />
          {/if}
        </div>
        <div class="space-y-3 rounded-xl border border-border p-4" data-testid="seo-dfs-own">
          <Heading level={3}>{dm.dfs_choice_own_title()}</Heading>
          <p class="text-xs text-muted-foreground">{dm.dfs_choice_own_help()} {dm.dfs_login_help()}</p>
          <form method="post" action="?/dfsConnect" use:enhance class="flex flex-wrap items-center gap-2">
            <Input
              type="text"
              name="login"
              required
              autocomplete="off"
              aria-label={dm.dfs_login_label()}
              placeholder={dm.dfs_login_label()}
              dictation={false}
              class="min-w-0 flex-1"
              data-testid="seo-dfs-login" />
            <Input
              type="password"
              name="password"
              required
              autocomplete="off"
              aria-label={dm.dfs_password_label()}
              placeholder={dm.dfs_password_label()}
              dictation={false}
              class="min-w-0 flex-1"
              data-testid="seo-dfs-password" />
            <Button type="submit" data-testid="seo-dfs-connect">{dm.dfs_connect()}</Button>
          </form>
        </div>
      {/if}
    </section>

    {#if data.admin && data.sources.length > 0}
      <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-site-source">
        <div class="space-y-1">
          <Heading level={2}>{pm.site_source_title()}</Heading>
          <p class="text-xs text-muted-foreground">{pm.site_source_help()}</p>
        </div>
        <ul class="divide-y divide-border rounded-xl border border-border">
          {#each data.sources as s (s.engine + s.siteUrl)}
            <li class="space-y-1 px-4 py-3 text-sm">
              <p class="font-medium [overflow-wrap:anywhere]">{s.siteUrl} <span class="text-xs font-normal text-muted-foreground">({s.engine})</span></p>
              {#if s.error}
                <ErrorNotice class="text-xs" error={s.error.error} agent={s.error.agent} attempted={pm.site_source_attempted()} />
              {:else if s.value?.app}
                <p class="text-xs text-muted-foreground">{pm.site_source_app({ app: s.value.app.name, repo: s.value.app.repo, branch: s.value.app.branch })}</p>
                {#if s.value.write?.canWrite}
                  <p class="text-xs text-muted-foreground">{pm.site_source_can_write()}</p>
                {:else if s.value.write}
                  <p class="text-xs text-destructive">
                    {pm.site_source_cannot_write({ reason: s.value.write.reason ?? '' })}
                    {#if s.value.write.fixUrl}
                      <a class="underline underline-offset-2" href={s.value.write.fixUrl} target="_blank" rel="noreferrer">{pm.site_source_fix()}</a>
                    {/if}
                  </p>
                {/if}
              {:else if s.value?.gap}
                <p class="text-xs text-muted-foreground">{s.value.gap.text[uiLocale()]}</p>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>
</PageFrame>
