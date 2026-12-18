import { randomUUID } from 'node:crypto'
import { readerLocale } from 'eigen-sdk/official'
import { searchConsoleMessages as msg } from './messages'
import { error, fail } from '@sveltejs/kit'
import { pageHost, toolErrorCode, toolErrorDetails, type PageErrorReport, type RegistryCall } from 'eigen-sdk/official'
import type { ModuleRequestEvent } from 'eigen-sdk/official/ui/types'

/**
 * What the SEO pages (/m/search-console and its /settings) share on the server: the signed-in member
 * as a registry caller, and running a search_console.* tool as them. Both pages are clients of the
 * tools only, so the CLI, MCP and the agent do exactly what they do.
 */

export type Engine = 'google' | 'bing'
export type Status = {
  google: { configured: boolean; missing: string[] }
  you: { connected: boolean; account: string | null } | null
  bing: { connected: boolean; connectedBy: string | null; connectedAt: string | null }
  properties: Array<{
    engine: Engine
    siteUrl: string
    account: string | null
    connected: boolean
    syncedFrom: string | null
    syncedThrough: string | null
    syncRequested: boolean
    lastSync: { status: 'running' | 'ok' | 'failed'; startedAt: string; finishedAt: string | null; error: string | null } | null
  }>
}
export type Property = Status['properties'][number]

export async function member(event: { request: Request; locals: ModuleRequestEvent['locals'] }): Promise<{ ctx: RegistryCall; admin: boolean }> {
  const { locals } = event
  if (!locals.user) error(401, msg.t('sc_err_sign_in', await readerLocale(event)))
  const m = await pageHost().member(locals.user.id)
  if (!m) error(403, msg.t('sc_err_members_only', await readerLocale(event)))
  return { ctx: { principal: { id: m.id, kind: 'human', roles: m.roles }, requestId: randomUUID() }, admin: m.admin }
}

export async function run<T>(ctx: RegistryCall, tool: string, input: Record<string, unknown>): Promise<T> {
  return (await pageHost().run(tool, input, ctx)) as T
}

/** The refusal's reason from its details (out_of_credit, spending_limit_reached, …), so a page can offer what to do; null without one. */
export function refusalReason(err: unknown): string | null {
  const reason = toolErrorDetails(err)?.reason
  return typeof reason === 'string' ? reason : null
}

const refused = (action: string, attempted: string, tool: string, input: Record<string, unknown>, err: Error) =>
  fail(400, { action, reason: refusalReason(err), ...pageHost().errorReport(err, { attempted, tool, input, plain: () => err.message }) })

type Done<T> = { ok: true; value: T } | { ok: false; failure: ReturnType<typeof refused> }

/** An action's tool call: a refusal (a kernel refusal, its message says what to do) is shown; anything else is a crash. */
export async function act<T>(action: string, attempted: string, tool: string, input: Record<string, unknown>, ctx: RegistryCall): Promise<Done<T>> {
  try {
    return { ok: true, value: await run<T>(ctx, tool, input) }
  } catch (err) {
    if (toolErrorCode(err) === null) throw err
    return { ok: false, failure: refused(action, attempted, tool, input, err as Error) }
  }
}

export const listingFailed = (attempted: string, tool: string, err: unknown): PageErrorReport =>
  pageHost().errorReport(err, { attempted, tool, input: {}, plain: (e) => (e instanceof Error ? e.message : String(e)) })

export const field = (form: FormData, name: string): string => {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}
