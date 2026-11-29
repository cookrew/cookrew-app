import { readRelayOrigin, type PassAsk } from './relay-pass-line-cache'

/**
 * WHICH RELAYS THERE ARE — ASKED OF THE ACCOUNT'S OWN REGISTRY.
 *
 * GET /v2/me/relay-nodes → 200 { nodes: [{ id, origin }] } (registry/src/
 * v2-relay-nodes-route.ts): the operator's allow-list, the entries it named an
 * origin for. With no setting file the second line is held at the first of
 * them by id (relay-pass-line-auto.ts).
 *
 * ASKED LIKE A PASS: through `ask` (Accounts.authedResponse in the app), so
 * the session stays inside the accounts class, and with `redirect: 'error'`.
 *
 * THE LIST CHOOSES A NODE, NEVER AN ADDRESS. The line still dials only the
 * origin the registry names with each pass (relay-pass-line-cache.ts ·
 * readLinePass). The origins here are read as strictly anyway — an exact https
 * origin, never loopback — and an entry that fails is dropped, so nothing loose
 * is carried any further than this file.
 */

export const RELAY_NODES_PATH = '/v2/me/relay-nodes'
/** The registry lists at most 32 nodes of a few dozen bytes each. */
export const NODE_LIST_BODY_MAX = 16 * 1024
const NODES_MAX = 32
/** The relay's own rule for `node.id` (relay/src/config-values.ts), and the registry's (v2-relay-pass.ts). */
const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export interface RelayNodeEntry {
  readonly id: string
  readonly origin: string
}

export type NodeListAnswer =
  | { readonly kind: 'nodes'; readonly nodes: readonly RelayNodeEntry[] }
  /** 404: this registry offers no relays (or is from before the list). */
  | { readonly kind: 'off' }
  /** Anything else: keep what is held and ask again later. */
  | { readonly kind: 'failed'; readonly reason: string }

const byId = (a: RelayNodeEntry, b: RelayNodeEntry): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** `{ nodes: [...] }` as checked entries sorted by id, or null for a body that is not one. */
export function readRelayNodeList(body: unknown): RelayNodeEntry[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const listed = (body as { nodes?: unknown }).nodes
  if (!Array.isArray(listed)) return null
  const kept = new Map<string, RelayNodeEntry>()
  for (const entry of listed.slice(0, NODES_MAX) as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const { id, origin } = entry as { id?: unknown; origin?: unknown }
    if (typeof id !== 'string' || !NODE_ID.test(id) || kept.has(id)) continue
    // Never loopback: that is a test relay's alone, and only on the pass path.
    const checked = readRelayOrigin(origin)
    if (checked === null) continue
    kept.set(id, { id, origin: checked })
  }
  return [...kept.values()].sort(byId)
}

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text()
  if (text.length > NODE_LIST_BODY_MAX) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** One ask. Never throws: every way it can go wrong is an answer. */
export async function askRelayNodes(ask: PassAsk): Promise<NodeListAnswer> {
  try {
    const sent = await ask({ method: 'GET', redirect: 'error' })
    if (!sent.ok) return { kind: 'failed', reason: sent.reason }
    const { response } = sent
    if (response.status === 404) {
      response.body?.cancel().catch(() => undefined)
      return { kind: 'off' }
    }
    if (response.status !== 200) {
      response.body?.cancel().catch(() => undefined)
      return { kind: 'failed', reason: `status:${response.status}` }
    }
    const nodes = readRelayNodeList(await readBody(response))
    return nodes === null ? { kind: 'failed', reason: 'unreadable' } : { kind: 'nodes', nodes }
  } catch (error) {
    return { kind: 'failed', reason: error instanceof Error ? error.name : 'error' }
  }
}
