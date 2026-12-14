import { randomUUID } from 'node:crypto'
import type { KeywordPlanRecord, PlanPatch, PlanStatus, PlanStore, PlanSummary } from './types'

/** The PlanStore in memory (specs); same semantics as plans/db-store.ts (plans/store-contract.ts). */
export class InMemoryPlanStore implements PlanStore {
  private rows = new Map<string, KeywordPlanRecord>()

  constructor(private readonly knownProperty: (id: string) => boolean = () => true) {}

  private must(id: string): KeywordPlanRecord {
    const r = this.rows.get(id)
    if (!r) throw new Error(`search-console: no keyword plan ${id}`)
    return r
  }

  private summary(r: KeywordPlanRecord): PlanSummary {
    const { plan: _plan, change, ...rest } = structuredClone(r)
    return { ...rest, hasChange: change !== null }
  }

  private all(): KeywordPlanRecord[] {
    return [...this.rows.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
  }

  async create(input: { propertyId: string; keyword: string; requestedBy: string }, at: Date) {
    if (!this.knownProperty(input.propertyId)) throw new Error(`search-console: no property ${input.propertyId}`)
    const r: KeywordPlanRecord = {
      id: randomUUID(),
      ...input,
      status: 'queued',
      createdAt: at,
      updatedAt: at,
      startedAt: null,
      finishedAt: null,
      error: null,
      plan: null,
      verdict: null,
      change: null,
      changeGap: null,
      applied: null,
      undo: null,
      recheckAt: null,
      recheck: null,
    }
    this.rows.set(r.id, r)
    return structuredClone(r)
  }

  async get(id: string) {
    const r = this.rows.get(id)
    return r ? structuredClone(r) : null
  }

  async list(propertyId: string, limit: number) {
    return this.all()
      .filter((r) => r.propertyId === propertyId)
      .reverse()
      .slice(0, limit)
      .map((r) => this.summary(r))
  }

  async inStatus(statuses: readonly PlanStatus[]) {
    return this.all()
      .filter((r) => statuses.includes(r.status))
      .map((r) => this.summary(r))
  }

  async update(id: string, patch: PlanPatch, at: Date, expect?: readonly PlanStatus[]) {
    const r = this.must(id)
    if (expect && !expect.includes(r.status)) return null
    const next = { ...r, ...structuredClone(patch), updatedAt: at }
    this.rows.set(id, next)
    return structuredClone(next)
  }

  async deploys() {
    const open = (c: KeywordPlanRecord['applied']) => c !== null && (c.deploy.state === 'queued' || c.deploy.state === 'running')
    return this.all()
      .filter((r) => open(r.applied) || open(r.undo))
      .map((r) => this.summary(r))
  }

  async claimDeploy(id: string, which: 'applied' | 'undo', at: Date) {
    const r = this.must(id)
    const c = r[which]
    if (!c || c.deploy.state !== 'queued') return false
    this.rows.set(id, { ...r, [which]: { ...c, deploy: { ...c.deploy, state: 'running', startedAt: at.toISOString() } }, updatedAt: at })
    return true
  }

  async rechecksDue(at: Date) {
    return this.all()
      .filter((r) => r.status === 'applied' && r.recheck === null && r.recheckAt !== null && r.recheckAt.getTime() <= at.getTime())
      .map((r) => this.summary(r))
  }
}
