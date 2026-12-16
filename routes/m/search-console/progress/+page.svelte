<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- the property switch is this page + a query string */
  import Settings from '@lucide/svelte/icons/settings'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, nextSort, PageFrame, PageHeader, resolve, SortableHead, sortRows, uiLocale, type PageProps, type SortState } from 'eigen-sdk/official/ui'
  import SeoTabs from '../../../../components/seo-tabs.svelte'
  import { dfsMessages } from '../../../../dataforseo/messages'
  import type { ProgressItem } from '../../../../dataforseo/tools'
  import { searchConsoleMessages } from '../../../../messages'
  import type { load } from './+page.server'

  /**
   * SEO → Progress: every target keyword since the company decided to rank for it. Per keyword: Google's
   * position, clicks and impressions for exactly that search in the 28 days before against the latest 28
   * settled days, its position week by week (a line marks the week it became a target, dots the weeks a
   * keyword plan went live), the rank DataForSEO checked first, latest and best, and its plans. Numbers
   * only; all of it is search_console.keyword_progress.
   */
  let { data }: PageProps<typeof load> = $props()

  const m = messageFns(dfsMessages, uiLocale)
  const sc = messageFns(searchConsoleMessages, uiLocale)
  const settingsHref = resolve('/m/search-console/settings')
  const keywordsHref = resolve('/m/search-console/keywords')
  const int = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0 })
  const signed = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0, signDisplay: 'exceptZero' })
  const pos = new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  /** A day (YYYY-MM-DD) as a date, never shifted by the viewer's time zone. */
  const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(uiLocale(), { dateStyle: 'medium', timeZone: 'UTC' })

  const PLAN_STATUS: Record<string, () => string> = {
    applied: () => m.prog_plan_status_applied(),
    undone: () => m.prog_plan_status_undone(),
    ready: () => m.prog_plan_status_ready(),
    failed: () => m.prog_plan_status_failed(),
  }

  const COUNTS = ['clicks', 'impressions'] as const
  type Col = 'keyword' | 'since' | 'position' | 'clicks' | 'impressions' | 'rank'
  let sort = $state<SortState<Col>>(null)
  const sorted = $derived(
    sortRows(data.keywords, sort, {
      keyword: (r) => r.keyword,
      since: (r) => r.targetedAt,
      position: (r) => r.google?.change?.position ?? null,
      clicks: (r) => r.google?.change?.clicks ?? null,
      impressions: (r) => r.google?.change?.impressions ?? null,
      rank: (r) => r.rank.latest?.position ?? null,
    }),
  )
  const onsort = (key: Col) => (sort = nextSort(sort, key))
  const showGoogle = $derived(data.searchConsole !== null)
  const showRank = $derived(data.keywords.some((k) => k.rank.latest !== null))

  /** Position per week as a line (1 = top, so lower numbers sit higher); breaks where a week has none. */
  const W = 132
  const H = 30
  function weekLine(k: ProgressItem): { segments: string[]; targeted: number | null; live: number[] } {
    const n = k.weeks.length
    const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W)
    const values = k.weeks.map((w) => w.google?.position ?? null)
    const known = values.filter((v): v is number => v !== null)
    const lo = Math.min(...known, Infinity)
    const hi = Math.max(...known, -Infinity)
    const y = (v: number) => (hi === lo ? H / 2 : 2 + ((v - lo) / (hi - lo)) * (H - 4))
    const segments: string[] = []
    let run: string[] = []
    values.forEach((v, i) => {
      if (v === null) {
        if (run.length) segments.push(run.join(' '))
        run = []
      } else run.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    })
    if (run.length) segments.push(run.join(' '))
    const weekOf = (day: string) => k.weeks.findIndex((w) => w.from <= day && day <= w.to)
    const t = weekOf(k.targetedDay)
    const live = k.plans.flatMap((p) => (p.liveAt ? [weekOf(p.liveAt.slice(0, 10))] : [])).filter((i) => i >= 0)
    return { segments, targeted: t >= 0 ? x(t) : null, live: live.map(x) }
  }
  const moved = (change: number) => (change < 0 ? m.prog_moved_up({ n: pos.format(-change) }) : m.prog_moved_down({ n: pos.format(change) }))
  const rankText = (p: { position: number | null; depth: number }) => (p.position === null ? m.dfs_rank_not_found({ depth: p.depth }) : String(p.position))
