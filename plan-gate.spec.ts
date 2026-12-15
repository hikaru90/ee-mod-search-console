import { describe, expect, it } from 'vitest'
import type { ToolDescriptor } from 'eigen-sdk/official'
import { gateWrites, OPEN_ON_EVERY_PLAN } from './plan-gate'

/** SEO is a paid feature: writes ask the plan first, reads and disconnects never do. */
const tool = (name: string, auditClass: ToolDescriptor['auditClass']): ToolDescriptor =>
  ({ name, auditClass, handler: async () => `${name} ran` }) as unknown as ToolDescriptor
const refusal = Object.assign(new Error('SEO is not part of the Free plan.'), { code: 'plan_limit', details: { limit: 'seo' } })
const ctx = {} as Parameters<ToolDescriptor['handler']>[0]

describe('gateWrites', () => {
  const tools = [
    tool('search_console.top_queries', 'read'),
    tool('search_console.sync_now', 'mutate'),
    tool('search_console.keyword_research', 'external'),
    tool('search_console.disconnect', 'mutate'),
    tool('search_console.bing_disconnect', 'mutate'),
    tool('search_console.dataforseo_disconnect', 'mutate'),
  ]

  it('not in the plan: every write refuses with the plan’s own error before it runs', async () => {
    const gated = gateWrites(tools, async () => { throw refusal })
    const byName = new Map(gated.map((t) => [t.name, t]))
    await expect(byName.get('search_console.sync_now')!.handler(ctx, {})).rejects.toBe(refusal)
    await expect(byName.get('search_console.keyword_research')!.handler(ctx, {})).rejects.toBe(refusal)
  })

  it('not in the plan: reads and disconnects keep working (nothing is lost on a downgrade)', async () => {
    const gated = gateWrites(tools, async () => { throw refusal })
    for (const t of gated.filter((x) => x.auditClass === 'read' || OPEN_ON_EVERY_PLAN.has(x.name))) {
      expect(await t.handler(ctx, {})).toBe(`${t.name} ran`)
    }
  })

  it('in the plan: every tool runs', async () => {
    for (const t of gateWrites(tools, async () => {})) expect(await t.handler(ctx, {})).toBe(`${t.name} ran`)
  })
})
