/** One engine's numbers for a query or page. */
export type EngineRow = { clicks: number; impressions: number; position: number | null }
/** A missing side stays null (a dash), never summed. */
export type EngineSide = EngineRow | null
export type JoinedRow = { key: string; google: EngineSide; bing: EngineSide }

/** One row per query/page across both engines, in Google's order, then Bing-only rows. */
export function joinEngines<T extends EngineRow>(google: T[], bing: T[], key: (r: T) => string): JoinedRow[] {
  const rows = new Map<string, JoinedRow>()
  for (const r of google) rows.set(key(r), { key: key(r), google: r, bing: null })
  for (const r of bing) {
    const have = rows.get(key(r))
    if (have) have.bing = r
    else rows.set(key(r), { key: key(r), google: null, bing: r })
  }
  return [...rows.values()]
}
