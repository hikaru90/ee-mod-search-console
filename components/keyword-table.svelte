<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { Button, enhance, nextSort, SortableHead, sortRows, uiLocale, type SortState } from 'eigen-sdk/official/ui'
  import { dfsMessages } from '../dataforseo/messages'
  import { searchConsoleMessages } from '../messages'
  import type { KeywordItem } from '../dataforseo/tools'

  /**
   * The keywords of one status (targets, ideas or dismissed), the biggest monthly search volume first; a
   * column header sorts by it. Each row: monthly searches with its last 12 months as a line, difficulty,
   * cost per click, ads competition, search intent, what Search Console already reports for exactly that
   * query, and (targets) the rank DataForSEO checked. Admins select rows and decide (keywords_decide),
   * and plan a site change for a target (plan_start). The first rows show; the rest on ask. With rank
   * tracking on, Target shows what the picked keywords' daily ranks cost a month (`rankEstimate`) before
   * the click.
   */
  type Status = KeywordItem['status']
  type Col = 'keyword' | 'volume' | 'difficulty' | 'cpc' | 'google' | 'rank'

  let {
    rows,
    status,
    admin,
    planSite,
    rankEstimate = null,
  }: { rows: KeywordItem[]; status: Status; admin: boolean; planSite: string | null; rankEstimate?: ((n: number) => string) | null } = $props()

  const m = messageFns(dfsMessages, uiLocale)
  const sc = messageFns(searchConsoleMessages, uiLocale)
  const FIRST = 50
  const int = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0 })
  const pos = new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const usd = new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const INTENT: Record<string, () => string> = {
    informational: () => m.dfs_intent_informational(),
    navigational: () => m.dfs_intent_navigational(),
    commercial: () => m.dfs_intent_commercial(),
    transactional: () => m.dfs_intent_transactional(),
  }
  const COMPETITION: Record<string, () => string> = {
    LOW: () => m.dfs_competition_low(),
    MEDIUM: () => m.dfs_competition_medium(),
    HIGH: () => m.dfs_competition_high(),
  }
  /** The decisions offered from this list (never the one it already is). */
  const DECISIONS = $derived(
    (
      [
        { status: 'target', label: () => m.dfs_action_target() },
        { status: 'dismissed', label: () => m.dfs_action_dismiss() },
        { status: 'idea', label: () => m.dfs_action_idea() },
      ] as const
    ).filter((d) => d.status !== status),
  )

  let sort = $state<SortState<Col>>(null)
  let all = $state(false)
  let picked = $state<number[]>([])
  let deciding = $state(false)

  const sorted = $derived(
    sortRows(rows, sort, {
      keyword: (r) => r.keyword,
      volume: (r) => r.searchVolume,
      difficulty: (r) => r.keywordDifficulty,
      cpc: (r) => r.cpc,
      google: (r) => r.google?.position ?? null,
      rank: (r) => r.rank?.position ?? null,
    }),
  )
  const shown = $derived(all ? sorted : sorted.slice(0, FIRST))
  const onsort = (key: Col) => (sort = nextSort(sort, key))
  const allPicked = $derived(shown.length > 0 && shown.every((r) => picked.includes(r.id)))
  const showGoogle = $derived(rows.some((r) => r.google !== null))
  const showRank = $derived(status === 'target' && rows.some((r) => r.rank !== null))

  function toggle(id: number): void {
    picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]
  }
  function toggleAll(): void {
    picked = allPicked ? [] : shown.map((r) => r.id)
  }

  /** The last 12 months as a small line (oldest left); nothing when fewer than two months are known. */
  function trend(months: KeywordItem['months']): string | null {
    const last = months.slice(-12).map((x) => x.searchVolume ?? 0)
    if (last.length < 2) return null
    const max = Math.max(...last, 1)
    const w = 56
    const h = 16
    return last.map((v, i) => `${((i / (last.length - 1)) * w).toFixed(1)},${(h - 1 - (v / max) * (h - 2)).toFixed(1)}`).join(' ')
  }
</script>

