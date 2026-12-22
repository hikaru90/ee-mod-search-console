import type { Locale } from 'eigen-sdk/official'
import { positionBand, type KeywordMove, type Lever, type NotWorthIt, type PositionBand } from '../keyword-plan/levers'
import type { KeywordPlan } from '../keyword-plan/plan'
import { planMessages, type PlanMessageKey } from './messages'
import { DEFAULT_RECHECK_DAYS } from './types'

/**
 * The plan's verdict and outlook (the owner, 2026-12-14: "when I input a keyword, what is the
 * outcome?"): the plan's structured fields → one plain sentence on where the site stands and what the
 * change does, and an honest outlook by how far back the page is. No model: the facts are the plan's
 * (Clef decided, code shaped), the sentences are message templates (plans/messages.ts, de + en).
 *
 * Honesty (research 2026-12-14): from page 3 and beyond, changes on the page alone rarely bring it
 * into the top 10 — that takes links and mentions from other websites; the outlook says so instead of
 * promising rankings.
 */

export type Verdict = {
  keyword: string
  move: KeywordMove
  reason: NotWorthIt | null
  levers: Lever[]
  /** The page Google shows most for the keyword (most impressions), and where; null when it shows none of ours. */
  shown: { url: string; position: number | null; clicks: number; impressions: number } | null
  /** The page that should rank (improve_page / add_section); null for a new page or nothing to do. */
  target: string | null
  /** new_page: the page it sits under and its title. */
  newPage: { parent: string | null; title: string | null } | null
  /** How far back the site stands for the keyword (the shown page's band). */
  outlookBand: PositionBand
  /** Pages that get a link to the target. */
  links: number
  recheckAfterDays: number
}

export function verdictOf(plan: KeywordPlan): Verdict {
  const shownPage = [...plan.pages]
    .filter((p) => p.keyword !== null && p.keyword.impressions > 0)
    .sort((a, b) => b.keyword!.impressions - a.keyword!.impressions || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))[0]
  const shown = shownPage ? { url: shownPage.url, position: shownPage.keyword!.position, clicks: shownPage.keyword!.clicks, impressions: shownPage.keyword!.impressions } : null
  return {
    keyword: plan.keyword,
    move: plan.move,
    reason: plan.reason,
    levers: plan.levers,
    shown,
    target: plan.move === 'improve_page' || plan.move === 'add_section' || plan.reason === 'already_top' ? (plan.target?.url ?? null) : null,
    newPage: plan.move === 'new_page' ? { parent: plan.parent?.url ?? null, title: plan.written?.newPage?.title ?? null } : null,
    outlookBand: positionBand(shownPage?.keyword ?? null),
    links: plan.linkFrom.length,
    recheckAfterDays: plan.recheckAfterDays ?? DEFAULT_RECHECK_DAYS,
  }
}

/** A page as a person reads it: its path (the site is known). */
export function pagePath(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}` || '/'
  } catch {
    return url
  }
}

export type VerdictText = { verdict: string; outlook: string }

/** The verdict and outlook in one language. */
export function verdictText(v: Verdict, locale: Locale): VerdictText {
  const t = (key: PlanMessageKey, params?: Record<string, string | number>) => planMessages.t(key, locale, params)
  const pos = (p: number | null) => (p === null ? '–' : new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(p))
  const list = (items: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(items)
  const keyword = v.keyword

  if (v.move === 'not_worth_it') {
    return v.reason === 'already_top'
      ? { verdict: t('plan_verdict_already_top', { keyword, page: pagePath(v.target ?? v.shown?.url ?? '') }), outlook: t('plan_outlook_nothing_top') }
      : { verdict: t('plan_verdict_other_website', { keyword }), outlook: t('plan_outlook_nothing_other') }
  }

  const actions: string[] = []
  if (v.levers.includes('title')) actions.push(t('plan_action_title'))
  if (v.levers.includes('content') && v.move !== 'new_page') actions.push(t(v.move === 'add_section' ? 'plan_action_section' : 'plan_action_content'))
  if (v.levers.includes('internal_links') && v.links > 0) actions.push(v.links === 1 ? t('plan_action_link') : t('plan_action_links', { n: v.links }))
  if (v.levers.includes('consolidate')) actions.push(t('plan_action_consolidate'))

  let verdict: string
  if (v.move === 'new_page') {
    const where = v.newPage?.parent ? t('plan_new_page_under', { parent: pagePath(v.newPage.parent) }) : t('plan_new_page_alone')
    const page = v.newPage?.title ? t('plan_new_page_titled', { title: v.newPage.title, where }) : where
    const what = v.links === 0 ? page : v.links === 1 ? t('plan_new_page_with_link', { page }) : t('plan_new_page_with_links', { page, n: v.links })
    verdict = v.shown
      ? t('plan_verdict_new_page_shown', { keyword, shown: pagePath(v.shown.url), position: pos(v.shown.position), what })
      : t('plan_verdict_new_page_none', { keyword, what })
  } else {
    const target = pagePath(v.target ?? '')
    const what = list(actions)
    if (!v.shown) verdict = t('plan_verdict_none', { keyword, target, what })
    else if (v.shown.url === v.target) verdict = t('plan_verdict_same', { keyword, target, position: pos(v.shown.position), what })
    else verdict = t('plan_verdict_other', { keyword, shown: pagePath(v.shown.url), position: pos(v.shown.position), target, what })
  }

  const days = v.recheckAfterDays
  const outlook =
    v.outlookBand === 'top3'
      ? t('plan_outlook_top3', { days })
      : v.outlookBand === 'page1'
        ? t('plan_outlook_page1', { days })
        : v.outlookBand === 'page2'
          ? t('plan_outlook_page2', { days })
          : v.outlookBand === 'deep'
            ? t('plan_outlook_deep', { position: pos(v.shown?.position ?? null), days })
            : t('plan_outlook_absent', { days })
  return { verdict, outlook }
}
