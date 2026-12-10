import type { BingClient, BingStatsRow } from '../api/bing'
import type { Day, PageDayRow, QueryDayRow } from '../types'

/**
 * A Bing property's rows: Bing answers each stats call with its whole history (about 6 months), in
 * its own buckets (coarser than Google's days), each dated. Every row is stored on the day Bing
 * gives it; nothing is split into invented daily rows. Page totals come from GetPageStats (key =
 * page URL), query rows from GetPageQueryStats for each page (Bing's site-wide GetQueryStats has no
 * page, and our query rows belong to a page). Position: Bing's AvgImpressionPosition (Google's
 * position is the impressions-weighted one too). Rows Bing gives twice for the same day and key are
 * combined (clicks and impressions add up, position weighted by impressions).
 */

type Acc = { clicks: number; impressions: number; positionWeight: number }

function add(map: Map<string, Acc>, key: string, r: BingStatsRow): void {
  const a = map.get(key) ?? { clicks: 0, impressions: 0, positionWeight: 0 }
  a.clicks += r.clicks
  a.impressions += r.impressions
  a.positionWeight += r.avgImpressionPosition * r.impressions
  map.set(key, a)
}

/** A combined position; with no impressions Bing's own (it is the same for all rows then). */
const positionOf = (a: Acc, fallback: number) => (a.impressions > 0 ? a.positionWeight / a.impressions : fallback)

const SEP = '\u0000'

export async function pullBing(client: BingClient, siteUrl: string): Promise<Map<Day, { pages: PageDayRow[]; queries: QueryDayRow[] }>> {
  const pageRows = await client.pageStats(siteUrl)
  const pageAcc = new Map<string, Acc>()
  const pagePos = new Map<string, number>()
  for (const r of pageRows) {
    const k = `${r.day}${SEP}${r.key}`
    add(pageAcc, k, r)
    pagePos.set(k, r.avgImpressionPosition)
  }

  const queryAcc = new Map<string, Acc>()
  const queryPos = new Map<string, number>()
  for (const page of [...new Set(pageRows.map((r) => r.key))].sort()) {
    for (const r of await client.pageQueryStats(siteUrl, page)) {
      const k = `${r.day}${SEP}${page}${SEP}${r.key}`
      add(queryAcc, k, r)
      queryPos.set(k, r.avgImpressionPosition)
    }
  }

  const byDay = new Map<Day, { pages: PageDayRow[]; queries: QueryDayRow[] }>()
  const dayOf = (day: Day) => {
    let d = byDay.get(day)
    if (!d) byDay.set(day, (d = { pages: [], queries: [] }))
    return d
  }
  for (const [k, a] of pageAcc) {
    const [day, page] = k.split(SEP)
    dayOf(day).pages.push({ day, page, clicks: a.clicks, impressions: a.impressions, position: positionOf(a, pagePos.get(k)!) })
  }
  for (const [k, a] of queryAcc) {
    const [day, page, query] = k.split(SEP)
    dayOf(day).queries.push({ day, page, query, country: null, device: null, clicks: a.clicks, impressions: a.impressions, position: positionOf(a, queryPos.get(k)!) })
  }
  return new Map([...byDay].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}