{#if admin && picked.length > 0}
  <form
    method="post"
    action="?/decide"
    class="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2"
    data-testid="dfs-decide-bar"
    use:enhance={() => {
      deciding = true
      return async ({ update }) => {
        await update()
        deciding = false
        picked = []
      }
    }}>
    {#each picked as id (id)}<input type="hidden" name="id" value={id} />{/each}
    <span class="mr-1 text-xs text-muted-foreground">{m.dfs_selected({ n: picked.length })}</span>
    {#each DECISIONS as d (d.status)}
      <Button type="submit" name="status" value={d.status} size="sm" variant={d.status === 'target' ? 'default' : 'outline'} disabled={deciding} data-testid={`dfs-decide-${d.status}`}>
        {d.label()}
      </Button>
    {/each}
    {#if rankEstimate && status !== 'target'}
      <span class="text-xs text-muted-foreground tabular-nums" data-testid="dfs-target-estimate">{m.dfs_estimate_target_ranks({ amount: rankEstimate(picked.length), n: picked.length })}</span>
    {/if}
  </form>
{/if}

<div class="overflow-x-auto">
  <table class="w-full min-w-[44rem] text-left text-sm" data-testid={`dfs-keywords-${status}`}>
    <thead class="text-xs text-muted-foreground">
      <tr class="border-b border-border">
        {#if admin}
          <th class="w-8 py-2.5 pl-4">
            <input type="checkbox" class="size-3.5 align-middle" checked={allPicked} onchange={toggleAll} aria-label={m.dfs_select_all()} data-testid="dfs-select-all" />
          </th>
        {/if}
        <SortableHead class="py-2.5 pr-3 {admin ? 'pl-2' : 'pl-4'} font-medium" label={m.dfs_col_keyword()} sortKey="keyword" {sort} {onsort} />
        <SortableHead class="px-3 text-right" label={m.dfs_col_volume()} sortKey="volume" {sort} {onsort} />
        <th class="px-3 font-medium"><span class="sr-only">{m.dfs_col_trend()}</span></th>
        <SortableHead class="px-3 text-right" label={m.dfs_col_difficulty()} sortKey="difficulty" {sort} {onsort} />
        <SortableHead class="px-3 text-right" label={m.dfs_col_cpc()} sortKey="cpc" {sort} {onsort} />
        <th class="px-3 font-medium">{m.dfs_col_competition()}</th>
        <th class="px-3 font-medium">{m.dfs_col_intent()}</th>
        {#if showGoogle}<SortableHead class="px-3 text-right" label={m.dfs_col_google()} sortKey="google" {sort} {onsort} />{/if}
        {#if showRank}<SortableHead class="px-3 text-right" label={m.dfs_col_rank()} sortKey="rank" {sort} {onsort} />{/if}
        {#if admin && status === 'target' && planSite}<th class="pr-4 pl-3"><span class="sr-only">{m.dfs_plan()}</span></th>{/if}
      </tr>
    </thead>
    <tbody>
      {#each shown as row (row.id)}
        {@const line = trend(row.months)}
        <tr class="border-b border-border/60 last:border-0 hover:bg-muted/40 {picked.includes(row.id) ? 'bg-muted/30' : ''}">
          {#if admin}
            <td class="py-2 pl-4">
              <input
                type="checkbox"
                class="size-3.5 align-middle"
                checked={picked.includes(row.id)}
                onchange={() => toggle(row.id)}
                aria-label={m.dfs_select_row({ keyword: row.keyword })} />
            </td>
          {/if}
          <td class="py-2 pr-3 {admin ? 'pl-2' : 'pl-4'} [overflow-wrap:anywhere]">{row.keyword}</td>
          <td class="px-3 text-right tabular-nums">
            {#if row.searchVolume !== null}
              {int.format(row.searchVolume)}
            {:else if row.metricsAt === null}
              <span class="text-xs text-muted-foreground">{m.dfs_numbers_pending()}</span>
            {:else}
              —
            {/if}
          </td>
          <td class="px-3 text-muted-foreground">
            {#if line}
              <svg width="56" height="16" viewBox="0 0 56 16" class="overflow-visible" aria-hidden="true">
                <polyline points={line} fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round" />
              </svg>
            {/if}
          </td>
          <td class="px-3 text-right tabular-nums" title={m.dfs_difficulty_help()}>{row.keywordDifficulty ?? '—'}</td>
          <td class="px-3 text-right tabular-nums">{row.cpc === null ? '—' : usd.format(row.cpc)}</td>
          <td class="px-3 text-xs text-muted-foreground">{row.competition ? (COMPETITION[row.competition]?.() ?? row.competition) : '—'}</td>
          <td class="px-3 text-xs text-muted-foreground">{row.mainIntent ? (INTENT[row.mainIntent]?.() ?? row.mainIntent) : '—'}</td>
          {#if showGoogle}
            <td class="px-3 text-right text-xs whitespace-nowrap tabular-nums">
              {#if row.google && row.google.position !== null}
                {m.dfs_google_value({ position: pos.format(row.google.position), clicks: int.format(row.google.clicks) })}
              {:else}
                <span class="text-muted-foreground">{m.dfs_google_none()}</span>
              {/if}
            </td>
          {/if}
          {#if showRank}
            <td class="px-3 text-right text-xs whitespace-nowrap tabular-nums">
              {#if row.rank}
                {row.rank.position ?? m.dfs_rank_not_found({ depth: row.rank.depth })}
              {:else}
                —
              {/if}
            </td>
          {/if}
          {#if admin && status === 'target' && planSite}
            <td class="pr-4 pl-3 text-right">
              <form method="post" action="?/plan">
                <input type="hidden" name="keyword" value={row.keyword} />
                <input type="hidden" name="siteUrl" value={planSite} />
                <Button type="submit" size="sm" variant="ghost" title={m.dfs_plan_title({ keyword: row.keyword })} data-testid="dfs-plan">{m.dfs_plan()}</Button>
              </form>
            </td>
          {/if}
        </tr>
      {/each}
    </tbody>
  </table>
</div>
{#if rows.length > FIRST}
  <div class="border-t border-border px-4 py-2">
    <button type="button" class="text-xs font-medium text-muted-foreground hover:text-foreground" onclick={() => (all = !all)}>
      {all ? sc.search_console_show_fewer() : sc.search_console_show_all({ count: rows.length })}
    </button>
  </div>
{/if}
