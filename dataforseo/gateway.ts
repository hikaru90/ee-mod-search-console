import { createHash } from 'node:crypto'
import { toolRefusal } from 'eigen-sdk/official'
import { checkTasks, DataForSeoError, OK, type DataForSeoClient, type Envelope, type Request } from './api'
import { monthStart, type DfsStore } from './types'

/**
 * Every DataForSEO request goes through here (ported from company-modules/dataforseo/src/gateway.ts):
 *   1. the answer cache: a request with a `period` (the day, month or week it is for) is hashed with
 *      it; when dfs_raw holds that hash, the kept answer is used and nothing is paid;
 *   2. the spending guard: nothing is sent while no monthly limit is set; a paid request is refused
 *      once this month's recorded spend reached the limit (one request can pass it by its own cost);
 *   3. the request, its `cost` recorded in dfs_spend (an error answer's cost too), its answer in
 *      dfs_raw when every task succeeded.
 * tasks_ready and task_get are free: not refused at the limit, so tasks already paid for are collected.
 */

export type Call = {
  /** A name for spend lines: `serp.google.organic.task_post`. */
  endpoint: string
  request: Request
  /** Costs money (task_post, live endpoints). */
  paid: boolean
  /** The day / month / week this request is for; with it the answer is cached by hash. */
  period?: string
  /** Task codes that count as success (default 20000). */
  okTaskCodes?: readonly number[]
}

export type DfsGateway = { call(c: Call): Promise<Envelope> }

export function requestHash(c: Pick<Call, 'request' | 'period'>): string {
  return createHash('sha256')
    .update(JSON.stringify([c.request.method, c.request.path, c.request.body ?? null, c.period ?? null]))
    .digest('hex')
}

/** The refusal when no limit is set (nothing is ever sent then). */
export const limitUnset = () =>
  toolRefusal('not_configured', 'DataForSEO is not used until an admin sets a monthly spending limit (SEO settings → DataForSEO, or search_console.dataforseo_settings_set monthlyLimitUsd).', {
    reason: 'spending_limit_unset',
  })

export function createDfsGateway(deps: { client: DataForSeoClient; store: DfsStore; now: () => Date }): DfsGateway {
  const { client, store } = deps
  return {
    async call(c) {
      const hash = c.period === undefined ? null : requestHash(c)
      if (hash !== null) {
        const cached = await store.rawGet(hash)
        if (cached !== null) return cached as Envelope
      }
      const settings = await store.settings()
      if (settings.monthlyLimitUsd === null) throw limitUnset()
      if (c.paid) {
        const spent = await store.spendSince(monthStart(deps.now()))
        if (spent >= settings.monthlyLimitUsd) {
          throw toolRefusal(
            'permission_denied',
            `This month's DataForSEO spend is $${spent.toFixed(4)}, at or over the monthly limit of $${settings.monthlyLimitUsd.toFixed(2)}. Nothing more is sent until next month or until an admin raises the limit.`,
            { reason: 'spending_limit_reached', spentUsd: spent, limitUsd: settings.monthlyLimitUsd },
          )
        }
      }
      let envelope: Envelope
      try {
        envelope = await client.send(c.endpoint, c.request)
      } catch (err) {
        if (err instanceof DataForSeoError && err.envelope) {
          await store.record({ hash: null, endpoint: c.endpoint, response: err.envelope, costUsd: err.envelope.cost, at: deps.now() })
        }
        throw err
      }
      try {
        checkTasks(c.endpoint, envelope, c.okTaskCodes ?? [OK])
      } catch (err) {
        await store.record({ hash: null, endpoint: c.endpoint, response: envelope, costUsd: envelope.cost, at: deps.now() })
        throw err
      }
      await store.record({ hash, endpoint: c.endpoint, response: envelope, costUsd: envelope.cost, at: deps.now() })
      return envelope
    },
  }
}
