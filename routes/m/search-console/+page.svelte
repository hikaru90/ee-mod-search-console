<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- switching engine, site and range is this page + a query string */
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import Settings from '@lucide/svelte/icons/settings'
  import { messageFns } from 'eigen-sdk/official'
  import { onMount } from 'svelte'
  import { Button, docTitle, enhance, ErrorNotice, Input, oneOf, PageFrame, PageHeader, Popover, rememberedValue, resolve, uiLocale, type PageProps } from 'eigen-sdk/official/ui'
  import MetricsTable from '../../../components/metrics-table.svelte'
  import RangePicker from '../../../components/range-picker.svelte'
  import SeoTabs from '../../../components/seo-tabs.svelte'
  import { joinEngines } from '../../../joined'
  import { searchConsoleMessages } from '../../../messages'
  import { siteMessages } from '../../../site/messages'
  import { planMessages } from '../../../plans/messages'
  import PlanStatus from '../../../components/plan-status.svelte'
  import { rangeParams, type RangeChoice } from '../../../range'
  import type { actions, load } from './+page.server'

  /**
   * SEO (plan/phase-seo-modules.md §2), shaped like Search Console's Performance report: the date range
   * top right, the top queries and pages as the page. Connecting Google / Bing and adding sites live in
   * the settings (the gear). Every number comes from a search_console.* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(searchConsoleMessages, uiLocale)
  const pm = messageFns(planMessages, uiLocale)
  const planFailure = $derived(form && 'error' in form ? form : null)
  let planning = $state(false)
  const site = messageFns(siteMessages, uiLocale)

  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  const int = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0 })
  const pos = new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const SYNC_WORDS = {
    running: () => m.search_console_sync_running(),
    ok: () => m.search_console_sync_ok(),
    failed: () => m.search_console_sync_failed(),
  } as const
  const VIEWS = [
    { id: 'google', label: () => 'Google' },
    { id: 'bing', label: () => 'Bing' },
    { id: 'both', label: () => m.search_console_view_both() },
  ] as const
  const TABS = [
    { id: 'queries', label: () => m.search_console_tab_queries() },
    { id: 'pages', label: () => m.search_console_tab_pages() },
  ] as const

  const settingsHref = resolve('/m/search-console/settings')
  const siteHref = resolve('/m/search-console/site')

  /** This page with engine, site and range; what is not given stays as it is. */
  function href(next: { engine?: string; site?: string | null; range?: RangeChoice }): string {
    const site = next.site === undefined ? currentSite : next.site
    const params: Record<string, string> = {
      engine: next.engine ?? data.view,
      ...(site ? { site } : {}),
      ...rangeParams(next.range ?? data.choice),
    }
    return `?${new URLSearchParams(params).toString()}`
  }

  const currentSite = $derived(data.view === 'both' ? (data.pair?.host ?? null) : (data.property?.siteUrl ?? null))
  const sites = $derived(data.view === 'both' ? data.pairs.map((x) => x.host) : data.properties.map((p) => p.siteUrl))
  /** What the range's custom form carries along. */
  const keep = $derived<Record<string, string>>(currentSite ? { engine: data.view, site: currentSite } : { engine: data.view })

  let tab = $state<'queries' | 'pages'>('queries')
  /** Queries · pages comes back when I return (owner 2026-12-21). */
  const rememberedTab = rememberedValue('search-console-tab', oneOf(['queries', 'pages'] as const))
  onMount(() => {
    tab = rememberedTab.load() ?? tab
  })
  let siteOpen = $state(false)

  const single = $derived(
    data.report
      ? {
          queries: data.report.queries.map((x) => ({ key: x.query, ...x })),
          pages: data.report.pages.map((x) => ({ key: x.page, ...x })),
        }
      : null,
  )
  const joined = $derived(
    data.both
      ? {
          queries: joinEngines(data.both.google.queries, data.both.bing.queries, (r) => r.query),
          pages: joinEngines(data.both.google.pages, data.both.bing.pages, (r) => r.page),
        }
      : null,
  )
</script>

<svelte:head><title>{docTitle(m.search_console_title())}</title></svelte:head>

