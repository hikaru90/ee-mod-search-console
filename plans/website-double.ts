import { createHash } from 'node:crypto'
import { TestToolError } from 'eigen-sdk/official/test-kernel'
import type { ToolContext } from 'eigen-sdk/official'

/**
 * The Website module's tools as the specs fake them, exactly as the contract between the two modules
 * specifies them (website.app_list, app_source_find / _read / _commit / _write_check, app_deploy):
 * one app with a repo of files at a head revision. Every call is recorded with who made it.
 * Refusals are KernelErrors with the contract's codes (conflict, not_configured, approval_required…).
 */

export type WebsiteCall = { tool: string; input: Record<string, unknown>; by: string }

const hex = (n: number) => n.toString(16).padStart(40, '0')

export class WebsiteDouble {
  readonly calls: WebsiteCall[] = []
  files = new Map<string, string>()
  private revN = 1
  apps: Array<{ name: string; domains: string[]; repo: string; branch: string }> = []
  /** The next call of a tool refuses with this (once). */
  refuseNext = new Map<string, { code: string; message: string; details?: Record<string, unknown> }>()
  canWrite: { canWrite: boolean; reason: string | null; fixUrl: string | null } = { canWrite: true, reason: null, fixUrl: null }
  deployed: string[] = []

  constructor(init: { files?: Record<string, string>; apps?: WebsiteDouble['apps'] } = {}) {
    for (const [p, c] of Object.entries(init.files ?? {})) this.files.set(p, c)
    this.apps = init.apps ?? [{ name: 'site', domains: ['k.de', 'www.k.de'], repo: 'k/site', branch: 'main' }]
  }

  get rev(): string {
    return hex(this.revN)
  }

  /** Someone else pushed to the branch: the file changes, the head moves. */
  push(path: string, content: string): void {
    this.files.set(path, content)
    this.revN++
  }

  private app(name: unknown) {
    const a = this.apps.find((x) => x.name === name)
    if (!a) throw new TestToolError('data_not_found', `There is no app called ${String(name)}.`)
    return a
  }

  call = async (tool: string, input: Record<string, unknown>, ctx: ToolContext): Promise<unknown> => {
    this.calls.push({ tool, input, by: ctx.principal.id })
    const refusal = this.refuseNext.get(tool)
    if (refusal) {
      this.refuseNext.delete(tool)
      throw new TestToolError(refusal.code, refusal.message, refusal.details)
    }
    switch (tool) {
      case 'website.app_list':
        return { managed: true, services: this.apps.map((a) => ({ ...a, kind: 'web', status: 'healthy', lastDeploy: null })) }
      case 'website.app_source_find': {
        const a = this.app(input.app)
        const texts = input.texts as string[]
        if (!Array.isArray(texts) || texts.length < 1 || texts.length > 10 || texts.some((t) => t.length < 3 || t.length > 300))
          throw new TestToolError('invalid_input', 'texts: 1–10 items, each 3–300 characters')
        const files = [...this.files]
          .map(([path, content]) => ({ path, matches: texts.filter((t) => content.includes(t)) }))
          .filter((f) => f.matches.length > 0)
          .sort((x, y) => y.matches.length - x.matches.length || (x.path < y.path ? -1 : 1))
          .slice(0, 20)
        return { app: a.name, repo: a.repo, branch: a.branch, rev: this.rev, files }
      }
      case 'website.app_source_read': {
        const a = this.app(input.app)
        const content = this.files.get(String(input.path))
        if (content === undefined) throw new TestToolError('data_not_found', `${String(input.path)} is not in ${a.repo}.`)
        return { app: a.name, repo: a.repo, branch: a.branch, rev: this.rev, path: input.path, content, sha256: createHash('sha256').update(content).digest('hex') }
      }
      case 'website.app_source_commit': {
        const a = this.app(input.app)
        const changes = input.changes as Array<{ path: string; before: string | null; after: string }>
        for (const c of changes) {
          const now = this.files.get(c.path) ?? null
          if (now !== c.before) throw new TestToolError('conflict', `${c.path} changed on ${a.branch} since it was read; nothing was written.`)
        }
        if (!this.canWrite.canWrite) throw new TestToolError('not_configured', `Turn on 'Allow write access' for the deploy key at https://github.com/${a.repo}/settings/keys`)
        const parent = this.rev
        for (const c of changes) this.files.set(c.path, c.after)
        this.revN++
        return { app: a.name, repo: a.repo, branch: a.branch, parent, commit: this.rev, url: `https://github.com/${a.repo}/commit/${this.rev}` }
      }
      case 'website.app_source_write_check': {
        const a = this.app(input.app)
        return { app: a.name, repo: a.repo, branch: a.branch, ...this.canWrite }
      }
      case 'website.app_deploy': {
        const a = this.app(input.name)
        this.deployed.push(this.rev)
        return { name: a.name, repo: a.repo, branch: a.branch, kind: 'web', commit: this.rev, url: `https://${a.domains[0]}`, state: 'healthy', contractSource: 'repo', addresses: [] }
      }
      default:
        throw new Error(`the website double has no tool ${tool}`)
    }
  }

  /** The calls of one tool. */
  of(tool: string): WebsiteCall[] {
    return this.calls.filter((c) => c.tool === tool)
  }
}
