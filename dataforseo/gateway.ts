import { createHash } from 'node:crypto'
import { toolRefusal } from 'eigen-sdk/official'
import { checkTasks, DataForSeoError, OK, type DataForSeoClient, type Envelope, type Request, type Sent } from './api'
import { currencyOf, limitOf, monthStart, spentOf, type DfsMode, type DfsStore } from './types'

/**
 * Every DataForSEO request goes through here (ported from company-modules/dataforseo/src/gateway.ts):
 *   1. the answer cache: a request with a `period` (the day, month or week it is for) is hashed with
 *      it; when dfs_raw holds that hash, the kept answer is used and nothing is paid;
 *   2. the spending guard, in the connection's mode and its money (own: USD as DataForSEO bills the
 *      company; managed: EUR as the credit is charged): nothing is sent while that mode's monthly limit
 *      is not set; a paid request is refused once this month's spend in that mode reached it (one
 *      request can pass it by its own cost);
 *   3. the request (the client sends it the mode's way), its `cost` and, managed, its `chargedEur`
 *      recorded in dfs_spend (an error answer's too), its answer in dfs_raw when every task succeeded.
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

/** An amount in a mode's money: `$0.12` (own), `€0.12` (managed). */
export const money = (amount: number, mode: DfsMode, digits = 2): string => `${mode === 'managed' ? '€' : '$'}${amount.toFixed(digits)}`

/** The refusal when no connection is stored. */
export const notConnected = () =>
  toolRefusal('not_configured', 'DataForSEO is not connected yet (SEO settings → DataForSEO, or search_console.dataforseo_use_managed / search_console.dataforseo_connect).')

/** The refusal when the mode's limit is not set (nothing is ever sent then). */
export const limitUnset = (mode: DfsMode) =>
  toolRefusal(
    'not_configured',
    `DataForSEO is not used until an admin sets a monthly spending limit (SEO settings → DataForSEO, or search_console.dataforseo_settings_set ${mode === 'managed' ? 'monthlyLimitEur' : 'monthlyLimitUsd'}).`,
    { reason: 'spending_limit_unset' },
  )

export function createDfsGateway(deps: { client: DataForSeoClient; store: DfsStore; now: () => Date }): DfsGateway {
  const { client, store } = deps
  return {
    async call(c) {
      const hash = c.period === undefined ? null : requestHash(c)
      if (hash !== null) {
        const cached = await store.rawGet(hash)
        if (cached !== null) return cached as Envelope
      }
      const connection = await store.connection()
      if (!connection) throw notConnected()
      const mode = connection.mode
      const limit = limitOf(await store.settings(), mode)
      if (limit === null) throw limitUnset(mode)
      if (c.paid) {
        const spent = spentOf(await store.spendSince(monthStart(deps.now())), mode)
        if (spent >= limit) {
          throw toolRefusal(
            'permission_denied',
            `This month's DataForSEO spend is ${money(spent, mode, 4)}, at or over the monthly limit of ${money(limit, mode)}. Nothing more is sent until next month or until an admin raises the limit.`,
            { reason: 'spending_limit_reached', mode, currency: currencyOf(mode), spent, limit },
          )
        }
      }
      let sent: Sent
      try {
        sent = await client.send(c.endpoint, c.request)
      } catch (err) {
        // A failed answer that cost something is still recorded (managed: what the credit was charged).
        if (err instanceof DataForSeoError && err.charge) {
          await store.record({ hash: null, endpoint: c.endpoint, response: err.envelope ?? { error: err.message }, ...err.charge, at: deps.now() })
        }
        throw err
      }
      const { envelope, costUsd, chargedEur } = sent
      try {
        checkTasks(c.endpoint, envelope, c.okTaskCodes ?? [OK])
      } catch (err) {
        await store.record({ hash: null, endpoint: c.endpoint, response: envelope, costUsd, chargedEur, at: deps.now() })
        throw err
      }
      await store.record({ hash, endpoint: c.endpoint, response: envelope, costUsd, chargedEur, at: deps.now() })
      return envelope
    },
  }
}
