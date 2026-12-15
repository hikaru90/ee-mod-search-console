/**
 * The DataForSEO v3 API (https://docs.dataforseo.com/v3/). This file is the company's own account: HTTP
 * Basic auth with its API login and password (app.dataforseo.com → API Access; not the account password).
 * eigenEnterprise's account (managed, dataforseo/managed.ts) answers through the Cloud with the same
 * envelope, read by the same `readEnvelope`. Every answer is the v3 envelope `{status_code, status_message, cost, tasks: [{id, status_code, …,
 * result}]}`; anything but status_code 20000 (or a task code the caller expects, like 20100 "Task
 * Created." for task_post) is an explicit error. Ported from company-modules/dataforseo/src/api.ts.
 */

export const API_BASE = 'https://api.dataforseo.com'
export const OK = 20000
export const TASK_CREATED = 20100

export type Task = {
  id: string
  status_code: number
  status_message: string
  cost: number
  data: Record<string, unknown> | null
  result: unknown[] | null
}

export type Envelope = { status_code: number; status_message: string; cost: number; tasks: Task[] }

export type Credentials = { login: string; password: string }

/** What one answered request cost: DataForSEO's price (USD) and, managed, what the credit was charged (EUR; null own). */
export type Charge = { costUsd: number; chargedEur: number | null }

export class DataForSeoError extends Error {
  readonly endpoint: string
  readonly statusCode: number | null
  /** DataForSEO refused the login and password (HTTP 401, or a 401xx status code). */
  readonly auth: boolean
  /** The envelope DataForSEO sent, when there was one. */
  readonly envelope: Envelope | null
  /** What this failed answer cost (recorded in dfs_spend all the same); null when nothing was paid. */
  readonly charge: Charge | null
  constructor(endpoint: string, message: string, opts: { statusCode: number | null; auth: boolean; envelope: Envelope | null; charge: Charge | null }) {
    super(`DataForSEO ${endpoint}: ${message}`)
    this.name = 'DataForSeoError'
    this.endpoint = endpoint
    this.statusCode = opts.statusCode
    this.auth = opts.auth
    this.envelope = opts.envelope
    this.charge = opts.charge
  }
}

export type Request = { method: 'GET' | 'POST'; path: string; body?: unknown }

/** An answer with status_code 20000 and what it cost. */
export type Sent = { envelope: Envelope } & Charge

/** One interface for both modes (own login, eigenEnterprise's account): the gateway and the jobs never branch on the mode. */
export type DataForSeoClient = { send(endpoint: string, req: Request): Promise<Sent> }

function isEnvelope(v: unknown): v is Envelope {
  if (v === null || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return typeof e.status_code === 'number' && typeof e.status_message === 'string' && typeof e.cost === 'number'
}

/** 40100–40199: DataForSEO's "not authorized" family (docs, appendix/errors). */
const authCode = (code: number): boolean => code >= 40100 && code < 40200

/** Refuses anything but a v3 path before it is sent. */
export function assertV3(endpoint: string, req: Request): void {
  if (!req.path.startsWith('/v3/')) throw new Error(`DataForSEO ${endpoint}: path ${req.path} is not a v3 path`)
}

/**
 * DataForSEO's answer as it came (`httpStatus`, the parsed body): the envelope when its status_code is
 * 20000, otherwise a DataForSeoError carrying the envelope and what the answer cost: `charge(envelope)`
 * for an answer with an envelope, `unpaid` for one without (null: nothing is known to be paid; managed
 * passes the Cloud's charge, since the credit was charged whatever came back).
 */
export function readEnvelope(endpoint: string, httpStatus: number, parsed: unknown, charge: (env: Envelope) => Charge, unpaid: Charge | null): Envelope {
  if (!isEnvelope(parsed)) {
    throw new DataForSeoError(endpoint, `HTTP ${httpStatus} with an answer that is not a v3 envelope`, { statusCode: null, auth: httpStatus === 401, envelope: null, charge: unpaid })
  }
  if (parsed.status_code !== OK) {
    throw new DataForSeoError(endpoint, `status ${parsed.status_code} ${parsed.status_message}`, {
      statusCode: parsed.status_code,
      auth: httpStatus === 401 || authCode(parsed.status_code),
      envelope: parsed,
      charge: charge(parsed),
    })
  }
  if (!Array.isArray(parsed.tasks)) throw new DataForSeoError(endpoint, 'the answer has no tasks array', { statusCode: parsed.status_code, auth: false, envelope: parsed, charge: charge(parsed) })
  return parsed
}

/** The company's own account: sends one request; returns the envelope only when its status_code is 20000. */
export function createDataForSeoClient(credentials: () => Promise<Credentials> | Credentials, fetchImpl: typeof fetch): DataForSeoClient {
  const own = (env: Envelope): Charge => ({ costUsd: env.cost, chargedEur: null })
  return {
    async send(endpoint, req) {
      assertV3(endpoint, req)
      const { login, password } = await credentials()
      const headers: Record<string, string> = { Authorization: `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}` }
      const init: RequestInit = { method: req.method, headers }
      if (req.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(req.body)
      }
      const res = await fetchImpl(`${API_BASE}${req.path}`, init)
      const text = await res.text()
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new DataForSeoError(endpoint, `HTTP ${res.status} with an answer that is not JSON`, { statusCode: null, auth: res.status === 401, envelope: null, charge: null })
      }
      const envelope = readEnvelope(endpoint, res.status, parsed, own, null)
      return { envelope, ...own(envelope) }
    },
  }
}

/** Every task must have one of `ok` codes; otherwise an error naming each failed task. */
export function checkTasks(endpoint: string, envelope: Envelope, ok: readonly number[]): void {
  const bad = envelope.tasks.filter((t) => !ok.includes(t.status_code))
  if (bad.length > 0) {
    const what = bad.map((t) => `${t.status_code} ${t.status_message}`).join('; ')
    throw new DataForSeoError(endpoint, `${bad.length} of ${envelope.tasks.length} tasks failed: ${what}`, {
      statusCode: bad[0]!.status_code,
      auth: authCode(bad[0]!.status_code),
      envelope,
      // The gateway records the answer's charge itself (it holds the Sent).
      charge: null,
    })
  }
}

/** The first task's first result (most live endpoints answer one), or null. */
export const firstResult = (env: Pick<Envelope, 'tasks'>): Record<string, unknown> | null =>
  (env.tasks[0]?.result?.[0] as Record<string, unknown> | undefined) ?? null

/**
 * The account behind a login and password: GET /v3/appendix/user_data (free). Its balance is
 * `result[0].money.balance` (USD). Used by search_console.dataforseo_connect to check the login first;
 * never sent in managed mode (that balance is eigenEnterprise's, and the Cloud refuses the path).
 */
export async function accountOf(client: DataForSeoClient): Promise<{ login: string | null; balanceUsd: number | null }> {
  const { envelope: env } = await client.send('appendix.user_data', { method: 'GET', path: '/v3/appendix/user_data' })
  checkTasks('appendix.user_data', env, [OK])
  const r = firstResult(env)
  const money = (r?.money ?? null) as { balance?: unknown } | null
  return { login: typeof r?.login === 'string' ? r.login : null, balanceUsd: typeof money?.balance === 'number' ? money.balance : null }
}
