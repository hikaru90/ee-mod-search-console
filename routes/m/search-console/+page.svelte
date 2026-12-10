<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- switching the property is this page + a query string */
  import type { load, actions } from './+page.server'
  import { enhance } from '$app/forms'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { PageProps } from '$lib/module-kit/types'
  import { m } from '$lib/paraglide/messages.js'
  import { docTitle } from '$lib/shell/title'

  /**
   * Search Console (plan/phase-seo-modules.md §2): connect Google, add the property, the last sync,
   * and the last 28 days' top queries and pages. Every button is a search_console.* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const int = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
  const pct = new Intl.NumberFormat(undefined, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const pos = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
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
    bingConnect: () => 'Connecting Bing Webmaster Tools',
    bingDisconnect: () => 'Disconnecting Bing Webmaster Tools',
  } as const
  const VIEWS = [
    { id: 'google', label: 'Google' },
    { id: 'bing', label: 'Bing' },
    { id: 'both', label: 'Both' },
  ] as const

  type Row = { clicks: number; impressions: number; position: number | null }
  type Side = Row | null
  /** One row per query/page across both engines; a missing side stays null (a dash), never summed. */
  function joined<T extends Row>(g: T[], b: T[], key: (r: T) => string): Array<{ key: string; google: Side; bing: Side }> {
    const rows = new Map<string, { key: string; google: Side; bing: Side }>()
    for (const r of g) rows.set(key(r), { key: key(r), google: r, bing: null })
    for (const r of b) {
      const have = rows.get(key(r))
      if (have) have.bing = r
      else rows.set(key(r), { key: key(r), google: null, bing: r })
    }
    return [...rows.values()]
  }
  const bothTables = $derived(
    data.both
      ? [
          { title: m.search_console_top_queries(), head: m.search_console_col_query(), id: 'queries', rows: joined(data.both.google.queries, data.both.bing.queries, (r) => r.query) },
          { title: m.search_console_top_pages(), head: m.search_console_col_page(), id: 'pages', rows: joined(data.both.google.pages, data.both.bing.pages, (r) => r.page) },
        ]
      : [],
  )
  const googleProps = $derived(data.status.properties.filter((p) => p.engine === 'google'))
  const bingProps = $derived(data.status.properties.filter((p) => p.engine === 'bing'))
  const bingToAdd = $derived(
    (data.bingSites?.sites ?? []).filter((s) => s.verified && !s.added && !bingProps.some((p) => p.siteUrl === s.siteUrl)),
  )
  const failure = $derived(form && 'error' in form ? form : null)
</script>

<svelte:head><title>{docTitle('SEO')}</title></svelte:head>

