/**
 * ONE SEALED SESSION'S LINE: THROUGH A STANDALONE RELAY NODE WHEN THE MAC HOLDS
 * A LINE THERE, ELSE THROUGH THE REGISTRY, AND NEVER SPLIT BETWEEN THE TWO.
 *
 * `relayNodeLine(registry)` is the fetch one sealed session is opened and
 * carried with (use/seal-fetch.ts · sealFetchFor, made once per session by
 * path/seal-plane.ts and the unlock sheets). Only its `~seal/` requests are
 * judged here; anything else goes to the registry exactly as before.
 *
 *   THE FIRST ~seal/ REQUEST DECIDES. If the machine's row names a node the page
 *   may reach (relay-node-book.ts) and a caller pass can be had, it goes to the
 *   node. Answered there, the whole session stays there: finish, up, down.
 *   Failed there (no answer, any 5xx, the node's own 403 or 404, a 401 on a
 *   freshly minted pass too), it is asked ONCE of the registry instead, the node
 *   is passed over for this machine for a minute, and the rest of the session
 *   is the registry's.
 *
 *   A SESSION ON THE NODE STAYS ON THE NODE. A failure part-way is returned as it
 *   came (a 401 first gets one new pass); the node is passed over for new
 *   sessions, and the seal's own recovery (shared/seal2/http-link.ts retries,
 *   then seal-plane.ts opens a new session) takes the registry while it is.
 *
 * WHAT A NODE IS SHOWN. Its one address (`<node>/api/m`), the machine and route
 * in their headers as on the registry (shared/machine-relay.ts ·
 * relayAtOneAddress), the caller pass in `x-cookrew-session`, the request's own
 * headers and body, and no cookie. NEVER the account session: it is not read on
 * this path at all, and a session or Authorization header a caller put on the
 * request is taken off before it leaves.
 *
 * WHAT IS THE MAC'S ANSWER. A node forwards what the Mac said, refusals too (a
 * hello refused for its code is a 403 from the Mac). Only the words the node
 * refuses with itself count against it (machine-relay.ts · RELAY_NODE_*); a
 * 401 is always the node's, the Mac's seal never answers one.
 */
import {
  MACHINE_RELAY_PREFIX,
  RELAY_MACHINE_HEADER,
  RELAY_NODE_BAD_ORIGIN,
  RELAY_NODE_NOT_FOUND,
  RELAY_NODE_SEALED_ONLY,
  RELAY_ROUTE_HEADER,
  RELAY_SESSION_HEADER,
  isSealedRelayRoute,
  relayAtOneAddress
} from '../../../shared/machine-relay'
import { machineScope } from '../machine-scope'
import { markRelayNodeUnhealthy, relayNodeFor, type RelayNode } from './relay-node-book'
import type { CallerPasses } from './relay-caller-pass'

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

type OnNode = { readonly kind: 'node'; readonly node: RelayNode; readonly passes: CallerPasses }
type Line = { readonly kind: 'open' } | { readonly kind: 'registry' } | OnNode

/** What one try at the node came to. */
type Try =
  | { readonly kind: 'answer'; readonly response: Response }
  | { readonly kind: 'pass-refused'; readonly response: Response }
  | Failed
type Failed = { readonly kind: 'failed'; readonly response: Response | null; readonly error: unknown }
/** What a request at the node came to, its pass renewed once if need be: null when no pass could be had. */
type Settled = Exclude<Try, { kind: 'pass-refused' }> | null

/** The node's own 403s, as opposed to the Mac's refusals carried through it. */
const NODE_403 = new Set<unknown>([RELAY_NODE_SEALED_ONLY, RELAY_NODE_BAD_ORIGIN])
/** Headers that never reach a node: the account session's, whatever a caller put there. */
const NEVER_TO_A_NODE = new Set([RELAY_SESSION_HEADER, 'authorization', 'cookie'])

const isAbort = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'AbortError'

/** Can this body be sent twice: everything but a stream. */
const replayable = (body: RequestInit['body']): boolean => !(typeof ReadableStream !== 'undefined' && body instanceof ReadableStream)

const wordOf = async (response: Response): Promise<unknown> => {
  const said = (await response.clone().json().catch(() => null)) as { error?: unknown } | null
  return said?.error
}

/** Did the node itself refuse (or fail) this request, rather than carry the Mac's answer? */
async function nodeRefused(response: Response): Promise<boolean> {
  if (response.status >= 500) return true
  if (response.status === 403) return NODE_403.has(await wordOf(response))
  if (response.status === 404) return (await wordOf(response)) === RELAY_NODE_NOT_FOUND
  return false
}

