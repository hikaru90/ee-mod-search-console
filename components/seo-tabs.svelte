<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { PillTabs, resolve, uiLocale } from 'eigen-sdk/official/ui'
  import { dfsMessages } from '../dataforseo/messages'

  /**
   * The SEO page's three views: the numbers Google and Bing report (Search performance) and keyword research
   * with the keywords the company targets (Keywords, DataForSEO), and how those targets do since they became
   * targets (Progress). Links, so each view has its own URL; the kit's PillTabs (owner 2026-12-21: one tab style).
   */
  let { current }: { current: 'performance' | 'keywords' | 'progress' } = $props()

  const m = messageFns(dfsMessages, uiLocale)
  const TABS = [
    { id: 'performance', href: resolve('/m/search-console'), label: () => m.seo_tab_performance() },
    { id: 'keywords', href: resolve('/m/search-console/keywords'), label: () => m.seo_tab_keywords() },
    { id: 'progress', href: resolve('/m/search-console/progress'), label: () => m.seo_tab_progress() },
  ] as const
</script>

<PillTabs
  class="mt-4"
  tabs={TABS.map((t) => ({ id: t.id, label: t.label(), href: t.href }))}
  {current}
  label={m.seo_tabs_label()}
  testId="seo-tabs"
  tabTestId={(id) => `seo-view-${id}`}
  resolved
/>
