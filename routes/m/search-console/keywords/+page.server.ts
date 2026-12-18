import { error, redirect } from '@sveltejs/kit'
import { readerLocale } from 'eigen-sdk/official'
import { searchConsoleMessages as msg } from '../../../../messages'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import type { PageErrorReport } from 'eigen-sdk/official'
import type { DfsPrices, DfsStatus, GeoQuestionItem, KeywordItem, ResearchItem } from '../../../../dataforseo/tools'
import { act, field, listingFailed, member, run, type Status } from '../../../../page-server'
import { SEARCH_CONSOLE_PAGE } from '../../../../types'

/**
 * /m/search-console/keywords (SEO → Keywords): keyword research on DataForSEO (the company's own login, or
 * eigenEnterprise's data account billed from the credit) and the decision which keywords to rank for. Every
 * paid button shows its estimate first (admins: search_console.dataforseo_prices, in the mode's money). Find keywords (search_console.keyword_research), see
 * each one's monthly searches, difficulty, cost per click and what Search Console already reports for it,
 * mark them Target / Dismiss (search_console.keywords_decide), add targets by name
 * (search_console.keywords_add), plan a site change for a target (search_console.plan_start), and the
 * weekly AI answers (search_console.geo_*). A client of the search_console.* tools only, run as the
 * signed-in member, so the CLI, MCP and the agent do exactly what this page does.
 */

type Filter = 'target' | 'idea' | 'dismissed'
const FILTERS: readonly Filter[] = ['target', 'idea', 'dismissed']
type GeoResult = { questionId: number; question: string; engine: string; week: string; status: 'answered' | 'no_data'; cited: boolean | null; citedUrls: string[] }

/** A typed list ("a, b, c"): one item per comma, trimmed, empty ones dropped. */
const listOf = (text: string, sep: RegExp): string[] =>
  text
    .split(sep)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

export const load = (async ({ locals, request, url }) => {
  const { ctx, admin } = await member({ request, locals })
  const [dfs, search] = await Promise.all([run<DfsStatus>(ctx, 'search_console.dataforseo_status', {}), run<Status>(ctx, 'search_console.status', {})])
  const googleSites = search.properties.filter((p) => p.engine === 'google').map((p) => p.siteUrl)
  const wantedSite = url.searchParams.get('site')
  const site = googleSites.find((s) => s === wantedSite) ?? googleSites[0] ?? null

  const researchParam = url.searchParams.get('research')
  const researchId = researchParam === null ? null : Number(researchParam)
  if (researchId !== null && !Number.isInteger(researchId)) error(400, msg.t('sc_err_unknown_research', await readerLocale({ request, locals }), { research: researchParam ?? '' }))

  // What paid buttons cost, for the admins who press them (asks the Cloud; a failure is shown, not a crash).
  let prices: DfsPrices | null = null
  let pricesError: PageErrorReport | null = null
  if (admin && dfs.connected) {
    try {
      prices = await run<DfsPrices>(ctx, 'search_console.dataforseo_prices', {})
    } catch (err) {
      pricesError = listingFailed('Reading the DataForSEO prices', 'search_console.dataforseo_prices', err)
    }
  }

  const [list, researches, questions, results] = await Promise.all([
    run<{ searchConsole: { siteUrl: string; from: string; to: string } | null; keywords: KeywordItem[] }>(ctx, 'search_console.keywords', {
      status: 'all',
      limit: 1000,
      ...(site ? { siteUrl: site } : {}),
      ...(researchId !== null ? { researchId } : {}),
    }),
    run<{ researches: ResearchItem[] }>(ctx, 'search_console.keyword_researches', { limit: 8 }),
    run<{ questions: GeoQuestionItem[] }>(ctx, 'search_console.geo_questions', {}),
    run<{ results: GeoResult[] }>(ctx, 'search_console.geo_results', {}),
  ])

  const counts = { target: 0, idea: 0, dismissed: 0 } as Record<Filter, number>
  for (const k of list.keywords) counts[k.status] += 1
  const asked = url.searchParams.get('status')
  if (asked !== null && !FILTERS.includes(asked as Filter)) error(400, msg.t('sc_err_unknown_keyword_status', await readerLocale({ request, locals }), { asked }))
  const filter: Filter = (asked as Filter | null) ?? (researchId !== null || counts.target === 0 ? 'idea' : 'target')
  const research = researchId !== null ? (researches.researches.find((r) => r.id === researchId) ?? null) : null

  // AI answers: the newest week's answer per question × engine.
  const latestWeek = results.results[0]?.week ?? null
  const geo = latestWeek ? results.results.filter((r) => r.week === latestWeek) : []

  return {
    admin,
    dfs,
    prices,
    pricesError,
    site,
    googleSites,
    searchConsole: list.searchConsole,
    filter,
    counts,
    keywords: list.keywords.filter((k) => k.status === filter),
    researchId,
    research,
    researches: researches.researches,
    questions: questions.questions,
    geo,
    latestWeek,
  }
}) satisfies PageServerLoad

const here = (params: Record<string, string>) => `${SEARCH_CONSOLE_PAGE}/keywords?${new URLSearchParams(params).toString()}`

export const actions = {
  /** search_console.keyword_research: the ideas it found are shown next. */
  research: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const seeds = listOf(field(await request.formData(), 'seeds'), /[,\n]/)
    const out = await act<{ research: { id: number } }>('research', 'Researching keywords', 'search_console.keyword_research', { seeds }, ctx)
    if (out.ok) redirect(303, here({ status: 'idea', research: String(out.value.research.id) }))
    return out.failure
  },
  /** search_console.keywords_decide: the selected keywords become targets, dismissed or ideas again. */
  decide: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const ids = form
      .getAll('id')
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n))
    const status = field(form, 'status')
    const out = await act<{ keywords: unknown[] }>('decide', 'Deciding about keywords', 'search_console.keywords_decide', { ids, status }, ctx)
    return out.ok ? { action: 'decide' as const, ok: true as const, status, n: ids.length } : out.failure
  },
  /** search_console.keywords_add: targets by name; their numbers come with the next refresh. */
  add: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const keywords = listOf(field(await request.formData(), 'keywords'), /[,\n]/)
    const out = await act('add', 'Adding target keywords', 'search_console.keywords_add', { keywords }, ctx)
    if (out.ok) redirect(303, here({ status: 'target' }))
    return out.failure
  },
  /** search_console.plan_start for a target on the Google property: the plan's own page follows it. */
  plan: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const form = await request.formData()
    const input = { keyword: field(form, 'keyword'), siteUrl: field(form, 'siteUrl'), engine: 'google' }
    const out = await act<{ id: string }>('plan', 'Starting a keyword plan', 'search_console.plan_start', input, ctx)
    if (out.ok) redirect(303, `${SEARCH_CONSOLE_PAGE}/plans/${encodeURIComponent(out.value.id)}`)
    return out.failure
  },
  /** search_console.geo_questions_set: the whole list, one question per line. */
  geo: async ({ locals, request }) => {
    const { ctx } = await member({ request, locals })
    const questions = listOf(field(await request.formData(), 'questions'), /\n/).map((question) => ({ question }))
    const out = await act('geo', 'Saving the AI questions', 'search_console.geo_questions_set', { questions }, ctx)
    return out.ok ? { action: 'geo' as const, ok: true as const } : out.failure
  },
} satisfies Actions
