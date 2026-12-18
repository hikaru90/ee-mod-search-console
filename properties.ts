import { toolRefusal } from 'eigen-sdk/official'
import { refusal } from './refusal'
import type { SearchConsoleProperty, SearchConsoleStore, SearchEngine } from './types'

/** Which property a tool call means (every read, sync_now, the keyword plans). */

const named = (ps: SearchConsoleProperty[]) => ps.map((x) => `${x.siteUrl} (${x.engine})`).join(', ')

/** The one property siteUrl and engine name; refuses (naming the choices) when none or several are left. */
export async function propertyOf(d: { store: Pick<SearchConsoleStore, 'properties'> }, siteUrl: string | undefined, engine: SearchEngine | undefined): Promise<SearchConsoleProperty> {
  const all = await d.store.properties()
  if (all.length === 0) throw refusal('not_configured', 'sc_err_no_property_yet')
  const left = all.filter((x) => (siteUrl === undefined || x.siteUrl === siteUrl) && (engine === undefined || x.engine === engine))
  if (left.length === 0) {
    const asked = [siteUrl, engine && `(${engine})`].filter(Boolean).join(' ')
    throw refusal('invalid_input', 'sc_err_no_such_property', { asked, added: named(all) })
  }
  if (left.length > 1)
    throw refusal('invalid_input', 'sc_err_property_ambiguous', { fits: named(left) })
  return left[0]
}
