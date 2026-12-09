/**
 * A property's `connectionId` names the host OAuth grant it reads through (src/lib/server/oauth): the
 * grant of one member (owner) for one provider, inside this module. Search Console reads Google only.
 * Format: `google:<owner id>`. Pure; no lookup.
 */

export type SearchConsoleConnection = { provider: 'google'; ownerId: string }

export const connectionIdOf = (ownerId: string): string => {
  if (!ownerId.trim()) throw new Error('A Search Console connection needs the member whose Google sign-in it is')
  return `google:${ownerId}`
}

export function connectionOf(connectionId: string): SearchConsoleConnection {
  const sep = connectionId.indexOf(':')
  const provider = connectionId.slice(0, sep)
  const ownerId = connectionId.slice(sep + 1)
  if (sep < 0 || provider !== 'google' || !ownerId.trim())
    throw new Error(`Search Console connection "${connectionId}" is not google:<owner id>`)
  return { provider, ownerId }
}