</script>

<svelte:head><title>{docTitle(m.prog_title())}</title></svelte:head>

<PageFrame testid="seo-progress">
  <PageHeader title={sc.search_console_title()} part="search-console" infoLabel={m.prog_title()}>
    {#snippet info()}<p class="text-sm">{m.prog_intro()}</p>{/snippet}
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

  <SeoTabs current="progress" />

  {#if data.keywords.length === 0}
    <section class="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-6 py-14 text-center" data-testid="prog-empty">
      <h2 class="text-base font-medium">{m.prog_title()}</h2>
      <p class="max-w-lg text-sm text-muted-foreground">{m.prog_empty()}</p>
      <Button href={keywordsHref} size="lg">{m.prog_open_keywords()}</Button>
    </section>
  {:else}
    <section class="mt-6 overflow-hidden rounded-2xl border border-border bg-card" aria-label={m.prog_title()}>
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <p class="text-xs text-muted-foreground">
          {#if data.searchConsole && data.searchConsole.settledThrough}
            {m.prog_google_help({ site: data.searchConsole.siteUrl, day: dayText(data.searchConsole.settledThrough) })}
          {:else if data.searchConsole}
            {m.prog_google_waiting({ site: data.searchConsole.siteUrl })}
          {:else}
            {m.prog_google_no_property()}
          {/if}
        </p>
        {#if data.googleSites.length > 1}
          <nav class="flex flex-wrap gap-1.5" aria-label={sc.search_console_title()}>
            {#each data.googleSites as site (site)}
              <a
                href={`?${new URLSearchParams({ site }).toString()}`}
                aria-current={data.site === site ? 'true' : undefined}
                class="rounded-full border border-border px-2.5 py-0.5 text-xs hover:bg-muted {data.site === site ? 'bg-muted font-medium' : 'text-muted-foreground'}">{site}</a>
            {/each}
          </nav>
        {/if}
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[56rem] text-left text-sm" data-testid="prog-table">
          <thead class="text-xs text-muted-foreground">
            <tr class="border-b border-border">
              <SortableHead class="py-2.5 pr-3 pl-4 font-medium" label={m.prog_col_keyword()} sortKey="keyword" {sort} {onsort} />
              <SortableHead class="px-3" label={m.prog_col_since()} sortKey="since" {sort} {onsort} />
              {#if showGoogle}
                <SortableHead class="px-3 text-right" label={m.prog_col_position()} sortKey="position" {sort} {onsort} />
                <SortableHead class="px-3 text-right" label={m.prog_col_clicks()} sortKey="clicks" {sort} {onsort} />
                <SortableHead class="px-3 text-right" label={m.prog_col_impressions()} sortKey="impressions" {sort} {onsort} />
                <th class="px-3 font-medium">{m.prog_col_weeks()}</th>
              {/if}
              {#if showRank}<SortableHead class="px-3 text-right" label={m.prog_col_rank()} sortKey="rank" {sort} {onsort} />{/if}
              <th class="pr-4 pl-3 font-medium">{m.prog_col_plans()}</th>
            </tr>
            {#if showGoogle}
              <tr class="border-b border-border">
                <th colspan="2"></th>
                <th colspan="3" class="px-3 pb-2 text-right font-normal">{m.prog_cols_help()}</th>
                <th colspan={showRank ? 3 : 2}></th>
              </tr>
            {/if}
          </thead>
          <tbody>
            {#each sorted as k (k.id)}
              {@const g = k.google}
              {@const line = weekLine(k)}
              <tr class="border-b border-border/60 align-top last:border-0 hover:bg-muted/40" data-testid="prog-row">
                <td class="py-2.5 pr-3 pl-4">
                  <span class="[overflow-wrap:anywhere]">{k.keyword}</span>
                  {#if k.searchVolume !== null}<span class="block text-xs text-muted-foreground tabular-nums">{m.prog_volume({ n: int.format(k.searchVolume) })}</span>{/if}
                </td>
                <td class="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground">{dayText(k.targetedDay)}</td>
                {#if showGoogle}
                  <td class="px-3 py-2.5 text-right text-xs whitespace-nowrap tabular-nums">
                    {#if g === null || g.before === null}
                      <span class="text-muted-foreground">{m.prog_no_before()}</span>
                    {:else}
                      {g.before.metrics.position === null ? m.prog_not_shown() : pos.format(g.before.metrics.position)}
                      {#if g.now}
                        → <span class="font-medium">{g.now.metrics.position === null ? m.prog_not_shown() : pos.format(g.now.metrics.position)}</span>
                        {#if g.change && g.change.position !== null && g.change.position !== 0}
                          <span class="block text-muted-foreground">{moved(g.change.position)}</span>
                        {/if}
                      {:else}
                        <span class="block text-muted-foreground">{m.prog_comparable_from({ day: dayText(g.comparableFrom) })}</span>
                      {/if}
                    {/if}
                  </td>
                  {#each COUNTS as field (field)}
                    <td class="px-3 py-2.5 text-right text-xs whitespace-nowrap tabular-nums">
                      {#if g === null || g.before === null}
                        <span class="text-muted-foreground">—</span>
                      {:else}
                        {int.format(g.before.metrics[field])}
                        {#if g.now}
                          → <span class="font-medium">{int.format(g.now.metrics[field])}</span>
                          {#if g.change && g.change[field] !== 0}<span class="block text-muted-foreground">{signed.format(g.change[field])}</span>{/if}
                        {/if}
                      {/if}
                    </td>
                  {/each}
                  <td class="px-3 py-2.5 text-muted-foreground">
                    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} class="overflow-visible" role="img" aria-label={m.prog_weeks_label({ keyword: k.keyword })}>
                      {#if line.targeted !== null}
                        <line x1={line.targeted} x2={line.targeted} y1="0" y2={H} stroke="currentColor" stroke-width="1" stroke-dasharray="2 2" opacity="0.6" />
                      {/if}
                      {#each line.segments as points, i (i)}
                        <polyline {points} fill="none" class="text-foreground" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round" />
                      {/each}
                      {#each line.live as cx, i (i)}
                        <circle {cx} cy={H + 3} r="2" fill="currentColor" />
                      {/each}
                    </svg>
                  </td>
                {/if}
                {#if showRank}
                  <td class="px-3 py-2.5 text-right text-xs whitespace-nowrap tabular-nums">
                    {#if k.rank.latest}
                      {#if k.rank.first && k.rank.first.day !== k.rank.latest.day}{rankText(k.rank.first)} → {/if}<span class="font-medium">{rankText(k.rank.latest)}</span>
                      {#if k.rank.best && k.rank.best.day !== k.rank.latest.day}<span class="block text-muted-foreground">{m.prog_rank_best({ position: String(k.rank.best.position) })}</span>{/if}
                    {:else}
                      <span class="text-muted-foreground">{m.prog_rank_none()}</span>
                    {/if}
                  </td>
                {/if}
                <td class="py-2.5 pr-4 pl-3 text-xs">
                  {#each k.plans as p (p.id)}
                    <a href={resolve('/m/search-console/plans/[id]', { id: p.id })} class="block whitespace-nowrap underline-offset-2 hover:underline">
                      {#if p.liveAt && p.status === 'applied'}{m.prog_plan_live({ day: dayText(p.liveAt.slice(0, 10)) })}{:else}{PLAN_STATUS[p.status]?.() ?? m.prog_plan_status_working()}{/if}
                    </a>
                  {:else}
                    <span class="text-muted-foreground">—</span>
                  {/each}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</PageFrame>
