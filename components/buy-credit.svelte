<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { Button, resolve, uiLocale } from 'eigen-sdk/official/ui'
  import { dfsMessages } from '../dataforseo/messages'

  /**
   * The credit is used up (eigenEnterprise's data account refused with out_of_credit): instead of an
   * error, what to do — buy credit on the box's credit page (Settings → AI, /settings/llm).
   */
  let { class: klass = '' }: { class?: string } = $props()

  const m = messageFns(dfsMessages, uiLocale)
</script>

<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 {klass}" role="status" data-testid="dfs-buy-credit">
  <p class="text-sm">{m.dfs_out_of_credit()}</p>
  <Button href={resolve('/settings/llm')} size="sm" data-testid="dfs-buy-credit-link">{m.dfs_buy_credit()}</Button>
</div>
