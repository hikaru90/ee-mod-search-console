import { toolRefusal } from 'eigen-sdk/official'
import type { SearchConsoleProperty, SearchConsoleStore, SearchEngine } from './types'

/** Which property a tool call means (every read, sync_now, the keyword plans). */

const named = (ps: SearchConsoleProperty[]) => ps.map((x) => `${x.siteUrl} (${x.engine})`).join(', ')

/** The one property siteUrl and engine name; refuses (naming the choices) when none or several are left. */
export async function propertyOf(d: { store: Pick<SearchConsoleStore, 'properties'> }, siteUrl: string | undefined, engine: SearchEngine | undefined): Promise<SearchConsoleProperty> {
  const all = await d.store.properties()
  if (all.length === 0) throw toolRefusal('not_configured', 'No search property is added yet (Google or Bing).')
  const left = all.filter((x) => (siteUrl === undefined || x.siteUrl === siteUrl) && (engine === undefined || x.engine === engine))
  if (left.length === 0) {
    const asked = [siteUrl, engine && `on ${engine}`].filter(Boolean).join(' ')
    throw toolRefusal('invalid_input', `No search property ${asked}. Added: ${named(all)}.`)
  }
  if (left.length > 1)
    throw toolRefusal('invalid_input', `More than one search property fits; name one (siteUrl, engine): ${named(left)}.`)
  return left[0]
}
