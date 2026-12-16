<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { resolve, uiLocale } from 'eigen-sdk/official/ui'
  import { dfsMessages } from '../dataforseo/messages'

  /**
   * The SEO page's three views: the numbers Google and Bing report (Search performance) and keyword research
   * with the keywords the company targets (Keywords, DataForSEO), and how those targets do since they became
   * targets (Progress). Links, so each view has its own URL.
   */
  let { current }: { current: 'performance' | 'keywords' | 'progress' } = $props()

  const m = messageFns(dfsMessages, uiLocale)
  const TABS = [
    { id: 'performance', href: resolve('/m/search-console'), label: () => m.seo_tab_performance() },
    { id: 'keywords', href: resolve('/m/search-console/keywords'), label: () => m.seo_tab_keywords() },
    { id: 'progress', href: resolve('/m/search-console/progress'), label: () => m.seo_tab_progress() },
  ] as const
</script>

<nav class="mt-4 flex gap-1 border-b border-border" aria-label={m.seo_tabs_label()} data-testid="seo-tabs">
  {#each TABS as t (t.id)}
    <a
      href={t.href}
      aria-current={current === t.id ? 'page' : undefined}
      data-testid={`seo-view-${t.id}`}
      class="-mb-px border-b-2 px-3 py-2.5 text-sm transition-colors {current === t.id
        ? 'border-foreground font-medium text-foreground'
        : 'border-transparent text-muted-foreground hover:text-foreground'}">{t.label()}</a>
  {/each}
</nav>
