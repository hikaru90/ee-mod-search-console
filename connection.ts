import type { SearchEngine } from './types'

/**
 * A property's `connectionId` names what it reads through:
 *  - `google:<owner id>`: the host OAuth grant of one member (owner) for Google, inside this module;
 *  - `bing:<admin id>`: the company's Bing Webmaster API key, connected by that admin (one key per
 *    company, stored sealed in bing_connection; the id records who added the property).
 * Pure; no lookup.
 */

export type SearchConsoleConnection = { provider: SearchEngine; ownerId: string }

export const connectionIdOf = (ownerId: string, provider: SearchEngine = 'google'): string => {
  if (!ownerId.trim()) throw new Error('A Search Console connection needs the member who connected it')
  return `${provider}:${ownerId}`
}

export function connectionOf(connectionId: string): SearchConsoleConnection {
  const sep = connectionId.indexOf(':')
  const provider = connectionId.slice(0, sep)
  const ownerId = connectionId.slice(sep + 1)
  if (sep < 0 || (provider !== 'google' && provider !== 'bing') || !ownerId.trim())
    throw new Error(`Search Console connection "${connectionId}" is not google:<owner id> or bing:<admin id>`)
  return { provider, ownerId }
}
