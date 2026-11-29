import { isRelayNodeId, isRelayOrigin } from './v2-relay-pass'

/**
 * THE RELAY NODE LINES A DESKTOP HOLDS, AS FILED BESIDE ITS REACH CARD.
 *
 * A Mac holding a second line at a standalone relay (src/main/relay-pass-line*)
 * says so on PUT /v2/me/desktops/:id as `nodes: [{ id, origin }]`, and its own
 * devices read it back on the desktop's row, so a phone knows which relay also
 * carries that machine.
 *
 * BESIDE THE SIGNED CARD, NOT INSIDE IT, as `trusted` and `names` are. The
 * card's signature covers exactly the members v2-reach.ts · cardOf names; a
 * field added inside would fail every verifier, and an older registry would
 * refuse the whole card. Beside it, an older registry ignores the field.
 *
 * THE REGISTRY IS THE AUTHORITY on where its relays answer, so nothing a
 * desktop sends is taken on its word: an entry is kept only when its id is one
 * of the operator's nodes (COOKREW_RELAY_NODES) AND its origin is exactly the
 * origin configured for that id. Anything else — a forged origin, another
 * node's origin, an id the registry does not list, a node with no configured
 * origin — is dropped, never stored and never shown. What is stored is checked
 * again on every read, so a node the operator takes off the list stops being
 * shown at once, whatever a desktop that went quiet filed before.
 */

/** A Mac holds one such line today; four is room, not a stream. */
export const REACH_NODES_MAX = 4

export interface V2ReachNode {
  readonly id: string
  readonly origin: string
}

/** The operator's node → origin map (v2-relay-pass.ts · RelayPassFeature.origins), or null with relays off. */
export type ConfiguredOrigins = ReadonlyMap<string, string> | null | undefined

const isConfigured = (id: unknown, origin: unknown, origins: ConfiguredOrigins): boolean =>
  origins !== null &&
  origins !== undefined &&
  isRelayNodeId(id) &&
  isRelayOrigin(origin) &&
  origins.get(id) === origin

/**
 * What a PUT's `nodes` files. Undefined when absent (what was filed is kept, as
 * with `reach`); otherwise the entries this registry vouches for, once each —
 * and none at all from a list longer than REACH_NODES_MAX.
 */
export function readReachNodes(input: unknown, origins: ConfiguredOrigins): V2ReachNode[] | undefined {
  if (input === undefined) return undefined
  if (!Array.isArray(input) || input.length > REACH_NODES_MAX) return []
  const kept = new Map<string, V2ReachNode>()
  for (const entry of input as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const { id, origin } = entry as { id?: unknown; origin?: unknown }
    if (!isConfigured(id, origin, origins) || kept.has(id as string)) continue
    kept.set(id as string, { id: id as string, origin: origin as string })
  }
  return [...kept.values()]
}

/** What a reader is shown of what was filed: only what the registry still lists, at that origin. */
export const configuredNodes = (stored: readonly V2ReachNode[] | undefined, origins: ConfiguredOrigins): V2ReachNode[] =>
  (stored ?? []).filter((node) => isConfigured(node.id, node.origin, origins)).map((node) => ({ id: node.id, origin: node.origin }))
