<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- a followed site links to the SEO page + its query string */
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, page, PageFrame, PageHeader, resolve, uiLocale, type PageProps } from 'eigen-sdk/official/ui'
  import { searchConsoleMessages } from '../../../../messages'
  import { planMessages } from '../../../../plans/messages'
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
  } as const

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
      <h3 class="text-sm font-medium">{m.search_console_added_properties()}</h3>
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
              <Button type="submit" size="sm" variant="outline" data-testid={`seo-sync-${p.engine}`}>{m.search_console_sync_now()}</Button>
            </form>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
{/snippet}

{#snippet addable(rows: Array<{ siteUrl: string }>, engine: 'google' | 'bing', empty: string, testid: string)}
  <div class="space-y-2">
    <h3 class="text-sm font-medium">{m.search_console_pick_site()}</h3>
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
              <Button type="submit" size="sm" variant="outline">{m.search_console_add()}</Button>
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
    {#if failure}
      <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
    {/if}

    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="search-console-connection">
      <h2 class="text-base font-medium">{m.search_console_google()}</h2>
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
            <Button type="submit" size="sm" variant="outline" data-testid="search-console-disconnect">{m.search_console_disconnect()}</Button>
          </form>
        </div>
        {#if data.sitesError}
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
        <h2 class="text-base font-medium">{m.search_console_bing()}</h2>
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
            <Button type="submit" size="sm" variant="outline" data-testid="seo-bing-disconnect">{m.search_console_disconnect()}</Button>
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
          <input
            type="password"
            name="apiKey"
            required
            autocomplete="off"
            aria-label={m.search_console_bing_key_label()}
            placeholder={m.search_console_bing_key_placeholder()}
            class="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm"
            data-testid="seo-bing-key" />
          <Button type="submit" data-testid="seo-bing-connect">{m.search_console_bing_connect()}</Button>
        </form>
      {/if}
      {@render followed(bingProps, 'seo-bing-properties')}
    </section>

    {#if data.admin && data.sources.length > 0}
      <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-site-source">
        <div class="space-y-1">
          <h2 class="text-base font-medium">{pm.site_source_title()}</h2>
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
