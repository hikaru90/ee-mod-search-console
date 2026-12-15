import type { ToolDescriptor } from 'eigen-sdk/official'

/**
 * SEO is a paid feature (owner 2026-12-15; the core's plan gate, feature `seo`, through `planOf(ctx)`).
 * Without it every write refuses with the plan's own `plan_limit` before it starts, and the background
 * tick (syncs, site readings, keyword plans, DataForSEO jobs) does not run. Reads keep working: a company
 * that goes back to Free keeps every number already fetched, readable and exportable. Disconnecting
 * stays open too, so a company on Free can always take its accounts and keys out.
 */
export const OPEN_ON_EVERY_PLAN: ReadonlySet<string> = new Set([
  'search_console.disconnect',
  'search_console.bing_disconnect',
  'search_console.dataforseo_disconnect',
])

/** Every tool that writes (anything but `read`, except the disconnects) asks the plan first. */
export function gateWrites(tools: ToolDescriptor[], assertPlan: () => Promise<void>): ToolDescriptor[] {
  return tools.map((t) =>
    t.auditClass === 'read' || OPEN_ON_EVERY_PLAN.has(t.name)
      ? t
      : {
          ...t,
          handler: async (ctx, input) => {
            await assertPlan()
            return t.handler(ctx, input)
          },
        },
  )
}
