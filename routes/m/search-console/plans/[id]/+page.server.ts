import { error, fail } from '@sveltejs/kit'
import { readerLocale } from 'eigen-sdk/official'
import { searchConsoleMessages as msg } from '../../../../../messages'
import { pageActions, pageHost, toolErrorCode } from 'eigen-sdk/official'
import type { Actions, ModuleRequestEvent, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { member, run } from '../../../../../page-server'
import type { PlanGet } from '../../../../../plans/tools'

/**
 * /m/search-console/plans/[id]: one keyword plan — the verdict and the honest outlook, the numbers,
 * the change to the site as a line diff per file, Apply / Undo, the deploy until it is live, and the
 * re-check. A client of the search_console.plan_* tools only: the load is search_console.plan_get,
 * Apply is search_console.plan_apply, Undo search_console.plan_undo, so the CLI, MCP and the agent do
 * exactly what this page does.
 *
 * Apply and Undo run as the person's own click (pageActions().runAsPerson: their real roles; when the
 * approval mode gates the commit the Website module makes for it, an admin's click is their approval).
 */

export const load = (async ({ locals, request, params }) => {
  const { ctx, admin } = await member({ request, locals })
  if (!admin) error(403, msg.t('sc_err_plans_admin_only', await readerLocale({ request, locals })))
  const id = params.id ?? ''
  try {
    return { plan: await run<PlanGet>(ctx, 'search_console.plan_get', { id }) }
  } catch (err) {
    const code = toolErrorCode(err)
    if (code === 'data_not_found' || code === 'invalid_input') error(404, (err as Error).message)
    throw err
  }
}) satisfies PageServerLoad

/** A click on Apply or Undo: the tool as the person; a refusal (its message says what to do) is shown. */
async function click(event: ModuleRequestEvent, action: 'apply' | 'undo', tool: string, attempted: string) {
  const { admin } = await member(event)
  if (!admin) error(403, msg.t('sc_err_apply_admin_only', await readerLocale(event)))
  const input = { id: event.params.id ?? '' }
  try {
    await pageActions().runAsPerson(event.locals.user!.id, tool, input)
    return { action, ok: true as const }
  } catch (err) {
    if (toolErrorCode(err) === null) throw err
    return fail(400, { action, ...pageHost().errorReport(err, { attempted, tool, input, plain: () => (err as Error).message }) })
  }
}

export const actions = {
  /** search_console.plan_apply: commits the change; the site deploys in the background. */
  apply: (event) => click(event, 'apply', 'search_console.plan_apply', 'Applying the change'),
  /** search_console.plan_undo: commits the reverse change; the site deploys in the background. */
  undo: (event) => click(event, 'undo', 'search_console.plan_undo', 'Undoing the change'),
} satisfies Actions
