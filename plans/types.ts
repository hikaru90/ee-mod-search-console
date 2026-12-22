import type { KeywordPlan } from '../keyword-plan/plan'
import type { Verdict } from './verdict'
import type { Metrics } from '../metrics'
import type { DayRange } from '../types'

/**
 * "Plan for a keyword" (the owner's goal, 2026-12-14): a person types a keyword on the SEO page and
 * the module does the rest by itself, as a stored job the background tick runs:
 *  1. reads the site when its last reading is missing or older than a week (status reading_site);
 *  2. the keyword plan (keyword-plan/plan.ts: Clef decides, code shapes, the LLM writes the wording);
 *  3. the finished change to the site's source (keyword-plan/site-edit.ts: the Website module's
 *     source tools find and read the files, the LLM writes exact edits, code checks and applies them);
 * then status ready. Apply (search_console.plan_apply, the person's click) commits the change to the
 * site's repo and the tick deploys it; Undo commits the reverse change. N days after the change went
 * live the tick compares the keyword's numbers before and after (no model).
 *
 * Statuses: queued → reading_site → planning → ready | failed; ready → applying (only while the
 * commit runs) → applied → applying → undone. Deploys are their own state (DeployState).
 *
 * Every timestamp inside the jsonb parts is an ISO string; the row's own columns are Dates.
 */

export const PLAN_STATUSES = ['queued', 'reading_site', 'planning', 'ready', 'failed', 'applying', 'applied', 'undone'] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]

/** Still on its way to a plan (the tick picks these up). */
export const PENDING_STATUSES: readonly PlanStatus[] = ['queued', 'reading_site', 'planning']

/** A site reading counts as fresh this long; older (or none) and the tick asks for a new one. */
export const SITE_FRESH_MS = 7 * 24 * 60 * 60 * 1000
/** A plan marked planning for longer than this was interrupted (its process ended). */
export const PLANNING_STALE_MS = 30 * 60 * 1000
/** A plan marked applying (its commit under way) for longer than this was interrupted. */
export const APPLYING_STALE_MS = 15 * 60 * 1000
/** A deploy marked running for longer than this was interrupted. */
export const DEPLOY_STALE_MS = 60 * 60 * 1000
/** Plans the tick works out per pass (each costs Clef decisions and two model calls). */
export const PLANS_PER_TICK = 2
/** Deploys the tick runs per pass (each takes minutes: the site is built). */
export const DEPLOYS_PER_TICK = 2
/** The re-check compares this many days before the change went live with the latest as many days. */
export const RECHECK_WINDOW_DAYS = 28
/** The re-check when the plan names no interval of its own. */
export const DEFAULT_RECHECK_DAYS = 28
/** The plan's own numbers: the last this many complete days (as search_console.keyword_plan's default). */
export const PLAN_RANGE_DAYS = 90

export type SiteChangeFile = { path: string; before: string; after: string }

/** The finished change to the site's source: exact files, as they are at `rev` and as they will be. */
export type SiteChange = {
  /** The Website app (service) that serves the site. */
  app: string
  repo: string
  branch: string
  /** The branch head the files were read at. */
  rev: string
  files: SiteChangeFile[]
  /** One line on what the change does (the model's words). */
  summary: string
  /** Parts of the plan the change does not carry out, each in a sentence (the model's words; e.g. a link from a page whose source is in a file not read). */
  notDone: string[]
}

/**
 * Why a plan has no change to apply (the plan is still useful as text):
 *  - not_worth_it: the plan proposes nothing;
 *  - no_page: a new page with no related page on the site to place it next to;
 *  - no_app: no Website app serves the property's host;
 *  - several_apps: more than one does (hosts given to two apps);
 *  - no_source: the page's title, heading and description occur in no file of the app's repo.
 */
export const CHANGE_GAPS = ['not_worth_it', 'no_page', 'no_app', 'several_apps', 'no_source'] as const
export type ChangeGap = { reason: (typeof CHANGE_GAPS)[number]; hosts: string[]; apps: string[] }

