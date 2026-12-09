import type { ModuleManifest } from '$lib/kernel/modules'
import { SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE, SEARCH_CONSOLE_TOOL_NAMES } from './types'

/**
 * Search Console (plan/phase-seo-modules.md §2): an official module, off until a company switches it
 * on and an admin connects the company's Google account (host OAuth service). Needs no other module;
 * reads our pages through the Website tools when linking URLs (not yet).
 */
export const searchConsoleManifest: ModuleManifest = {
  id: SEARCH_CONSOLE_MODULE_ID,
  name: 'Search Console',
  version: '0.1.0',
  description: 'Your numbers from Google search: clicks, impressions, CTR and position per page and query, kept day by day.',
  toolNamespaces: [SEARCH_CONSOLE_MODULE_ID, SEARCH_CONSOLE_NAMESPACE],
  tools: [...SEARCH_CONSOLE_TOOL_NAMES],
  permissions: { roles: ['admin', 'member'] },
}
