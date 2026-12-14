import { z } from 'zod'
import { SEARCH_ENGINES } from './types'

/** Output schemas more than one tool file shares (tools.ts, plans/tools.ts). */

export const metricsSchema = z.object({ clicks: z.number(), impressions: z.number(), ctr: z.number().nullable(), position: z.number().nullable() })
export const rangeSchema = z.object({ from: z.string(), to: z.string() })

export const planPage = z.object({
  url: z.string(),
  title: z.string().nullable(),
  fit: z.enum(['answers', 'partly', 'off_topic']),
  keyword: metricsSchema.nullable(),
  share: z.number(),
  contentRead: z.boolean(),
})

export const keywordPlanOutput = z.object({
  engine: z.enum(SEARCH_ENGINES),
  siteUrl: z.string(),
  keyword: z.string(),
  range: rangeSchema,
  intent: z.enum(['brand', 'know', 'do', 'visit', 'other_website']),
  total: metricsSchema,
  move: z.enum(['improve_page', 'add_section', 'new_page', 'not_worth_it']),
  reason: z.enum(['other_website', 'already_top']).nullable(),
  band: z.enum(['top3', 'page1', 'page2', 'deep', 'absent']),
  ctr: z.object({ verdict: z.enum(['below', 'normal', 'not_enough_data', 'not_applicable']), expected: z.number().nullable(), observedUpper: z.number().nullable() }),
  levers: z.array(z.enum(['title', 'content', 'internal_links', 'consolidate', 'new_page'])),
  target: planPage.nullable(),
  parent: planPage.nullable(),
  consolidation: z.array(z.object({ url: z.string(), redundancy: z.enum(['redundant', 'distinct']), action: z.enum(['merge_into_target', 'separate_needs']) })),
  linkFrom: z.array(planPage),
  existingAnchors: z.array(z.string()),
  pages: z.array(planPage),
  notJudged: z.number(),
  siteReadAt: z.string(),
  recheckAfterDays: z.number().nullable(),
  dataWarnings: z.array(z.enum(['impressions_overcounted', 'num100_change'])),
  written: z
    .object({
      title: z.string().optional(),
      description: z.string().optional(),
      sections: z.array(z.object({ heading: z.string(), covers: z.string() })).optional(),
      links: z.array(z.object({ fromUrl: z.string(), anchor: z.string(), sentence: z.string() })).optional(),
      newPage: z.object({ slug: z.string(), title: z.string() }).optional(),
    })
    .nullable(),
})