<div class="mx-auto max-w-4xl space-y-6 p-4" data-testid="search-console">
  <div>
    <h1 class="text-base font-semibold tracking-tight">SEO</h1>
    <p class="text-xs text-foreground/60">How people find the site on Google and Bing: the last 28 days' top queries and pages.</p>
  </div>

  <nav class="inline-flex rounded-md border border-border p-0.5 text-xs" aria-label="Search engine" data-testid="seo-engine-switch">
    {#each VIEWS as v (v.id)}
      <a
        href={`?engine=${v.id}`}
        aria-current={data.view === v.id ? 'page' : undefined}
        class={`rounded px-3 py-1 ${data.view === v.id ? 'bg-muted font-medium' : 'text-foreground/70 hover:text-foreground'}`}>{v.label}</a>
    {/each}
  </nav>

  {#if failure}
    <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
  {/if}

  {#if data.view === 'google'}
  <section class="space-y-2 rounded-lg border border-border p-3" data-testid="search-console-connection">
    {#if !data.status.google.configured}
      <p class="text-xs text-foreground/70">{m.search_console_google_not_set_up({ missing: data.status.google.missing.join(', ') })}</p>
    {:else if !data.admin}
      {#if data.status.properties.length === 0}<p class="text-xs text-foreground/70">{m.search_console_admin_only()}</p>{/if}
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
        <h2 class="pt-2 text-sm font-medium">{m.search_console_pick_site()}</h2>
        {#if data.sites.sites.length === 0}
          <p class="text-xs text-foreground/60">{m.search_console_no_sites()}</p>
        {/if}
        <ul class="space-y-1" data-testid="search-console-sites">
          {#each data.sites.sites.filter((s) => !s.added) as s (s.siteUrl)}
            <li class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="[overflow-wrap:anywhere]">{s.siteUrl}</span>
              <form method="post" action="?/add" use:enhance>
                <input type="hidden" name="siteUrl" value={s.siteUrl} />
                <input type="hidden" name="engine" value="google" />
                <Button type="submit" size="sm" variant="outline">{m.search_console_add()}</Button>
              </form>
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <form method="post" action="?/connect">
        <Button type="submit" size="sm" data-testid="search-console-connect">{m.search_console_connect()}</Button>
      </form>
    {/if}
  </section>

  {#if googleProps.length > 1}
    <nav class="flex flex-wrap gap-3 text-xs" data-testid="search-console-properties">
      {#each googleProps as p (p.siteUrl)}
        <a href={`?engine=google&site=${encodeURIComponent(p.siteUrl)}`} class={p.siteUrl === data.property?.siteUrl ? 'font-medium' : 'underline'}>{p.siteUrl}</a>
      {/each}
    </nav>
  {/if}

  {#if data.property}
    {@const p = data.property}
    <section class="space-y-1 rounded-lg border border-border p-3" data-testid="search-console-property">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-sm font-medium [overflow-wrap:anywhere]">{p.siteUrl}</h2>
        <form method="post" action="?/sync" use:enhance>
          <input type="hidden" name="siteUrl" value={p.siteUrl} />
          <input type="hidden" name="engine" value="google" />
          <Button type="submit" size="sm" variant="outline" data-testid="search-console-sync">{m.search_console_sync_now()}</Button>
        </form>
      </div>
      {#if p.account}<p class="text-xs text-foreground/60">{m.search_console_reads_through({ account: p.account })}</p>{/if}
      {#if !p.connected}<p class="text-xs text-destructive">{m.search_console_not_connected_property()}</p>{/if}
      <p class="text-xs text-foreground/70">
        {p.syncedFrom && p.syncedThrough ? m.search_console_stored({ from: p.syncedFrom, through: p.syncedThrough }) : m.search_console_nothing_stored()}
      </p>
      <p class="text-xs text-foreground/70" data-testid="search-console-last-sync">
        {#if p.lastSync}
          {m.search_console_last_sync({ when: when(p.lastSync.startedAt) })} · {SYNC_WORDS[p.lastSync.status]()}
          {#if p.lastSync.error}<span class="block text-destructive [overflow-wrap:anywhere]">{p.lastSync.error}</span>{/if}
        {:else}
          {m.search_console_never_synced()}
        {/if}
      </p>
      {#if p.syncRequested || (form && 'ok' in form && form.action === 'sync')}
        <p class="text-xs text-foreground/70" role="status">{m.search_console_sync_requested()}</p>
      {/if}
    </section>

    {#if data.report}
      {@const r = data.report}
      <p class="text-xs text-foreground/60">{m.search_console_last_28_days({ from: r.range.from, to: r.range.to })}</p>
      {#each [{ title: m.search_console_top_queries(), head: m.search_console_col_query(), rows: r.queries.map((x) => ({ key: x.query, ...x })), id: 'queries' }, { title: m.search_console_top_pages(), head: m.search_console_col_page(), rows: r.pages.map((x) => ({ key: x.page, ...x })), id: 'pages' }] as t (t.id)}
        <section class="space-y-2" data-testid={`search-console-top-${t.id}`}>
          <h2 class="text-sm font-medium">{t.title}</h2>
          {#if t.rows.length === 0}
            <p class="text-xs text-foreground/60">{m.search_console_no_rows()}</p>
          {:else}
            <table class="w-full text-left text-xs">
              <thead class="text-foreground/60">
                <tr>
                  <th class="py-1">{t.head}</th>
                  <th class="text-right">{m.search_console_col_clicks()}</th>
                  <th class="text-right">{m.search_console_col_impressions()}</th>
                  <th class="text-right">{m.search_console_col_ctr()}</th>
                  <th class="text-right">{m.search_console_col_position()}</th>
                </tr>
              </thead>
              <tbody>
                {#each t.rows as row (row.key)}
                  <tr class="border-t border-border">
                    <td class="py-1 pr-2 [overflow-wrap:anywhere]">{row.key}</td>
                    <td class="text-right tabular-nums">{int.format(row.clicks)}</td>
                    <td class="text-right tabular-nums">{int.format(row.impressions)}</td>
                    <td class="text-right tabular-nums">{row.ctr === null ? '—' : pct.format(row.ctr)}</td>
                    <td class="text-right tabular-nums">{row.position === null ? '—' : pos.format(row.position)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        </section>
      {/each}
    {/if}
  {/if}
  {/if}

  {#if data.view === 'bing'}
    <section class="space-y-2 rounded-lg border border-border p-3" data-testid="seo-bing-connection">
      {#if !data.admin}
        {#if !data.status.bing.connected}<p class="text-xs text-foreground/70">An admin connects Bing Webmaster Tools here.</p>{/if}
      {:else if data.status.bing.connected}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm">
            Bing connected{data.status.bing.connectedBy ? ` by ${data.status.bing.connectedBy}` : ''}{data.status.bing.connectedAt ? ` · ${when(data.status.bing.connectedAt)}` : ''}
          </span>
          <form method="post" action="?/bingDisconnect" use:enhance>
            <Button type="submit" size="sm" variant="outline" data-testid="seo-bing-disconnect">{m.search_console_disconnect()}</Button>
          </form>
        </div>
        {#if data.bingSitesError}
          <ErrorNotice class="text-xs" error={data.bingSitesError.error} agent={data.bingSitesError.agent} attempted="Listing your Bing sites" />
        {:else if data.bingSites}
          <h2 class="pt-2 text-sm font-medium">{m.search_console_pick_site()}</h2>
          {#if bingToAdd.length === 0}
            <p class="text-xs text-foreground/60">No verified Bing site left to add.</p>
          {/if}
          <ul class="space-y-1" data-testid="seo-bing-sites">
            {#each bingToAdd as s (s.siteUrl)}
              <li class="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span class="[overflow-wrap:anywhere]">{s.siteUrl}</span>
                <form method="post" action="?/add" use:enhance>
                  <input type="hidden" name="siteUrl" value={s.siteUrl} />
                  <input type="hidden" name="engine" value="bing" />
                  <Button type="submit" size="sm" variant="outline">{m.search_console_add()}</Button>
                </form>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <p class="text-xs text-foreground/70">Create an API key in Bing Webmaster Tools → Settings → API access and paste it here.</p>
        <form method="post" action="?/bingConnect" use:enhance class="flex flex-wrap items-center gap-2">
          <input
            type="password"
            name="apiKey"
            required
            autocomplete="off"
            aria-label="Bing Webmaster Tools API key"
            placeholder="API key"
            class="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs"
            data-testid="seo-bing-key" />
          <Button type="submit" size="sm" data-testid="seo-bing-connect">Connect</Button>
        </form>
      {/if}
    </section>

    <p class="text-xs text-foreground/60">Bing reports in coarser periods than Google and keeps about 6 months of history.</p>

    {#if bingProps.length > 1}
      <nav class="flex flex-wrap gap-3 text-xs" data-testid="seo-bing-properties">
        {#each bingProps as p (p.siteUrl)}
          <a href={`?engine=bing&site=${encodeURIComponent(p.siteUrl)}`} class={p.siteUrl === data.bingProperty?.siteUrl ? 'font-medium' : 'underline'}>{p.siteUrl}</a>
        {/each}
      </nav>
    {/if}

    {#if data.bingProperty}
      {@const p = data.bingProperty}
      <section class="space-y-1 rounded-lg border border-border p-3" data-testid="seo-bing-property">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-sm font-medium [overflow-wrap:anywhere]">{p.siteUrl}</h2>
          <form method="post" action="?/sync" use:enhance>
            <input type="hidden" name="siteUrl" value={p.siteUrl} />
            <input type="hidden" name="engine" value="bing" />
            <Button type="submit" size="sm" variant="outline" data-testid="seo-bing-sync">{m.search_console_sync_now()}</Button>
          </form>
        </div>
        <p class="text-xs text-foreground/70">
          {p.syncedFrom && p.syncedThrough ? m.search_console_stored({ from: p.syncedFrom, through: p.syncedThrough }) : m.search_console_nothing_stored()}
        </p>
        <p class="text-xs text-foreground/70">
          {#if p.lastSync}
            {m.search_console_last_sync({ when: when(p.lastSync.startedAt) })} · {SYNC_WORDS[p.lastSync.status]()}
            {#if p.lastSync.error}<span class="block text-destructive [overflow-wrap:anywhere]">{p.lastSync.error}</span>{/if}
          {:else}
            {m.search_console_never_synced()}
          {/if}
        </p>
        {#if p.syncRequested || (form && 'ok' in form && form.action === 'sync')}
          <p class="text-xs text-foreground/70" role="status">{m.search_console_sync_requested()}</p>
        {/if}
      </section>

      {#if data.bingReport}
        {@const r = data.bingReport}
        <p class="text-xs text-foreground/60">{m.search_console_last_28_days({ from: r.range.from, to: r.range.to })}</p>
        {#each [{ title: m.search_console_top_queries(), head: m.search_console_col_query(), rows: r.queries.map((x) => ({ key: x.query, ...x })), id: 'queries' }, { title: m.search_console_top_pages(), head: m.search_console_col_page(), rows: r.pages.map((x) => ({ key: x.page, ...x })), id: 'pages' }] as t (t.id)}
          <section class="space-y-2" data-testid={`seo-bing-top-${t.id}`}>
            <h2 class="text-sm font-medium">{t.title}</h2>
            {#if t.rows.length === 0}
              <p class="text-xs text-foreground/60">{m.search_console_no_rows()}</p>
            {:else}
              <table class="w-full text-left text-xs">
                <thead class="text-foreground/60">
                  <tr>
                    <th class="py-1">{t.head}</th>
                    <th class="text-right">{m.search_console_col_clicks()}</th>
                    <th class="text-right">{m.search_console_col_impressions()}</th>
                    <th class="text-right">{m.search_console_col_ctr()}</th>
                    <th class="text-right">{m.search_console_col_position()}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each t.rows as row (row.key)}
                    <tr class="border-t border-border">
                      <td class="py-1 pr-2 [overflow-wrap:anywhere]">{row.key}</td>
                      <td class="text-right tabular-nums">{int.format(row.clicks)}</td>
                      <td class="text-right tabular-nums">{int.format(row.impressions)}</td>
                      <td class="text-right tabular-nums">{row.ctr === null ? '—' : pct.format(row.ctr)}</td>
                      <td class="text-right tabular-nums">{row.position === null ? '—' : pos.format(row.position)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </section>
        {/each}
      {/if}
    {/if}
  {/if}

  {#if data.view === 'both'}
    {#if data.pairs.length === 0}
      <p class="text-xs text-foreground/70" data-testid="seo-both-empty">
        Both shows a site that has a Google and a Bing property. Add the same site on each engine first.
      </p>
    {:else}
      {#if data.pairs.length > 1}
        <nav class="flex flex-wrap gap-3 text-xs" data-testid="seo-both-sites">
          {#each data.pairs as x (x.host)}
            <a href={`?engine=both&site=${encodeURIComponent(x.host)}`} class={x.host === data.pair?.host ? 'font-medium' : 'underline'}>{x.host}</a>
          {/each}
        </nav>
      {/if}
      {#if data.pair && data.both}
        <div class="space-y-1">
          <h2 class="text-sm font-medium [overflow-wrap:anywhere]">{data.pair.host}</h2>
          <p class="text-xs text-foreground/60">
            Google {data.both.google.range.from} – {data.both.google.range.to} · Bing {data.both.bing.range.from} – {data.both.bing.range.to}.
            Each engine's numbers stand on their own and are never added up. Bing reports in coarser periods and keeps about 6 months.
          </p>
        </div>
        {#each bothTables as t (t.id)}
          <section class="space-y-2" data-testid={`seo-both-top-${t.id}`}>
            <h2 class="text-sm font-medium">{t.title}</h2>
            {#if t.rows.length === 0}
              <p class="text-xs text-foreground/60">{m.search_console_no_rows()}</p>
            {:else}
              <div class="overflow-x-auto">
                <table class="w-full min-w-[32rem] text-left text-xs">
                  <thead class="text-foreground/60">
                    <tr>
                      <th class="py-1" rowspan="2">{t.head}</th>
                      <th class="border-l border-border pl-2 text-right font-medium" colspan="3">Google</th>
                      <th class="border-l border-border pl-2 text-right font-medium" colspan="3">Bing</th>
                    </tr>
                    <tr>
                      {#each ['google', 'bing'] as e (e)}
                        <th class="border-l border-border pl-2 text-right">{m.search_console_col_clicks()}</th>
                        <th class="text-right">{m.search_console_col_impressions()}</th>
                        <th class="text-right">{m.search_console_col_position()}</th>
                      {/each}
                    </tr>
                  </thead>
                  <tbody>
                    {#each t.rows as row (row.key)}
                      <tr class="border-t border-border">
                        <td class="py-1 pr-2 [overflow-wrap:anywhere]">{row.key}</td>
                        {#each [row.google, row.bing] as side, i (i)}
                          <td class="border-l border-border pl-2 text-right tabular-nums">{side ? int.format(side.clicks) : '—'}</td>
                          <td class="text-right tabular-nums">{side ? int.format(side.impressions) : '—'}</td>
                          <td class="text-right tabular-nums">{side && side.position !== null ? pos.format(side.position) : '—'}</td>
                        {/each}
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </section>
        {/each}
      {/if}
    {/if}
  {/if}
</div>
