import { z } from 'zod'
import { toolErrorCode } from 'eigen-sdk/official'
import type { ChangeGap } from './types'

/**
 * The Website module's tools as the SEO module uses them (the contract between the two modules,
 * 2026-12-14): always through the kernel registry, as the person (their permission, their approval,
 * their name on the commit). This file holds the names, the parts of each answer the SEO module
 * reads (parsed, so a changed answer fails loud here and not somewhere later) and which app serves
 * a property's site.
 */

export const WEBSITE_TOOLS = {
  appList: 'website.app_list',
  appDeploy: 'website.app_deploy',
  sourceFind: 'website.app_source_find',
  sourceRead: 'website.app_source_read',
  sourceCommit: 'website.app_source_commit',
  sourceWriteCheck: 'website.app_source_write_check',
} as const

/** A registry call as the person the work is for (live.ts: ctx.registry.execute with their principal). */
export type CallTool = (tool: string, input: Record<string, unknown>) => Promise<unknown>

const sha = z.string().regex(/^[0-9a-f]{40}$/, 'a 40-hex commit')

export const appListOut = z.object({
  services: z.array(z.object({ name: z.string(), domains: z.array(z.string()), repo: z.string(), branch: z.string() })),
})
export const sourceFindOut = z.object({
  app: z.string(),
  repo: z.string(),
  branch: z.string(),
  rev: sha,
  files: z.array(z.object({ path: z.string(), matches: z.array(z.string()) })),
})
export const sourceReadOut = z.object({ app: z.string(), repo: z.string(), branch: z.string(), rev: sha, path: z.string(), content: z.string(), sha256: z.string() })
export const sourceCommitOut = z.object({ app: z.string(), repo: z.string(), branch: z.string(), parent: sha, commit: sha, url: z.string() })
export const writeCheckOut = z.object({ app: z.string(), repo: z.string(), branch: z.string(), canWrite: z.boolean(), reason: z.string().nullable(), fixUrl: z.string().nullable() })
export const deployOut = z.object({ name: z.string(), commit: z.string() })

/** A Website tool's answer, parsed: a shape the contract does not promise fails loud, naming the tool. */
export function answerOf<T>(tool: string, schema: z.ZodType<T>, out: unknown): T {
  const parsed = schema.safeParse(out)
  if (!parsed.success) throw new Error(`${tool} answered in a shape the SEO module does not know: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`)
  return parsed.data
}

/** The hosts a property is about: `sc-domain:k.de` → k.de and www.k.de; a URL-prefix property → its host. */
export function hostsOf(siteUrl: string): string[] {
  if (siteUrl.startsWith('sc-domain:')) {
    const host = siteUrl.slice('sc-domain:'.length).toLowerCase()
    return [host, `www.${host}`]
  }
  return [new URL(siteUrl).hostname.toLowerCase()]
}

export type SiteApp = { name: string; repo: string; branch: string }

/** The Website module is switched off: no app serves the site through it. */
async function appsOf(call: CallTool): Promise<unknown> {
  try {
    return await call(WEBSITE_TOOLS.appList, {})
  } catch (err) {
    const code = toolErrorCode(err)
    if (code === 'module_inactive' || code === 'module_switched_off') return { services: [] }
    throw err
  }
}

/** The Website app whose domains contain the property's host (exact); a gap when none or several do (or the Website module is off). */
export async function siteAppFor(call: CallTool, siteUrl: string): Promise<{ app: SiteApp; gap: null } | { app: null; gap: ChangeGap }> {
  const hosts = hostsOf(siteUrl)
  const { services } = answerOf(WEBSITE_TOOLS.appList, appListOut, await appsOf(call))
  const serving = services.filter((s) => s.domains.some((d) => hosts.includes(d.toLowerCase())))
  if (serving.length === 0) return { app: null, gap: { reason: 'no_app', hosts, apps: [] } }
  if (serving.length > 1) return { app: null, gap: { reason: 'several_apps', hosts, apps: serving.map((s) => s.name) } }
  const s = serving[0]!
  return { app: { name: s.name, repo: s.repo, branch: s.branch }, gap: null }
}
