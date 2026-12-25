import { providerIdFor } from './remotes'

/**
 * A COMPUTER SHARES ITS OWN MODELS ONLY, the asking end. Two computers that use each other's
 * Magpie would otherwise hand each other's models back and forth, one name longer at every
 * refresh (2026-12-25: 287 models had become 3,092). The giving end keeps the others' models
 * out with its key (own-key.ts); this drops what a Cookrew from before that rule still sends:
 * a model whose provider there is another computer of the account.
 */

/** Do two ids name one computer? Magpie's second provider of a name is `<name>-2`. */
const named = (segment: string, base: string): boolean => segment === base || (segment.startsWith(`${base}-`) && /^\d+$/.test(segment.slice(base.length + 1)))

export interface OwnList {
  readonly body: unknown
  /** How many of the list's models are that computer's own. */
  readonly own: number
  readonly dropped: number
}

/** The list without what came through another computer (`<computer>/<provider>/<model>`); null when it is no model list. */
export function ownModels(body: unknown, computers: readonly string[]): OwnList | null {
  const list = body as { data?: unknown } | null
  if (typeof list !== 'object' || list === null || !Array.isArray(list.data)) return null
  const bases = computers.map((name) => providerIdFor(name, []))
  const kept = list.data.filter((row) => {
    const id = (row as { id?: unknown } | null)?.id
    if (typeof id !== 'string') return true
    const parts = id.split('/')
    // Two parts is a provider's own model, whatever the provider is called.
    return parts.length < 3 || !bases.some((base) => named(parts[0], base))
  })
  return { body: { ...list, data: kept }, own: kept.length, dropped: list.data.length - kept.length }
}