export const DEPLOY_STATES = ['queued', 'running', 'live', 'failed'] as const
export type DeployState = {
  state: (typeof DEPLOY_STATES)[number]
  queuedAt: string
  startedAt: string | null
  endedAt: string | null
  /** The commit website.app_deploy reported live. */
  commit: string | null
  /** Why the deploy failed (the Website module's words), and its refusal code when it was a refusal. */
  error: string | null
  code: string | null
}

/** A commit the module made through website.app_source_commit (Apply or Undo), and its deploy. */
export type Committed = {
  app: string
  repo: string
  branch: string
  parent: string
  commit: string
  url: string
  /** Who clicked (their member id). */
  by: string
  at: string
  deploy: DeployState
}

export type RecheckNumbers = { before: Metrics; after: Metrics }

/** The keyword's numbers before the change went live and since (numbers only, no model). */
export type Recheck = {
  at: string
  before: DayRange
  after: DayRange
  /** The keyword across all the site's pages. */
  keyword: RecheckNumbers
  /** The keyword on the page the plan improved (null for a new page: its address is the site's to give). */
  page: (RecheckNumbers & { url: string }) | null
}

export type KeywordPlanRecord = {
  id: string
  propertyId: string
  /** As typed (trimmed); the plan normalizes it (plan.keyword). */
  keyword: string
  status: PlanStatus
  /** The member who asked: the Clef and model calls are theirs, the tick acts as them. */
  requestedBy: string
  createdAt: Date
  updatedAt: Date
  /** When planning started / the plan ended (ready or failed). */
  startedAt: Date | null
  finishedAt: Date | null
  error: string | null
  plan: KeywordPlan | null
  verdict: Verdict | null
  change: SiteChange | null
  /** Set with a ready plan that has no change. */
  changeGap: ChangeGap | null
  applied: Committed | null
  undo: Committed | null
  /** When the re-check is due (set when the applied change went live). */
  recheckAt: Date | null
  recheck: Recheck | null
}

/** A plan without its heavy parts (the plan and the files): lists and the tick. */
export type PlanSummary = Omit<KeywordPlanRecord, 'plan' | 'change'> & { hasChange: boolean }

export type PlanPatch = Partial<
  Pick<KeywordPlanRecord, 'status' | 'startedAt' | 'finishedAt' | 'error' | 'plan' | 'verdict' | 'change' | 'changeGap' | 'applied' | 'undo' | 'recheckAt' | 'recheck'>
>

/**
 * The plans' storage. Postgres (plans/db-store.ts over migrations/0004_keyword_plans.sql) and in
 * memory (plans/memory-store.ts) share these semantics; plans/store-contract.ts is the spec both pass.
 */
export type PlanStore = {
  /** A new plan, queued. Fails loud on an unknown property. */
  create(input: { propertyId: string; keyword: string; requestedBy: string }, at: Date): Promise<KeywordPlanRecord>
  get(id: string): Promise<KeywordPlanRecord | null>
  /** The property's plans, newest first, at most `limit`. */
  list(propertyId: string, limit: number): Promise<PlanSummary[]>
  /** Plans in these statuses (every property), oldest first. */
  inStatus(statuses: readonly PlanStatus[]): Promise<PlanSummary[]>
  /**
   * Sets the fields given (and updatedAt). With `expect`, only while the plan is in one of those
   * statuses: null when it is not (another pass or click got there first). Fails loud on an unknown id.
   */
  update(id: string, patch: PlanPatch, at: Date, expect?: readonly PlanStatus[]): Promise<KeywordPlanRecord | null>
  /** Plans whose Apply or Undo deploy is queued or running, oldest first. */
  deploys(): Promise<PlanSummary[]>
  /** Marks the queued deploy of the commit (`applied` or `undo`) running; false when it is not queued (another pass took it). */
  claimDeploy(id: string, which: 'applied' | 'undo', at: Date): Promise<boolean>
  /** Applied plans with no re-check yet whose re-check is due at `at`, oldest first. */
  rechecksDue(at: Date): Promise<PlanSummary[]>
}
