<script lang="ts">
  /** A keyword plan's status in words, and while a deploy runs, that it does (restrained: text, one muted dot). */
  import { messageFns } from 'eigen-sdk/official'
  import { uiLocale } from 'eigen-sdk/official/ui'
  import { planMessages } from '../plans/messages'
  import type { PlanStatus } from '../plans/types'

  let { status, deploy }: { status: PlanStatus; deploy: 'queued' | 'running' | 'live' | 'failed' | null } = $props()
  const m = messageFns(planMessages, uiLocale)
  const WORDS: Record<PlanStatus, () => string> = {
    queued: () => m.plan_status_queued(),
    reading_site: () => m.plan_status_reading_site(),
    planning: () => m.plan_status_planning(),
    ready: () => m.plan_status_ready(),
    failed: () => m.plan_status_failed(),
    applying: () => m.plan_status_applying(),
    applied: () => m.plan_status_applied(),
    undone: () => m.plan_status_undone(),
  }
  const working = $derived(status === 'queued' || status === 'reading_site' || status === 'planning' || status === 'applying' || deploy === 'queued' || deploy === 'running')
</script>

<span class="inline-flex items-center gap-1.5 {status === 'failed' || deploy === 'failed' ? 'text-destructive' : ''}" data-testid="seo-plan-status">
  {#if working}<span class="size-1.5 animate-pulse rounded-full bg-muted-foreground" aria-hidden="true"></span>{/if}
  {WORDS[status]()}
</span>
