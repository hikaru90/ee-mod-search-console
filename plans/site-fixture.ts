import type { ChatMessage, ToolContext } from 'eigen-sdk/official'
import type { KeywordPlan, PlanPage } from '../keyword-plan/plan'
import { sitePage } from '../site/store-contract'
import type { SitePage } from '../site/types'

/**
 * A site as the plan specs use it, shaped like eigenenterprise.app: content pages prerendered from a
 * data file with one entry per page holding German and English, a hub page, and its pages in the
 * site inventory.
 */

export const HUB = 'https://k.de/alternativen'
export const GW = 'https://k.de/alternativen/google-workspace'
export const FEATURES = 'https://k.de/funktionen'
export const ALTERNATIVES_JS = 'src/lib/content/alternatives.js'
export const SEARCH_JS = 'src/lib/content/search.js'

export const ALTERNATIVES = `export const alternatives = [
  {
    slug: 'google-workspace',
    de: {
      title: 'Google Workspace Alternative',
      h1: 'Die Alternative zu Google Workspace',
      description: 'eigenEnterprise ersetzt Google Workspace: Mail, Kalender und Dokumente auf Ihrem eigenen Server.',
      sections: [{ heading: 'Mail', body: 'Ihre Mail läuft auf Ihrem Server.' }],
    },
    en: {
      title: 'Google Workspace alternative',
      h1: 'The alternative to Google Workspace',
      description: 'eigenEnterprise replaces Google Workspace: mail, calendar and documents on your own server.',
      sections: [{ heading: 'Mail', body: 'Your mail runs on your server.' }],
    },
  },
  {
    slug: 'microsoft-365',
    de: { title: 'Microsoft 365 Alternative', h1: 'Die Alternative zu Microsoft 365', description: 'Mail und Dokumente ohne Microsoft.', sections: [] },
    en: { title: 'Microsoft 365 alternative', h1: 'The alternative to Microsoft 365', description: 'Mail and documents without Microsoft.', sections: [] },
  },
]
`

export const FEATURES_JS = `export const features = {
  de: { h1: 'Funktionen', intro: 'Alles, was Ihr Unternehmen braucht.' },
  en: { h1: 'Features', intro: 'Everything your company needs.' },
}
`

export const siteFiles = (): Record<string, string> => ({ [ALTERNATIVES_JS]: ALTERNATIVES, 'src/lib/content/features.js': FEATURES_JS, 'README.md': '# site\n' })

export const AT = new Date('2026-12-14T10:00:00.000Z')

export const sitePages = (fetchedAt: Date = AT): SitePage[] => [
  sitePage(HUB, { title: 'Alternativen – eigenEnterprise', h1: 'Alternativen', metaDescription: 'Womit eigenEnterprise sich vergleicht.', mainText: 'Google Workspace, Microsoft 365 und mehr.', fetchedAt }),
  sitePage(GW, {
    title: 'Google Workspace Alternative – eigenEnterprise',
    h1: 'Die Alternative zu Google Workspace',
    metaDescription: 'eigenEnterprise ersetzt Google Workspace: Mail, Kalender und Dokumente auf Ihrem eigenen Server.',
    mainText: 'Ihre Mail läuft auf Ihrem Server.',
    fetchedAt,
  }),
  sitePage(FEATURES, { title: 'Funktionen – eigenEnterprise', h1: 'Funktionen', metaDescription: 'Alles, was Ihr Unternehmen braucht.', fetchedAt }),
]

const planPage = (url: string, over: Partial<PlanPage> = {}): PlanPage => ({ url, title: null, fit: 'answers', keyword: null, share: 0, contentRead: true, ...over })

/** The real case: Google shows the hub at 88, the page that answers it is not shown. */
export function gwPlan(over: Partial<KeywordPlan> = {}): KeywordPlan {
  return {
    keyword: 'google workspace alternative unternehmen',
    range: { from: '2026-09-10', to: '2026-12-08' },
    intent: 'do',
    total: { clicks: 0, impressions: 40, ctr: 0, position: 88 },
    move: 'improve_page',
    reason: null,
    band: 'absent',
    ctr: { verdict: 'not_applicable', expected: null, observedUpper: null },
    levers: ['content', 'internal_links'],
    target: planPage(GW, { title: 'Google Workspace Alternative – eigenEnterprise' }),
    parent: null,
    consolidation: [],
    linkFrom: [planPage(HUB, { fit: 'partly' })],
    existingAnchors: [],
    pages: [
      planPage(HUB, { fit: 'partly', keyword: { clicks: 0, impressions: 40, ctr: 0, position: 88 }, share: 1 }),
      planPage(GW, { title: 'Google Workspace Alternative – eigenEnterprise' }),
    ],
    notJudged: 0,
    siteReadAt: AT.toISOString(),
    recheckAfterDays: 56,
    dataWarnings: [],
    written: {
      sections: [{ heading: 'Für Unternehmen', covers: 'Wie Teams von Google Workspace umziehen.' }],
      links: [{ fromUrl: HUB, anchor: 'Alternative zu Google Workspace', sentence: 'Die Alternative zu Google Workspace für Unternehmen.' }],
    },
    ...over,
  }
}

export const answer = (content: unknown) => ({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] })

/** The edit a good model makes for gwPlan: a section in both languages of the entry. */
export const GOOD_EDITS = {
  summary: 'Adds a section for companies to the Google Workspace page, in German and English.',
  edits: [
    {
      path: ALTERNATIVES_JS,
      find: "      sections: [{ heading: 'Mail', body: 'Ihre Mail läuft auf Ihrem Server.' }],",
      replace:
        "      sections: [{ heading: 'Mail', body: 'Ihre Mail läuft auf Ihrem Server.' }, { heading: 'Für Unternehmen', body: 'So zieht Ihr Team von Google Workspace um.' }],",
    },
    {
      path: ALTERNATIVES_JS,
      find: "      sections: [{ heading: 'Mail', body: 'Your mail runs on your server.' }],",
      replace: "      sections: [{ heading: 'Mail', body: 'Your mail runs on your server.' }, { heading: 'For companies', body: 'How your team moves off Google Workspace.' }],",
    },
  ],
  notDone: ['The link from /alternativen: its content is not in these files.'],
}

/** A model double: answers in turn, records what it was asked and for whom. */
export function chatDouble(answers: unknown[]) {
  const asked: Array<{ by: string; messages: ChatMessage[] }> = []
  const chat = async (ctx: ToolContext, messages: ChatMessage[]) => {
    asked.push({ by: ctx.principal.id, messages })
    if (asked.length > answers.length) throw new Error('the model double has no answer left')
    return answer(answers[asked.length - 1])
  }
  return { chat, asked }
}
