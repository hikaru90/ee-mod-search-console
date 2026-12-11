import type { OfficialModuleManifestFull } from '../../contracts/sdk/official'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE, SEARCH_CONSOLE_TOOL_NAMES } from './types'

/**
 * SEO (id search-console; plan/phase-seo-modules.md §2): an official module, off until a company switches it
 * on and an admin connects the company's Google account (host OAuth service) and/or its Bing
 * Webmaster Tools API key (stored sealed through ctx.secrets). Needs no other module;
 * reads our pages through the Website tools when linking URLs (not yet).
 */
export const searchConsoleManifest: OfficialModuleManifestFull = {
  id: SEARCH_CONSOLE_MODULE_ID,
  name: 'SEO',
  version: '0.2.0',
  description: 'Your numbers from Google and Bing search: clicks, impressions, CTR and position per page and query, kept day by day.',
  toolNamespaces: [SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE],
  tools: [...SEARCH_CONSOLE_TOOL_NAMES],
  permissions: { roles: ['admin', 'member'] },
}
