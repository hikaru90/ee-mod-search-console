import type { OfficialModuleManifestFull } from 'eigen-sdk/official'
import { DFS_TOOL_NAMES } from './dataforseo/types'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE, SEARCH_CONSOLE_TOOL_NAMES } from './types'

/**
 * SEO (id search-console; plan/phase-seo-modules.md §2): an official module, off until a company switches it
 * on and an admin connects the company's Google account (host OAuth service) and/or its Bing
 * Webmaster Tools API key (stored sealed through ctx.secrets), and/or DataForSEO (keyword research, the keywords
 * it targets, ranks, AI answers; dataforseo/): the company's own DataForSEO account, or on eigenEnterprise's
 * hosting eigenEnterprise's data account billed from the prepaid credit (hostedDataForSeoOf(ctx), core-api ^1.9.0). Needs no other module; a keyword plan's
 * change to the site goes through the Website module's source tools (website.app_source_*), as the person.
 */
export const searchConsoleManifest: OfficialModuleManifestFull = {
  id: SEARCH_CONSOLE_MODULE_ID,
  name: 'SEO',
  version: '0.7.0',
  description: 'Your numbers from Google and Bing search: clicks, impressions, CTR and position per page and query, kept day by day; keyword research with search volume and the keywords you target (DataForSEO).',
  toolNamespaces: [SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE],
  tools: [...SEARCH_CONSOLE_TOOL_NAMES, ...DFS_TOOL_NAMES],
  permissions: { roles: ['admin', 'member'] },
}
