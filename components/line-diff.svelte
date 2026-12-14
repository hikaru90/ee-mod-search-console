<script lang="ts">
  /**
   * One file of a keyword plan's change as a line diff (plans/diff.ts hunks): changed lines with a few
   * unchanged ones around them, old and new line numbers. Theme tokens only (destructive / primary tints).
   */
  import type { Hunk } from '../plans/diff'

  let { path, added, removed, hunks }: { path: string; added: number; removed: number; hunks: Hunk[] } = $props()

  /** Each line with its old and new number (none on the side it is missing from). */
  const numbered = (h: Hunk) => {
    let o = h.oldStart
    let n = h.newStart
    return h.lines.map((l) => {
      const row = { ...l, old: l.op === '+' ? null : o, new: l.op === '-' ? null : n }
      if (l.op !== '+') o++
      if (l.op !== '-') n++
      return row
    })
  }
</script>

<div class="overflow-hidden rounded-xl border border-border" data-testid="seo-plan-diff">
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 text-xs">
    <span class="font-mono [overflow-wrap:anywhere]">{path}</span>
    <span class="text-muted-foreground tabular-nums">+{added} −{removed}</span>
  </div>
  <div class="overflow-x-auto">
    <table class="w-full font-mono text-xs leading-5">
      <tbody>
        {#each hunks as h, i (i)}
          {#if i > 0}
            <tr><td colspan="3" class="border-y border-border bg-muted/30 px-3 text-muted-foreground">⋯</td></tr>
          {/if}
          {#each numbered(h) as l, j (j)}
            <tr class={l.op === '-' ? 'bg-destructive/10' : l.op === '+' ? 'bg-primary/10' : ''}>
              <td class="w-10 pr-2 pl-3 text-right align-top text-muted-foreground tabular-nums select-none">{l.old ?? ''}</td>
              <td class="w-10 pr-2 text-right align-top text-muted-foreground tabular-nums select-none">{l.new ?? ''}</td>
              <td class="pr-3 align-top whitespace-pre-wrap [overflow-wrap:anywhere]"><span class="select-none text-muted-foreground">{l.op}</span>{l.text}</td>
            </tr>
          {/each}
        {/each}
      </tbody>
    </table>
  </div>
</div>
