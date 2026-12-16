import { error } from '@sveltejs/kit'
import type { PageServerLoad } from 'eigen-sdk/official/ui/types'
import type { ProgressView } from '../../../../dataforseo/tools'
import { member, run, type Status } from '../../../../page-server'

/**
 * /m/search-console/progress (SEO → Progress): how each target keyword is doing since the company decided
 * to rank for it (search_console.keyword_progress): Search Console's numbers for exactly that search in the
 * 28 days before against the latest 28 settled days, week by week, the rank DataForSEO checked, and the
 * keyword plans that went live. Read-only; a client of the tool, run as the signed-in member, so the CLI,
 * MCP and the agent read exactly this.
 */

export const load = (async ({ locals, url }) => {
  const { ctx } = await member(locals)
  const search = await run<Status>(ctx, 'search_console.status', {})
  const googleSites = search.properties.filter((p) => p.engine === 'google').map((p) => p.siteUrl)
  const wanted = url.searchParams.get('site')
  if (wanted !== null && !googleSites.includes(wanted)) error(400, `Unknown Google property "${wanted}". Added: ${googleSites.join(', ') || 'none'}.`)
  const site = wanted ?? googleSites[0] ?? null
  const progress = await run<ProgressView>(ctx, 'search_console.keyword_progress', site ? { siteUrl: site } : {})
  return { site, googleSites, searchConsole: progress.searchConsole, keywords: progress.keywords }
}) satisfies PageServerLoad