<PageFrame testid="search-console">
  <PageHeader title={m.search_console_title()} part="search-console" infoLabel={m.search_console_title()}>
    {#snippet info()}<p class="text-sm">{m.search_console_intro()}</p>{/snippet}
    {#snippet actions()}
      <RangePicker choice={data.choice} days={data.days} bounds={data.bounds} hrefFor={(range) => href({ range })} {keep} />
      <Button href={siteHref} variant="outline" class="h-10" data-testid="seo-site-link">{site.seo_site_open()}</Button>
      <Button
        href={settingsHref}
        variant="outline"
        size="icon"
        class="size-10"
        aria-label={m.search_console_settings()}
        title={m.search_console_settings()}
        data-testid="seo-settings-link">
        <Settings class="size-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    {/snippet}
  </PageHeader>

  <SeoTabs current="performance" />

  <div class="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3">
    <nav class="flex w-fit gap-0.5 rounded-full bg-muted p-1" aria-label={m.search_console_engine_switch()} data-testid="seo-engine-switch">
      {#each VIEWS as v (v.id)}
        <a
          href={href({ engine: v.id, site: null })}
          aria-current={data.view === v.id ? 'page' : undefined}
          class="rounded-full px-3.5 py-1.5 text-sm whitespace-nowrap transition-colors {data.view === v.id
            ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.08)]'
            : 'text-muted-foreground hover:text-foreground'}">{v.label()}</a>
      {/each}
    </nav>

    {#if currentSite}
      {#if sites.length > 1}
        <Popover.Root bind:open={siteOpen}>
          <Popover.Trigger
            class="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`${m.search_console_property_label()}: ${currentSite}`}
            data-testid="search-console-properties">
            <span class="truncate">{currentSite}</span>
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Content align="start" side="bottom" sideOffset={6} class="w-[min(24rem,calc(100vw-1.5rem))] p-2">
            <nav class="flex flex-col" aria-label={m.search_console_property_label()}>
              {#each sites as s (s)}
                <a
                  href={href({ site: s })}
                  onclick={() => (siteOpen = false)}
                  aria-current={s === currentSite ? 'true' : undefined}
                  class="rounded-md px-2.5 py-1.5 text-sm [overflow-wrap:anywhere] hover:bg-muted {s === currentSite ? 'font-medium' : ''}">{s}</a>
              {/each}
            </nav>
          </Popover.Content>
        </Popover.Root>
      {:else}
        <span class="min-w-0 truncate text-sm font-medium" data-testid="search-console-property">{currentSite}</span>
      {/if}
    {/if}

    {#if data.property}
      {@const p = data.property}
      <span class="text-xs text-muted-foreground" data-testid="search-console-last-sync">
        {#if p.lastSync}
          {m.search_console_last_sync({ when: when(p.lastSync.startedAt) })} · {SYNC_WORDS[p.lastSync.status]()}
        {:else}
          {m.search_console_never_synced()}
        {/if}
      </span>
      {#if p.lastSync?.status === 'failed' || !p.connected}
        <a href={settingsHref} class="text-xs text-destructive underline-offset-2 hover:underline">
          {p.connected ? m.search_console_sync_failed_note() : m.search_console_not_connected_property()}
        </a>
      {/if}
    {/if}
  </div>

  {#if data.admin && data.property}
    {@const p = data.property}
    <section class="mt-6 space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-plan-box">
      <div class="space-y-1">
        <h2 class="text-base font-medium">{pm.plan_box_title()}</h2>
        <p class="text-sm text-muted-foreground">{pm.plan_box_help()}</p>
      </div>
      {#if planFailure}
        <ErrorNotice class="text-xs" error={planFailure.error} agent={planFailure.agent ?? null} attempted={pm.plan_attempted_start()} />
      {/if}
      <form
        method="post"
        action="?/plan"
        class="flex flex-wrap items-center gap-2"
        use:enhance={() => {
          planning = true
          return async ({ update }) => {
            await update()
            planning = false
          }
        }}>
        <input type="hidden" name="siteUrl" value={p.siteUrl} />
        <input type="hidden" name="engine" value={p.engine} />
        <Input
          name="keyword"
          required
          maxlength={200}
          autocomplete="off"
          aria-label={pm.plan_box_label()}
          placeholder={pm.plan_box_placeholder()}
          class="h-10 min-w-0 flex-1"
          data-testid="seo-plan-keyword" />
        <Button type="submit" class="h-10" disabled={planning} data-testid="seo-plan-start">{pm.plan_box_start()}</Button>
      </form>
      <div class="space-y-2">
        <h3 class="text-sm font-medium">{pm.plan_box_recent()}</h3>
        {#if data.recentPlans.length === 0}
          <p class="text-xs text-muted-foreground">{pm.plan_box_none()}</p>
        {:else}
          <ul class="divide-y divide-border rounded-xl border border-border" data-testid="seo-plan-recent">
            {#each data.recentPlans as plan (plan.id)}
              <li>
                <a href={resolve('/m/search-console/plans/[id]', { id: plan.id })} class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm hover:bg-muted/40">
                  <span class="min-w-0 font-medium [overflow-wrap:anywhere]">{plan.keyword}</span>
                  <span class="flex items-center gap-3 text-xs text-muted-foreground">
                    <PlanStatus status={plan.status} deploy={plan.undo?.deploy.state ?? plan.applied?.deploy.state ?? null} />
                    <span>{when(plan.createdAt)}</span>
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </section>
  {/if}

  {#if !data.anyProperty}
    <section class="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-16 text-center" data-testid="seo-empty">
      <h2 class="text-base font-medium">{m.search_console_empty_title()}</h2>
      <p class="max-w-md text-sm text-muted-foreground">{data.admin ? m.search_console_empty_admin() : m.search_console_empty_member()}</p>
      <Button href={settingsHref}>{m.search_console_open_settings()}</Button>
    </section>
  {:else if data.view === 'both' && data.pairs.length === 0}
    <section class="mt-6 rounded-2xl border border-dashed border-border px-6 py-12 text-center" data-testid="seo-both-empty">
      <p class="mx-auto max-w-md text-sm text-muted-foreground">{m.search_console_both_empty()}</p>
    </section>
  {:else if data.view !== 'both' && !data.property}
    <section class="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-12 text-center" data-testid="seo-engine-empty">
      <p class="max-w-md text-sm text-muted-foreground">{m.search_console_empty_engine()}</p>
      {#if data.admin}<Button href={settingsHref} variant="outline">{m.search_console_open_settings()}</Button>{/if}
    </section>
  {:else}
    <section class="mt-6 overflow-hidden rounded-2xl border border-border bg-card" aria-label={m.search_console_tables()}>
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-2 pt-2">
        <div class="flex" role="tablist" aria-label={m.search_console_tables()}>
          {#each TABS as t (t.id)}
            <button
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onclick={() => {
                tab = t.id
                rememberedTab.save(t.id)
              }}
              data-testid={`seo-tab-${t.id}`}
              class="-mb-px border-b-2 px-4 py-2.5 text-sm transition-colors {tab === t.id
                ? 'border-foreground font-medium text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'}">{t.label()}</button>
          {/each}
        </div>
        {#if data.view === 'bing'}
          <p class="px-2 pb-2 text-xs text-muted-foreground">{m.search_console_bing_periods_note()}</p>
        {:else if data.both}
          <p class="px-2 pb-2 text-xs text-muted-foreground">
            {m.search_console_both_ranges({ googleFrom: data.both.google.range.from, googleTo: data.both.google.range.to, bingFrom: data.both.bing.range.from, bingTo: data.both.bing.range.to })}
          </p>
        {/if}
      </div>

      {#if single}
        {#key tab}
          <MetricsTable
            head={tab === 'queries' ? m.search_console_col_query() : m.search_console_col_page()}
            rows={single[tab]}
            links={tab === 'pages'}
            testid={`search-console-top-${tab}`} />
        {/key}
      {:else if joined}
        {@const rows = joined[tab]}
        {#if rows.length === 0}
          <p class="px-4 py-10 text-center text-sm text-muted-foreground">{m.search_console_no_rows()}</p>
        {:else}
          <div class="overflow-x-auto">
            <table class="w-full min-w-[40rem] text-left text-sm" data-testid={`seo-both-top-${tab}`}>
              <thead class="text-xs text-muted-foreground">
                <tr>
                  <th class="py-2 pr-3 pl-4 font-medium" rowspan="2">{tab === 'queries' ? m.search_console_col_query() : m.search_console_col_page()}</th>
                  <th class="border-l border-border px-3 pt-2 text-right font-medium text-foreground" colspan="3">Google</th>
                  <th class="border-l border-border px-3 pt-2 pr-4 text-right font-medium text-foreground" colspan="3">Bing</th>
                </tr>
                <tr class="border-b border-border">
                  {#each ['google', 'bing'] as e (e)}
                    <th class="border-l border-border px-3 py-1.5 text-right font-medium">{m.search_console_col_clicks()}</th>
                    <th class="px-3 text-right font-medium">{m.search_console_col_impressions()}</th>
                    <th class="px-3 text-right font-medium {e === 'bing' ? 'pr-4' : ''}">{m.search_console_col_position()}</th>
                  {/each}
                </tr>
              </thead>
              <tbody>
                {#each rows as row (row.key)}
                  <tr class="border-b border-border/60 last:border-0 hover:bg-muted/40">
                    <td class="py-2 pr-3 pl-4 [overflow-wrap:anywhere]">{row.key}</td>
                    {#each [row.google, row.bing] as side, i (i)}
                      <td class="border-l border-border px-3 text-right tabular-nums">{side ? int.format(side.clicks) : '—'}</td>
                      <td class="px-3 text-right tabular-nums">{side ? int.format(side.impressions) : '—'}</td>
                      <td class="px-3 text-right tabular-nums {i === 1 ? 'pr-4' : ''}">{side && side.position !== null ? pos.format(side.position) : '—'}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <p class="border-t border-border px-4 py-2 text-xs text-muted-foreground">{m.search_console_both_note()}</p>
        {/if}
      {/if}
    </section>
  {/if}
</PageFrame>
