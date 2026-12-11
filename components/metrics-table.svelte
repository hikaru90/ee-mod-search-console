<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- a page row links out to the page itself (an external URL) */
  import { messageFns } from 'eigen-sdk/official'
  import { nextSort, SortableHead, sortRows, uiLocale, type SortState } from 'eigen-sdk/official/ui'
  import { searchConsoleMessages } from '../messages'

  /**
   * One engine's top queries or pages: clicks, impressions, CTR and average position per row, most
   * clicks first (the tools' order); a column header sorts by it. The first rows show; the rest on ask.
   * Page rows are links to the page.
   */
  type Row = { key: string; clicks: number; impressions: number; ctr: number | null; position: number | null }
  type Col = 'key' | 'clicks' | 'impressions' | 'ctr' | 'position'

  let { head, rows, links = false, testid }: { head: string; rows: Row[]; links?: boolean; testid: string } = $props()

  const m = messageFns(searchConsoleMessages, uiLocale)
  const FIRST = 25
  const int = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0 })
  const pct = new Intl.NumberFormat(uiLocale(), { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const pos = new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })

  let sort = $state<SortState<Col>>(null)
  let all = $state(false)

  const sorted = $derived(
    sortRows(rows, sort, {
      key: (r) => r.key,
      clicks: (r) => r.clicks,
      impressions: (r) => r.impressions,
      ctr: (r) => r.ctr,
      position: (r) => r.position,
    }),
  )
  const shown = $derived(all ? sorted : sorted.slice(0, FIRST))
  const onsort = (key: Col) => (sort = nextSort(sort, key))
  /** A page URL without its scheme: the part that tells pages apart. */
  const bare = (url: string) => url.replace(/^https?:\/\//, '')
</script>

{#if rows.length === 0}
  <p class="px-4 py-10 text-center text-sm text-muted-foreground">{m.search_console_no_rows()}</p>
{:else}
  <div class="overflow-x-auto">
    <table class="w-full min-w-[36rem] text-left text-sm" data-testid={testid}>
      <thead class="text-xs text-muted-foreground">
        <tr class="border-b border-border">
          <SortableHead class="py-2.5 pr-3 pl-4 font-medium" label={head} sortKey="key" {sort} {onsort} />
          <SortableHead class="px-3 text-right" label={m.search_console_col_clicks()} sortKey="clicks" {sort} {onsort} />
          <SortableHead class="px-3 text-right" label={m.search_console_col_impressions()} sortKey="impressions" {sort} {onsort} />
          <SortableHead class="px-3 text-right" label={m.search_console_col_ctr()} sortKey="ctr" {sort} {onsort} />
          <SortableHead class="pr-4 pl-3 text-right" label={m.search_console_col_position()} sortKey="position" {sort} {onsort} />
        </tr>
      </thead>
      <tbody>
        {#each shown as row (row.key)}
          <tr class="border-b border-border/60 last:border-0 hover:bg-muted/40">
            <td class="py-2 pr-3 pl-4 [overflow-wrap:anywhere]">
              {#if links}
                <a href={row.key} target="_blank" rel="noreferrer noopener" class="hover:underline" title={row.key}>{bare(row.key)}</a>
              {:else}
                {row.key}
              {/if}
            </td>
            <td class="px-3 text-right tabular-nums">{int.format(row.clicks)}</td>
            <td class="px-3 text-right tabular-nums">{int.format(row.impressions)}</td>
            <td class="px-3 text-right tabular-nums">{row.ctr === null ? '—' : pct.format(row.ctr)}</td>
            <td class="pr-4 pl-3 text-right tabular-nums">{row.position === null ? '—' : pos.format(row.position)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if rows.length > FIRST}
    <div class="border-t border-border px-4 py-2">
      <button type="button" class="text-xs font-medium text-muted-foreground hover:text-foreground" onclick={() => (all = !all)}>
        {all ? m.search_console_show_fewer() : m.search_console_show_all({ count: rows.length })}
      </button>
    </div>
  {/if}
{/if}
