/**
 * The DataForSEO v3 API (https://docs.dataforseo.com/v3/), on the company's own account: HTTP Basic
 * auth with its API login and password (app.dataforseo.com → API Access; not the account password).
 * Every answer is the v3 envelope `{status_code, status_message, cost, tasks: [{id, status_code, …,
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

export class DataForSeoError extends Error {
  readonly endpoint: string
  readonly statusCode: number | null
  /** DataForSEO refused the login and password (HTTP 401, or a 401xx status code). */
  readonly auth: boolean
  /** The envelope DataForSEO sent, when there was one (its cost is still recorded). */
  readonly envelope: Envelope | null
  constructor(endpoint: string, message: string, opts: { statusCode: number | null; auth: boolean; envelope: Envelope | null }) {
    super(`DataForSEO ${endpoint}: ${message}`)
    this.name = 'DataForSeoError'
    this.endpoint = endpoint
    this.statusCode = opts.statusCode
    this.auth = opts.auth
    this.envelope = opts.envelope
  }
}

export type Request = { method: 'GET' | 'POST'; path: string; body?: unknown }

export type DataForSeoClient = { send(endpoint: string, req: Request): Promise<Envelope> }

function isEnvelope(v: unknown): v is Envelope {
  if (v === null || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return typeof e.status_code === 'number' && typeof e.status_message === 'string' && typeof e.cost === 'number'
}

/** 40100–40199: DataForSEO's "not authorized" family (docs, appendix/errors). */
const authCode = (code: number): boolean => code >= 40100 && code < 40200

/** Sends one request; returns the envelope only when its status_code is 20000. */
export function createDataForSeoClient(credentials: () => Promise<Credentials> | Credentials, fetchImpl: typeof fetch): DataForSeoClient {
  return {
    async send(endpoint, req) {
      if (!req.path.startsWith('/v3/')) throw new Error(`DataForSEO ${endpoint}: path ${req.path} is not a v3 path`)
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
        throw new DataForSeoError(endpoint, `HTTP ${res.status} with an answer that is not JSON`, { statusCode: null, auth: res.status === 401, envelope: null })
      }
      if (!isEnvelope(parsed)) {
        throw new DataForSeoError(endpoint, `HTTP ${res.status} with an answer that is not a v3 envelope`, { statusCode: null, auth: res.status === 401, envelope: null })
      }
      if (parsed.status_code !== OK) {
        throw new DataForSeoError(endpoint, `status ${parsed.status_code} ${parsed.status_message}`, {
          statusCode: parsed.status_code,
          auth: res.status === 401 || authCode(parsed.status_code),
          envelope: parsed,
        })
      }
      if (!Array.isArray(parsed.tasks)) throw new DataForSeoError(endpoint, 'the answer has no tasks array', { statusCode: parsed.status_code, auth: false, envelope: parsed })
      return parsed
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
    })
  }
}

/** The first task's first result (most live endpoints answer one), or null. */
export const firstResult = (env: Pick<Envelope, 'tasks'>): Record<string, unknown> | null =>
  (env.tasks[0]?.result?.[0] as Record<string, unknown> | undefined) ?? null

/**
 * The account behind a login and password: GET /v3/appendix/user_data (free). Its balance is
 * `result[0].money.balance` (USD). Used by search_console.dataforseo_connect to check the login first.
 */
export async function accountOf(client: DataForSeoClient): Promise<{ login: string | null; balanceUsd: number | null }> {
  const env = await client.send('appendix.user_data', { method: 'GET', path: '/v3/appendix/user_data' })
  checkTasks('appendix.user_data', env, [OK])
  const r = firstResult(env)
  const money = (r?.money ?? null) as { balance?: unknown } | null
  return { login: typeof r?.login === 'string' ? r.login : null, balanceUsd: typeof money?.balance === 'number' ? money.balance : null }
}
