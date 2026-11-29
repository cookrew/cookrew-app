import { asking, refuse, signedIn, v2Json, type V2Context } from './v2-http'
import type { RelayPassFeature } from './v2-relay-pass'

/**
 * GET /v2/me/relay-nodes   → 200 { nodes: [{ id, origin }] }
 *
 * Which standalone relays a signed-in device may ask a pass for
 * (v2-relay-pass-route.ts), and where each answers. A desktop holds its second
 * line at the first of them (src/main/relay-pass-line-auto.ts) instead of
 * waiting for its owner to name one.
 *
 * ONLY THE OPERATOR'S LIST (COOKREW_RELAY_NODES), and of it only the entries
 * written `id=https://origin`: a node listed by id alone has no address the
 * registry will vouch for, so it is left out rather than given a guessed one.
 * Sorted by id, so every Mac of a fleet picks the same first node. Nothing the
 * request carries reaches the answer.
 *
 *   off (no relay nodes), the auth host, any other method   404 not_found
 *   too many asks from one address                          429 rate_limited (before any signature is checked)
 *   no session, an ended one, a pending phone, a cookie     401 unauthenticated
 *   more than the pass route's rate from one device         429 rate_limited
 *
 * The session is a Bearer and nothing else, like the pass route: a cookie a
 * browser attached on somebody's behalf learns nothing here. A console page's
 * session is taken (console-scope.ts lists the route): the list is no more
 * than the pass route already answers it, one node at a time.
 *
 * Uncacheable: v2Json answers `private, no-store`, as every /v2 answer is.
 * The limiters are the pass route's own, counted under keys of their own, so a
 * line asking which node to hold never spends the passes it then needs.
 */

export const RELAY_NODES_PATH = '/v2/me/relay-nodes'

/** The configured nodes that have an origin, sorted by id. */
export const relayNodeList = (feature: RelayPassFeature): { id: string; origin: string }[] =>
  [...feature.origins].map(([id, origin]) => ({ id, origin })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

/** Answers true when it claimed the request: /v2/me/relay-nodes is this file's alone. */
export function handleRelayNodesRoute(ctx: V2Context, rest: readonly string[]): boolean {
  if (!(rest.length === 2 && rest[0] === 'me' && rest[1] === 'relay-nodes')) return false
  const feature = ctx.v2.relayPasses
  const method = ctx.method === 'HEAD' ? 'GET' : ctx.method
  if (feature === null || ctx.via === 'auth' || method !== 'GET') {
    refuse(ctx.response, 404, 'not_found')
    return true
  }
  answerNodes(ctx, feature)
  return true
}

function answerNodes(ctx: V2Context, feature: RelayPassFeature): void {
  const { response } = ctx
  const busy = { 'retry-after': '60' }
  if (!feature.askLimiter.take(`relay-nodes-ask|${asking(ctx)}`)) return refuse(response, 429, 'rate_limited', undefined, busy)
  const signed = signedIn(ctx.request, ctx.v2, 'bearer', { console: true })
  if (signed === null) return refuse(response, 401, 'unauthenticated')
  if (!feature.limiter.take(`relay-nodes|${signed.device.id}`)) return refuse(response, 429, 'rate_limited', undefined, busy)
  v2Json(response, 200, { nodes: relayNodeList(feature) })
}
