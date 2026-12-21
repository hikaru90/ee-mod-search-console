<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- commit links go to GitHub */
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import { onMount } from 'svelte'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, invalidateAll, PageFrame, PageHeader, resolve, uiLocale, type PageProps, Heading } from 'eigen-sdk/official/ui'
  import LineDiff from '../../../../../components/line-diff.svelte'
  import PlanStatus from '../../../../../components/plan-status.svelte'
  import { planMessages } from '../../../../../plans/messages'
  import { pagePath } from '../../../../../plans/verdict'
  import type { actions, load } from './+page.server'

  /**
   * One keyword plan: the verdict and the honest outlook first, then the change to the site (a line
   * diff per file) with Apply / Undo, the deploy until it is live, the re-check, and the plan's numbers
   * and written parts. While the module still works on it (or a deploy runs) the page refreshes itself.
   * Every button is a search_console.plan_* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(planMessages, uiLocale)
  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  const day = (iso: string) => new Date(iso).toLocaleDateString(uiLocale(), { dateStyle: 'medium' })
  const int = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 0 })
  const pos = new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const pct = new Intl.NumberFormat(uiLocale(), { style: 'percent', maximumFractionDigits: 1 })
  const FIT = { answers: () => m.plan_fit_answers(), partly: () => m.plan_fit_partly(), off_topic: () => m.plan_fit_off_topic() } as const
  const WARNING = { impressions_overcounted: () => m.plan_warning_impressions_overcounted(), num100_change: () => m.plan_warning_num100_change() } as const
  const ATTEMPTED = { apply: () => m.plan_attempted_apply(), undo: () => m.plan_attempted_undo() } as const

  const p = $derived(data.plan)
  const text = $derived(p.verdict ? p.verdict.text[uiLocale()] : null)
  const deployOf = (c: typeof p.applied) => c?.deploy.state ?? null
  const working = (x: typeof p) =>
    x.status === 'queued' ||
    x.status === 'reading_site' ||
    x.status === 'planning' ||
    x.status === 'applying' ||
    ['queued', 'running'].includes(deployOf(x.applied) ?? '') ||
    ['queued', 'running'].includes(deployOf(x.undo) ?? '')
  const busy = $derived(working(p))
  const failure = $derived(form && 'error' in form ? form : null)
  let clicking = $state(false)

  // Follow the plan while the module works on it: a reload every few seconds, none once it settled.
  onMount(() => {
    const timer = setInterval(() => {
      if (working(data.plan)) void invalidateAll()
    }, 4000)
    return () => clearInterval(timer)
  })

  const clicked = () => {
    clicking = true
    return async ({ update }: { update: (opts?: { reset?: boolean }) => Promise<void> }) => {
      await update({ reset: false })
      clicking = false
    }
  }
  const short = (sha: string) => sha.slice(0, 7)
</script>

<svelte:head><title>{docTitle(`${m.plan_page_title()}: ${p.keyword}`)}</title></svelte:head>

{#snippet deployLine(c: NonNullable<typeof p.applied>)}
  <p class="text-xs {c.deploy.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}" role="status" data-testid="seo-plan-deploy">
    {#if c.deploy.state === 'queued'}{m.plan_deploy_queued()}
    {:else if c.deploy.state === 'running'}{m.plan_deploy_running()}
    {:else if c.deploy.state === 'live'}{m.plan_deploy_live({ when: when(c.deploy.endedAt ?? c.at) })}
    {:else}{m.plan_deploy_failed({ error: c.deploy.error ?? '' })}{/if}
  </p>
{/snippet}

{#snippet metricsCells(x: { clicks: number; impressions: number; ctr: number | null; position: number | null })}
  <td class="px-3 text-right tabular-nums">{int.format(x.clicks)}</td>
  <td class="px-3 text-right tabular-nums">{int.format(x.impressions)}</td>
  <td class="px-3 text-right tabular-nums">{x.ctr === null ? '–' : pct.format(x.ctr)}</td>
  <td class="pr-4 pl-3 text-right tabular-nums">{x.position === null ? '–' : pos.format(x.position)}</td>
{/snippet}

<PageFrame testid="seo-plan">
  <PageHeader title={p.keyword} part="search-console" description={`${m.plan_page_title()} · ${p.siteUrl} · ${m.plan_asked({ when: when(p.createdAt) })}`}>
    {#snippet actions()}
      <Button href={resolve('/m/search-console')} variant="outline" data-testid="seo-plan-back">
        <ArrowLeft class="size-4" aria-hidden="true" />
        {m.plan_back()}
      </Button>
    {/snippet}
  </PageHeader>

  <div class="mt-6 max-w-4xl space-y-6">
    <div class="flex flex-wrap items-center gap-3 text-sm">
      <PlanStatus status={p.status} deploy={deployOf(p.undo) ?? deployOf(p.applied)} />
      {#if busy && !p.verdict}<span class="text-xs text-muted-foreground">{m.plan_working()}</span>{/if}
    </div>

    {#if failure}
      <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
    {/if}
    {#if p.status === 'failed' && p.error}
      <p class="text-sm text-destructive [overflow-wrap:anywhere]" data-testid="seo-plan-error">{m.plan_failed({ error: p.error })}</p>
    {/if}

    {#if text}
      <section class="space-y-3 rounded-2xl border border-border bg-card p-5" data-testid="seo-plan-verdict">
        <p class="type-body leading-relaxed">{text.verdict}</p>
        <p class="text-sm leading-relaxed text-muted-foreground">{text.outlook}</p>
        {#each p.plan?.dataWarnings ?? [] as w (w)}
          <p class="text-xs text-muted-foreground">{WARNING[w]()}</p>
        {/each}
      </section>
    {/if}

    {#if p.change}
      {@const c = p.change}
      <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="seo-plan-change">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 space-y-1">
            <Heading level={2}>{m.plan_change()}</Heading>
            <p class="text-sm">{c.summary}</p>
            <p class="text-xs text-muted-foreground">{m.plan_change_where({ repo: c.repo, branch: c.branch, app: c.app })} · {short(c.rev)}</p>
          </div>
          {#if p.status === 'ready'}
            <form method="post" action="?/apply" use:enhance={clicked} class="space-y-1 text-right">
              <Button type="submit" disabled={clicking} data-testid="seo-plan-apply">{m.plan_apply()}</Button>
              <p class="max-w-56 text-xs text-muted-foreground">{m.plan_apply_help()}</p>
            </form>
          {/if}
        </div>
        {#if c.notDone.length}
          <div class="text-xs text-muted-foreground">
            <p>{m.plan_change_not_done()}</p>
            <ul class="mt-1 list-disc space-y-0.5 pl-5">
              {#each c.notDone as n, i (i)}<li>{n}</li>{/each}
            </ul>
          </div>
        {/if}

        {#if p.applied}
          {@const a = p.applied}
          <div class="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-4">
            <div class="min-w-0 space-y-1">
              <p class="text-sm">
                <a href={a.url} target="_blank" rel="noreferrer" class="font-mono underline-offset-2 hover:underline">{m.plan_committed({ commit: short(a.commit), when: when(a.at) })}</a>
              </p>
              {@render deployLine(a)}
              {#if p.status === 'applied' && !p.recheck && p.recheckAt}
                <p class="text-xs text-muted-foreground">{m.plan_recheck_due({ when: day(p.recheckAt) })}</p>
              {/if}
            </div>
            {#if p.status === 'applied'}
              <div class="flex flex-wrap gap-2">
                {#if a.deploy.state === 'failed'}
                  <form method="post" action="?/apply" use:enhance={clicked}>
                    <Button type="submit" variant="outline" disabled={clicking} data-testid="seo-plan-deploy-again">{m.plan_deploy_again()}</Button>
                  </form>
                {/if}
                {#if a.deploy.state === 'live' || a.deploy.state === 'failed'}
                  <form method="post" action="?/undo" use:enhance={clicked} class="space-y-1 text-right">
                    <Button type="submit" variant="outline" disabled={clicking} data-testid="seo-plan-undo">{m.plan_undo()}</Button>
                    <p class="max-w-56 text-xs text-muted-foreground">{m.plan_undo_help()}</p>
                  </form>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
        {#if p.undo}
          {@const u = p.undo}
          <div class="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-4">
            <div class="min-w-0 space-y-1">
              <p class="text-sm">
                <a href={u.url} target="_blank" rel="noreferrer" class="font-mono underline-offset-2 hover:underline">{m.plan_undo_committed({ commit: short(u.commit), when: when(u.at) })}</a>
              </p>
              {@render deployLine(u)}
            </div>
            {#if p.status === 'undone' && u.deploy.state === 'failed'}
              <form method="post" action="?/undo" use:enhance={clicked}>
                <Button type="submit" variant="outline" disabled={clicking}>{m.plan_deploy_again()}</Button>
              </form>
            {/if}
          </div>
        {/if}

        <div class="space-y-3">
          {#each c.files as f (f.path)}
            <LineDiff path={f.path} added={f.added} removed={f.removed} hunks={f.hunks} />
          {/each}
        </div>
      </section>
    {:else if p.changeGap}
      <section class="rounded-2xl border border-dashed border-border px-5 py-4" data-testid="seo-plan-gap">
        <p class="text-sm text-muted-foreground">{p.changeGap.text[uiLocale()]}</p>
      </section>
    {/if}

    {#if p.recheck}
      {@const r = p.recheck}
      <section class="overflow-hidden rounded-2xl border border-border bg-card" data-testid="seo-plan-recheck">
        <div class="space-y-1 px-5 pt-4 pb-2">
          <Heading level={2}>{m.plan_recheck()}</Heading>
          <p class="text-xs text-muted-foreground">{m.plan_recheck_ranges({ beforeFrom: r.before.from, beforeTo: r.before.to, afterFrom: r.after.from, afterTo: r.after.to })}</p>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[32rem] text-left text-sm">
            <thead class="text-xs text-muted-foreground">
              <tr class="border-b border-border">
                <th class="py-2 pr-3 pl-5 font-medium"></th>
                <th class="px-3 text-right font-medium">{m.plan_col_clicks()}</th>
                <th class="px-3 text-right font-medium">{m.plan_col_impressions()}</th>
                <th class="px-3 text-right font-medium">{m.plan_col_ctr()}</th>
                <th class="pr-4 pl-3 text-right font-medium">{m.plan_col_position()}</th>
              </tr>
            </thead>
            <tbody>
              {#each [{ label: m.plan_recheck_keyword(), x: r.keyword }, ...(r.page ? [{ label: m.plan_recheck_page({ page: pagePath(r.page.url) }), x: r.page }] : [])] as row (row.label)}
                <tr class="border-b border-border/60">
                  <td class="pt-2 pr-3 pl-5 text-xs font-medium" colspan="5">{row.label}</td>
                </tr>
                <tr>
                  <td class="py-1 pr-3 pl-5 text-xs text-muted-foreground">{m.plan_recheck_before()}</td>
                  {@render metricsCells(row.x.before)}
                </tr>
                <tr class="border-b border-border/60 last:border-0">
                  <td class="py-1 pr-3 pl-5 text-xs text-muted-foreground">{m.plan_recheck_after()}</td>
                  {@render metricsCells(row.x.after)}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}

    {#if p.plan}
      {@const plan = p.plan}
      {#if plan.written}
        {@const w = plan.written}
        <section class="space-y-3 rounded-2xl border border-border bg-card p-5 text-sm" data-testid="seo-plan-written">
          {#if w.newPage}
            <div><Heading level={3} class="text-muted-foreground">{m.plan_written_new_page()}</Heading><p>{w.newPage.title} <span class="font-mono text-xs text-muted-foreground">/{w.newPage.slug}</span></p></div>
          {/if}
          {#if w.title}<div><Heading level={3} class="text-muted-foreground">{m.plan_written_title()}</Heading><p>{w.title}</p></div>{/if}
          {#if w.description}<div><Heading level={3} class="text-muted-foreground">{m.plan_written_description()}</Heading><p>{w.description}</p></div>{/if}
          {#if w.sections?.length}
            <div>
              <Heading level={3} class="text-muted-foreground">{m.plan_written_sections()}</Heading>
              <ul class="mt-1 space-y-1">
                {#each w.sections as s, i (i)}<li><span class="font-medium">{s.heading}</span> — <span class="text-muted-foreground">{s.covers}</span></li>{/each}
              </ul>
            </div>
          {/if}
          {#if w.links?.length}
            <div>
              <Heading level={3} class="text-muted-foreground">{m.plan_written_links()}</Heading>
              <ul class="mt-1 space-y-1">
                {#each w.links as l, i (i)}<li><span class="font-mono text-xs">{pagePath(l.fromUrl)}</span>: „{l.anchor}“ — <span class="text-muted-foreground">{l.sentence}</span></li>{/each}
              </ul>
            </div>
          {/if}
        </section>
      {/if}

      <section class="overflow-hidden rounded-2xl border border-border bg-card" data-testid="seo-plan-numbers">
        <Heading level={2} class="px-5 pt-4 pb-2">{m.plan_numbers({ from: plan.range.from, to: plan.range.to })}</Heading>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[36rem] text-left text-sm">
            <thead class="text-xs text-muted-foreground">
              <tr class="border-b border-border">
                <th class="py-2 pr-3 pl-5 font-medium">{m.plan_col_page()}</th>
                <th class="px-3 font-medium">{m.plan_col_fit()}</th>
                <th class="px-3 text-right font-medium">{m.plan_col_clicks()}</th>
                <th class="px-3 text-right font-medium">{m.plan_col_impressions()}</th>
                <th class="px-3 text-right font-medium">{m.plan_col_ctr()}</th>
                <th class="pr-4 pl-3 text-right font-medium">{m.plan_col_position()}</th>
              </tr>
            </thead>
            <tbody>
              <tr class="border-b border-border/60 font-medium">
                <td class="py-2 pr-3 pl-5">{m.plan_total()}</td>
                <td class="px-3"></td>
                {@render metricsCells(plan.total)}
              </tr>
              {#each plan.pages as row (row.url)}
                <tr class="border-b border-border/60 last:border-0">
                  <td class="py-2 pr-3 pl-5 font-mono text-xs [overflow-wrap:anywhere]">{pagePath(row.url)}</td>
                  <td class="px-3 text-xs text-muted-foreground">{FIT[row.fit]()}</td>
                  {#if row.keyword}
                    {@render metricsCells(row.keyword)}
                  {:else}
                    <td class="px-3 text-right text-muted-foreground" colspan="4">–</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  </div>
</PageFrame>