const discard = (response: Response | null): void => void response?.body?.cancel().catch(() => undefined)

function nodeHeaders(own: HeadersInit | undefined, folded: Readonly<Record<string, string>>, pass: string): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(own).forEach((value, name) => {
    if (!NEVER_TO_A_NODE.has(name.toLowerCase())) out[name.toLowerCase()] = value
  })
  // LAST: nothing a caller passed may name another machine or stand in for the pass.
  return { ...out, ...folded, [RELAY_SESSION_HEADER]: pass }
}

async function tryNode(node: RelayNode, init: RequestInit, folded: Readonly<Record<string, string>>, pass: string): Promise<Try> {
  try {
    const response = await fetch(`${node.origin}${MACHINE_RELAY_PREFIX}`, { ...init, mode: 'cors', credentials: 'omit', headers: nodeHeaders(init.headers, folded, pass) })
    if (response.status === 401) return { kind: 'pass-refused', response }
    return (await nodeRefused(response)) ? { kind: 'failed', response, error: null } : { kind: 'answer', response }
  } catch (error) {
    if (isAbort(error) || init.signal?.aborted) throw error
    return { kind: 'failed', response: null, error }
  }
}

/**
 * One request at the node. A 401 is the node refusing the pass: it is let go and
 * the request asked once more on a new one. A 404 of the node's own may be a pass
 * minted before this machine joined the account: it is let go too, for the next try.
 */
async function atNode({ node, passes }: OnNode, init: RequestInit, folded: Readonly<Record<string, string>>): Promise<Settled> {
  const pass = await passes.get(node.id, node.origin)
  if (pass === null) return null
  const first = await tryNode(node, init, folded, pass)
  if (first.kind === 'failed' && first.response?.status === 404) passes.drop(node.id, pass)
  if (first.kind !== 'pass-refused') return first
  passes.drop(node.id, pass)
  const again = replayable(init.body) ? await passes.get(node.id, node.origin) : null
  if (again === null) return { kind: 'failed', response: first.response, error: null }
  discard(first.response)
  const second = await tryNode(node, init, folded, again)
  if (second.kind !== 'pass-refused') return second
  passes.drop(node.id, again)
  return { kind: 'failed', response: second.response, error: null }
}

/** A failure part-way, said to the seal as it came: the node's answer, or no answer at all. */
const asItCame = (failed: Failed): Response => {
  if (failed.response !== null) return failed.response
  throw failed.error instanceof Error ? failed.error : new TypeError('the relay node did not answer')
}

/** A session on the node: every request there, a failure the seal's to recover from. */
async function onTheNode(line: OnNode, machineId: string, init: RequestInit, folded: Readonly<Record<string, string>>): Promise<Response> {
  const settled = await atNode(line, init, folded)
  if (settled === null) throw new TypeError('no pass for the relay node this session is on')
  if (settled.kind === 'answer') return settled.response
  markRelayNodeUnhealthy(machineId, line.node.id)
  return asItCame(settled)
}

export function relayNodeLine(registry: Fetch): Fetch {
  let line: Line = { kind: 'open' }

  /** The first sealed request: the node if it may and it answers, else the registry for the whole session. */
  const decide = async (machineId: string, input: RequestInfo | URL, init: RequestInit, folded: Readonly<Record<string, string>>): Promise<Response> => {
    const picked = relayNodeFor(machineId)
    const onNode: OnNode | null = picked === null ? null : { kind: 'node', ...picked }
    const settled = onNode === null ? null : await atNode(onNode, init, folded)
    if (onNode !== null && settled !== null) {
      if (settled.kind === 'answer') {
        line = onNode
        return settled.response
      }
      markRelayNodeUnhealthy(machineId, onNode.node.id)
      if (!replayable(init.body)) return asItCame(settled)
      discard(settled.response)
    }
    line = { kind: 'registry' }
    return registry(input, init)
  }

  return async (input, init = {}) => {
    const relay = machineScope().relay
    const folded = relay === null ? null : relayAtOneAddress(String(input), relay.origin)
    const route = folded?.headers[RELAY_ROUTE_HEADER]
    if (folded === null || route === undefined || !isSealedRelayRoute(route) || line.kind === 'registry') return registry(input, init)
    const machineId = folded.headers[RELAY_MACHINE_HEADER]
    if (line.kind === 'node') return onTheNode(line, machineId, init, folded.headers)
    return decide(machineId, input, init, folded.headers)
  }
}
