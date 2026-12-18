import { toolErrorCode, toolLocale, toolRefusal, type AnyToolErrorCode, type Locale, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { searchConsoleMessages, type SearchConsoleMessageKey } from './messages'

/**
 * The module's tool refusals in the caller's language (coreApi 1.12.0). Helpers deep in a tool call
 * have no caller at hand, so `refusal` builds the refusal in English and remembers its catalog key;
 * `inCallerLanguage` (wrapped round every tool) writes it again in the caller's language
 * (`toolLocale`: a person reads their own, an agent or service the company's).
 */

/** A parameter is a value as it is, or `{ msg }`: a catalog string itself (a status name) in the same language. */
type Params = Record<string, string | number | { msg: SearchConsoleMessageKey }>
const keyed = new WeakMap<Error, { key: SearchConsoleMessageKey; params?: Params }>()

function text(key: SearchConsoleMessageKey, locale: Locale, params?: Params): string {
  const flat = params && Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'object' ? searchConsoleMessages.t(v.msg, locale) : v]))
  return searchConsoleMessages.t(key, locale, flat)
}

export function refusal(code: AnyToolErrorCode, key: SearchConsoleMessageKey, params?: Params): Error {
  const err = toolRefusal(code, text(key, 'en', params))
  keyed.set(err, { key, params })
  return err
}

async function translated(ctx: ToolContext, err: unknown): Promise<unknown> {
  if (!(err instanceof Error)) return err
  const k = keyed.get(err)
  const code = toolErrorCode(err)
  if (!k || code === null) return err
  return toolRefusal(code as AnyToolErrorCode, text(k.key, await toolLocale(ctx), k.params))
}

/** Every tool's refusals written in its caller's language. */
export function inCallerLanguage(tools: ToolDescriptor[]): ToolDescriptor[] {
  return tools.map((t) => ({
    ...t,
    handler: async (ctx: ToolContext, input: unknown) => {
      try {
        return await t.handler(ctx, input)
      } catch (err) {
        throw await translated(ctx, err)
      }
    },
  }))
}
