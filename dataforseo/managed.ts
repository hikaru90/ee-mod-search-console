import { hostedDataForSeoRefusalOf, toolRefusal, type AnyToolErrorCode, type HostedDataForSeo, type HostedDataForSeoCode } from 'eigen-sdk/official'
import { assertV3, readEnvelope, type Charge, type DataForSeoClient } from './api'
import { notConnected } from './gateway'
import type { DfsOwnConnection, DfsStore } from './types'

/**
 * eigenEnterprise's DataForSEO account (mode `managed`, decision S8, plan/phase-seo-modules.md §3.3):
 * requests go through the host's `hostedDataForSeoOf(ctx).send` to eigenEnterprise Cloud, which holds
 * the one DataForSEO login, passes only its allowed paths on and charges the company's prepaid credit at
 * DataForSEO's price + the AI markup. The answer's `envelope` is DataForSEO's own, read by the same
 * `readEnvelope` as the company's own account; its `chargedEur` is recorded per request.
 *
 * The Cloud's refusals become the module's tool refusals with the Cloud's code as `details.reason`
 * (out_of_credit → the Keywords tab offers "Buy credit"); a Cloud that cannot be reached or answers out of
 * contract stays a plain error (fail loud).
 */

/** Which tool problem code each refusal of the Cloud is. */
const REFUSAL_CODE: Record<HostedDataForSeoCode, AnyToolErrorCode> = {
  not_hosted: 'not_configured',
  unauthorized: 'not_configured',
  not_configured: 'not_configured',
  no_rate: 'not_configured',
  upstream: 'not_configured',
  bad_request: 'invalid_input',
  path_not_allowed: 'invalid_input',
  not_included: 'permission_denied',
  out_of_credit: 'permission_denied',
  payment_due: 'permission_denied',
}

/** The Cloud's refusal (from `send`, or an `available()` that is not ok) as the module's tool refusal: its sentence, `details.reason` = the Cloud's code. */
export const refusalOf = (r: { code: HostedDataForSeoCode; reason: string }): Error => toolRefusal(REFUSAL_CODE[r.code], r.reason, { reason: r.code, managed: true })

/** A refusal `send` threw as the module's tool refusal; null for any other error. */
export function managedRefusal(err: unknown): Error | null {
  const r = hostedDataForSeoRefusalOf(err)
  return r ? refusalOf(r) : null
}

/** The managed client: one request through the Cloud; the same envelope checks as the company's own account. */
export function createManagedClient(hosted: () => HostedDataForSeo): DataForSeoClient {
  return {
    async send(endpoint, req) {
      assertV3(endpoint, req)
      let answer
      try {
        answer = await hosted().send(req.body === undefined ? { method: req.method, path: req.path } : { method: req.method, path: req.path, body: req.body })
      } catch (err) {
        throw managedRefusal(err) ?? err
      }
      const charge: Charge = { costUsd: answer.costUsd, chargedEur: answer.chargedEur }
      const envelope = readEnvelope(endpoint, answer.status, answer.envelope, () => charge, charge)
      return { envelope, ...charge }
    },
  }
}

/**
 * The one client the gateway and the jobs use: each request goes the way the stored connection says,
 * the company's own login or eigenEnterprise's account. No connection: an explicit refusal.
 */
export function createModeClient(d: {
  store: Pick<DfsStore, 'connection'>
  own: (c: DfsOwnConnection) => DataForSeoClient
  managed: () => DataForSeoClient
}): DataForSeoClient {
  return {
    async send(endpoint, req) {
      const c = await d.store.connection()
      if (!c) throw notConnected()
      return (c.mode === 'managed' ? d.managed() : d.own(c)).send(endpoint, req)
    },
  }
}
