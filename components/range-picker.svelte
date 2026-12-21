<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- a range is the SEO page + a query string */
  import CalendarDays from '@lucide/svelte/icons/calendar-days'
  import Check from '@lucide/svelte/icons/check'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, Item, Popover, uiLocale } from 'eigen-sdk/official/ui'
  import { searchConsoleMessages } from '../messages'
  import { RANGE_PRESETS, sameRange, type RangeChoice, type RangePreset } from '../range'
  import type { DayRange } from '../types'

  /**
   * The SEO page's date range, top right like Search Console's own: the presets as links (a range is
   * a URL), and a custom from–to as a GET form. `keep` = the other URL params (engine, site) the
   * custom form carries along.
   */
  let {
    choice,
    days,
    bounds,
    hrefFor,
    keep,
  }: {
    choice: RangeChoice
    days: DayRange
    bounds: { min: string; max: string }
    hrefFor: (choice: RangeChoice) => string
    keep: Record<string, string>
  } = $props()

  const m = messageFns(searchConsoleMessages, uiLocale)
  let open = $state(false)

  const PRESET_LABEL: Record<RangePreset, () => string> = {
    '7d': () => m.search_console_range_7d(),
    '28d': () => m.search_console_range_28d(),
    '3m': () => m.search_console_range_3m(),
    '6m': () => m.search_console_range_6m(),
    '12m': () => m.search_console_range_12m(),
    '16m': () => m.search_console_range_16m(),
  }

  const asDate = (day: string) => new Date(`${day}T00:00:00Z`)
  const span = $derived(
    new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).formatRange(asDate(days.from), asDate(days.to)),
  )
  const title = $derived(choice.kind === 'preset' ? PRESET_LABEL[choice.preset]() : m.search_console_range_custom())
</script>

<Popover.Root bind:open>
  <Popover.Trigger
    class="inline-flex h-10 shrink-0 cursor-pointer items-center gap-2.5 rounded-full border border-border bg-card px-4 text-sm shadow-[0_1px_2px_rgb(0_0_0/0.06)] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted"
    aria-label={`${m.search_console_range_label()}: ${title}, ${span}`}
    data-testid="seo-range"
  >
    <CalendarDays class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" strokeWidth={1.75} />
    <span class="font-medium">{title}</span>
    <span class="hidden text-muted-foreground tabular-nums sm:inline">{span}</span>
    <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  </Popover.Trigger>
  <Popover.Content align="end" side="bottom" sideOffset={6} class="w-[min(20rem,calc(100vw-1.5rem))] p-2">
    <nav class="flex flex-col" aria-label={m.search_console_range_label()} data-testid="seo-range-presets">
      {#each RANGE_PRESETS as p (p)}
        {@const current = sameRange(choice, { kind: 'preset', preset: p })}
        <Item.Root size="xs" class="justify-between {current ? 'font-medium' : ''}">
          {#snippet child({ props })}
            <a
              {...props}
              href={hrefFor({ kind: 'preset', preset: p })}
              aria-current={current ? 'true' : undefined}
              onclick={() => (open = false)}
              data-testid={`seo-range-${p}`}
            >
              {PRESET_LABEL[p]()}
              {#if current}<Check class="size-4 text-foreground" aria-hidden="true" />{/if}
            </a>
          {/snippet}
        </Item.Root>
      {/each}
    </nav>
    <form method="get" class="mt-2 space-y-2 border-t border-border px-1 pt-3 pb-1" onsubmit={() => (open = false)} data-testid="seo-range-custom">
      <p class="px-1.5 type-small text-muted-foreground">{m.search_console_range_custom()}</p>
      {#each Object.entries(keep) as [name, value] (name)}
        <input type="hidden" {name} {value} />
      {/each}
      <div class="grid grid-cols-2 gap-2">
        <label class="space-y-1 text-xs text-muted-foreground">
          <span class="px-1.5">{m.search_console_range_from()}</span>
          <input
            type="date"
            name="from"
            required
            min={bounds.min}
            max={bounds.max}
            value={days.from}
            class="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground tabular-nums" />
        </label>
        <label class="space-y-1 text-xs text-muted-foreground">
          <span class="px-1.5">{m.search_console_range_to()}</span>
          <input
            type="date"
            name="to"
            required
            min={bounds.min}
            max={bounds.max}
            value={days.to}
            class="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground tabular-nums" />
        </label>
      </div>
      <Button type="submit" class="w-full">{m.search_console_range_apply()}</Button>
    </form>
  </Popover.Content>
</Popover.Root>
