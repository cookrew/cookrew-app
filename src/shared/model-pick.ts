/**
 * ONE MODEL LIST (owner 2026-11-04: merge the two rows; keep the effort).
 *
 * A routed claude card's model IS its route (main/claude-model-route.ts), so
 * the tune chip had two rows saying one thing — MDL `opus` and RTE
 * `claude-opus-5-5` — and the new agent's chip, built before routes, had
 * neither the route nor the truth about what the default route would run.
 * Both chips now offer this one list, in this order:
 *
 *   claude     the gateway's Claude models       claude/claude-opus-5-5 …
 *   group      the gateway's groups              group/smart …
 *   other      every other provider it serves    auto/gpt-6.1-sol …
 *   direct     no route, claude's own alias      direct · opus …
 *
 * A pick is one string: a gateway id (the card is routed there), `direct:<alias>`
 * (the card goes direct, `--model <alias>`), or a bare alias, which older
 * callers send and main still reads the way it did.
 *
 * EFFORT IS KEPT across a model change (owner: keep it): a model without an effort
 * pick ran at its own default, so opus → sonnet silently went high → medium.
 * The levels a model takes come from the gateway's catalog.
 *
 * Pure: both chips, main and the tests read it.
 */

import { MODEL_ALIASES } from './agent-tuning'

export const DIRECT = 'direct'
const DIRECT_PREFIX = 'direct:'

export type ModelSection = 'claude' | 'group' | 'other' | 'direct'

/** Gateway ids stay one shell word: they end up on a launch line. */
const ROUTE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*\/[A-Za-z0-9._:/@+-]+$/

export type ModelPick = { route: string; alias?: undefined } | { route: typeof DIRECT; alias: string } | { route?: undefined; alias: string }

/**
 * What a pick means, or null for a value no list offers. `aliases` are the
 * direct models the harness takes: claude's aliases unless named (a new
 * agent of another harness passes its own catalog, new-agent-pick.ts).
 */
export function parseModelPick(value: string, aliases: readonly string[] = MODEL_ALIASES): ModelPick | null {
  if (value.startsWith(DIRECT_PREFIX)) {
    const alias = value.slice(DIRECT_PREFIX.length)
    return aliases.includes(alias) ? { route: DIRECT, alias } : null
  }
  if (value.includes('/')) return ROUTE_ID.test(value) ? { route: value } : null
  return aliases.includes(value) ? { alias: value } : null
}

/** The effort to carry onto another model: kept when that model takes it, else none (its own default). */
export function keptEffort(effort: string | null | undefined, levels: readonly string[]): string | null {
  return effort && levels.includes(effort) ? effort : null
}

