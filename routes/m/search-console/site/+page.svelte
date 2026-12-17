<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- links to this module's own pages + a query string */
  import type { load, actions } from './+page.server'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, uiLocale, type PageProps } from 'eigen-sdk/official/ui'
  import { siteMessages } from '../../../../site/messages'

  /**
   * SEO → Site: the site inventory with "Read site" (search_console.crawl_site) and "Suggest
   * subpages" (search_console.suggest_subpages). Every button is a search_console.* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(siteMessages, uiLocale)
  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  const int = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
  const pos = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const ATTEMPTED = { crawl: () => m.seo_site_attempted_crawl(), suggest: () => m.seo_site_attempted_suggest() } as const

  let suggesting = $state(false)
  const failure = $derived(form && 'error' in form ? form : null)
  const result = $derived(form && 'suggestions' in form ? form.suggestions : null)
  const crawl = $derived(data.property?.site.lastCrawl ?? null)
  const reading = $derived(crawl?.status === 'running' || (data.property?.site.crawlRequested ?? false))
  const path = (url: string) => {
    const u = new URL(url)
    return `${u.pathname}${u.search}`
  }
</script>

<svelte:head><title>{docTitle(m.seo_site_title())}</title></svelte:head>

<div class="mx-auto max-w-4xl space-y-6 p-4" data-testid="seo-site">
  <div>
    <a class="text-xs text-foreground/60 underline-offset-2 hover:underline" href="/m/search-console">← {m.seo_site_back()}</a>
    <h1 class="text-base font-semibold tracking-tight">{m.seo_site_title()}</h1>
    <p class="text-xs text-foreground/60">{m.seo_site_intro()}</p>
  </div>

  {#if failure}
    <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
  {/if}

  {#if !data.property}
    <p class="text-xs text-foreground/70">{m.seo_site_no_property()}</p>
  {:else}
    {@const p = data.property}
    {#if data.properties.length > 1}
      <nav class="flex flex-wrap gap-2 text-xs" aria-label={m.seo_site_property()}>
        {#each data.properties as x (x.engine + x.siteUrl)}
          <a
            href={`?site=${encodeURIComponent(x.siteUrl)}`}
            aria-current={x.siteUrl === p.siteUrl ? 'page' : undefined}
            class={`rounded border border-border px-2 py-0.5 ${x.siteUrl === p.siteUrl ? 'bg-muted font-medium' : 'text-foreground/70 hover:text-foreground'}`}>{x.siteUrl} ({x.engine})</a>
        {/each}
      </nav>
    {/if}

    <section class="space-y-2 rounded-lg border border-border p-3" data-testid="seo-site-reading">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5 text-xs">
          <div class="font-medium">{p.siteUrl}</div>
          {#if reading}
            <div class="text-foreground/70">{m.seo_site_reading()}</div>
          {:else if data.site}
            <div class="text-foreground/70">{m.seo_site_read_at({ when: when(data.site.readAt), pages: data.site.pages.length })}</div>
          {:else}
            <div class="text-foreground/70">{m.seo_site_never_read()}</div>
          {/if}
          {#if crawl?.status === 'failed' && crawl.error}
            <div class="text-destructive">{m.seo_site_read_failed({ error: crawl.error })}</div>
          {/if}
          {#if form && 'action' in form && form.action === 'crawl' && 'ok' in form}
            <div class="text-foreground/70">{m.seo_site_read_requested()}</div>
          {/if}
        </div>
        <form method="post" action="?/crawl" use:enhance>
          <input type="hidden" name="siteUrl" value={p.siteUrl} />
          <input type="hidden" name="engine" value={p.engine} />
          <Button type="submit" size="sm" variant="outline" disabled={reading} data-testid="seo-site-read">{m.seo_site_read()}</Button>
        </form>
      </div>
      <p class="text-xs text-foreground/60">{m.seo_site_read_help()}</p>
    </section>

    <section class="space-y-3 rounded-lg border border-border p-3" data-testid="seo-site-suggest">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-sm font-medium">{m.seo_site_suggestions()}</h2>
        <form
          method="post"
          action="?/suggest"
          use:enhance={() => {
            suggesting = true
            return async ({ update }) => {
              await update({ reset: false })
              suggesting = false
            }
          }}>
          <input type="hidden" name="siteUrl" value={p.siteUrl} />
          <input type="hidden" name="engine" value={p.engine} />
          <Button type="submit" size="sm" disabled={suggesting || !data.site} data-testid="seo-site-suggest-button">{m.seo_site_suggest()}</Button>
        </form>
      </div>
      {#if !data.site}
        <p class="text-xs text-foreground/60">{m.seo_site_suggest_needs_read()}</p>
      {:else if suggesting}
        <p class="text-xs text-foreground/70">{m.seo_site_suggesting()}</p>
      {:else if result}
        <p class="text-xs text-foreground/60">
          {m.seo_site_considered({ n: result.considered, from: result.range.from, to: result.range.to, when: when(result.siteReadAt) })}
        </p>
        {#if result.suggestions.length === 0}
          <p class="text-xs text-foreground/70">{m.seo_site_no_suggestions()}</p>
        {/if}
        {#each result.suggestions as s (s.path)}
          <div class="space-y-1 rounded-md border border-border p-2" data-testid="seo-site-suggestion">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="font-mono text-sm">{s.path}</span>
              <span class="text-xs text-foreground/60">{m.seo_site_under({ page: path(s.parentPage) })} · {int.format(s.impressions)} {m.seo_site_col_impressions()}</span>
            </div>
            <table class="w-full text-left text-xs">
              <thead class="text-foreground/60">
                <tr>
                  <th class="py-1">{m.seo_site_col_query()}</th>
                  <th class="text-right">{m.seo_site_col_clicks()}</th>
                  <th class="text-right">{m.seo_site_col_impressions()}</th>
                  <th class="text-right">{m.seo_site_col_position()}</th>
                </tr>
              </thead>
              <tbody>
                {#each s.queries as q (q.query)}
                  <tr class="border-t border-border">
                    <td class="py-1">{q.query}</td>
                    <td class="text-right">{int.format(q.clicks)}</td>
                    <td class="text-right">{int.format(q.impressions)}</td>
                    <td class="text-right">{q.position === null ? '–' : pos.format(q.position)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/each}
        {#if result.answered.length}
          <details class="text-xs">
            <summary class="cursor-pointer text-foreground/70">{m.seo_site_answered()} ({result.answered.length})</summary>
            <ul class="mt-1 space-y-0.5">
              {#each result.answered as a (a.query)}
                <li>{a.query}{a.landsOn ? ` → ${path(a.landsOn)}` : ''}</li>
              {/each}
            </ul>
          </details>
        {/if}
        {#if result.notATopic.length}
          <details class="text-xs">
            <summary class="cursor-pointer text-foreground/70">{m.seo_site_not_a_topic()} ({result.notATopic.length})</summary>
            <p class="mt-1">{result.notATopic.join(' · ')}</p>
          </details>
        {/if}
        {#if result.undecided.length}
          <p class="text-xs text-foreground/60">{m.seo_site_undecided()}: {result.undecided.join(' · ')}</p>
        {/if}
      {:else}
        <p class="text-xs text-foreground/60">{m.seo_site_suggest_help()}</p>
      {/if}
    </section>

    {#if data.site}
      <section class="space-y-2" data-testid="seo-site-pages">
        <h2 class="text-sm font-medium">{m.seo_site_pages()} ({data.site.pages.length})</h2>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[36rem] text-left text-xs">
            <thead class="text-foreground/60">
              <tr>
                <th class="py-1">{m.seo_site_col_page()}</th>
                <th class="text-right">{m.seo_site_col_words()}</th>
                <th class="text-right">{m.seo_site_col_links_in()}</th>
                <th class="pl-3">{m.seo_site_col_state()}</th>
              </tr>
            </thead>
            <tbody>
              {#each data.site.pages as row (row.url)}
                <tr class="border-t border-border align-top">
                  <td class="py-1">
                    <div class="font-mono">{path(row.url)}</div>
                    <div class="text-foreground/60">{row.title ?? row.h1 ?? '–'}</div>
                  </td>
                  <td class="text-right">{row.error ? '–' : int.format(row.wordCount)}</td>
                  <td class="text-right">{int.format(row.linksIn.content)}{row.linksIn.chrome ? ` + ${int.format(row.linksIn.chrome)}` : ''}</td>
                  <td class="pl-3 text-foreground/70">
                    {#if row.error}<span class="text-destructive">{row.error}</span>{/if}
                    {#if row.noindex}<span>{m.seo_site_state_noindex()} </span>{/if}
                    {#if row.page !== row.url && !row.error}<span>{m.seo_site_state_canonical({ page: path(row.page) })} </span>{/if}
                    {#if row.indexable && row.linksIn.content + row.linksIn.chrome === 0}<span>{m.seo_site_state_orphan()} </span>{/if}
                    {#if row.indexable && !row.inSitemap}<span>{m.seo_site_state_not_in_sitemap()}</span>{/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  {/if}
</div>
