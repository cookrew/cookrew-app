import { randomUUID } from 'node:crypto'
import { readJsonBody } from './http'
import { asking, refuse, signedIn, v2Json, type V2Context } from './v2-http'
import {
  RELAY_REVOKED_WINDOW_MS,
  currentFeed,
  readRelayPassAsk,
  relayFeed,
  relayPassClaims,
  type RelayFeed,
  type RelayPassFeature,
  type RelayPassRefusal
} from './v2-relay-pass'

/**
 * THE TWO RELAY ROUTES.
 *
 * POST /v2/me/relay-pass   { node, role: 'line' | 'caller' }
 *                          → 201 { pass, exp, node, role, origin }
 *
 * `origin` is where that node answers, when the operator listed it as
 * `id=https://origin` in COOKREW_RELAY_NODES; null when it listed the id
 * alone. Only ever the configured value: no origin, host or address the
 * asker sends is read, echoed or checked.
 *
 * A signed-in device asks for a pass to ONE standalone relay of the operator's
 * list (v2-relay-pass.ts says what the pass holds and why). The session comes
 * as a Bearer and nothing else: a pass is a credential handed back in the
 * body, so no cookie a browser attached on somebody's behalf may buy one.
 *
 *   off (no relay nodes) or the auth host      404 not_found
 *   too many asks from one address             429 rate_limited (before any signature is checked)
 *   a body that is not { node, role }          400 malformed (413 when large)
 *   no session, an ended one, a pending phone  401 unauthenticated
 *   more than a few a minute from one device   429 rate_limited
 *   a node not on the list                     404 unknown_relay
 *   a console page asking for a line           403 console_scope
 *   a line asked for by a device that is no machine  403 not_machine
 *   the relay feed is withdrawn (fail closed)  503 relay_revocations_full
 *
 * THE BODY IS READ FIRST, the session checked and the pass signed after, in one
 * synchronous step: nothing can be taken back between the check and the
 * signature, so a pass's iat is never later than a revocation of what it names
 * — which is what the feed's window is computed from.
 *
 * GET /v2/relay/keys — the relay's revocation feed (v2-relay-pass.ts). Anyone
 * may read it, as anyone may read /v2/keys: a public key and opaque ids.
 * Limited per address, and built at most once per cache period, so a stranger
 * asking often costs one cached answer.
 *
 * The console reaches the pass route by its allow-list (console-scope.ts) and
 * gets a caller pass at most: the same reach its session has on the relay path
 * the registry mounts itself.
 */

const BODY_MAX = 4 * 1024

const SAID: Record<RelayPassRefusal, { status: number; message: string }> = {
  unknown_relay: { status: 404, message: 'There is no such relay. Ask for one by the node id the registry lists.' },
  console_scope: { status: 403, message: 'The console reaches machines as a caller. A line is a machine’s own.' },
  not_machine: { status: 403, message: 'Only a machine of the account holds a line. Ask for a caller pass instead.' },
  bad_device: { status: 400, message: 'This device’s id cannot name a line. Sign in again on this device.' },
  expired: { status: 401, message: 'This session has ended. Sign in again.' }
}

const FULL = 'Relays are refusing every pass for a few minutes while a burst of sign-outs drains. Try again shortly.'

const say = (ctx: V2Context, reason: RelayPassRefusal): void =>
  v2Json(ctx.response, SAID[reason].status, { error: reason, message: SAID[reason].message })

const feedFor = (ctx: V2Context, feature: RelayPassFeature): RelayFeed => {
  const now = ctx.v2.now()
  return currentFeed(
    feature,
    () =>
      relayFeed({
        jwk: ctx.v2.tokens.publicKeyJwk(),
        kid: ctx.v2.tokens.relayKeyId(),
        revocations: ctx.v2.accounts.revokedSince(now - RELAY_REVOKED_WINDOW_MS),
        now
      }),
    now
  )
}

/** Answers true when it claimed the request: /v2/me/relay-pass and /v2/relay/keys are this file's alone. */
export function handleRelayPassRoute(ctx: V2Context, rest: readonly string[]): boolean {
  const pass = rest.length === 2 && rest[0] === 'me' && rest[1] === 'relay-pass'
  const feed = rest.length === 2 && rest[0] === 'relay' && rest[1] === 'keys'
  if (!pass && !feed) return false
  const feature = ctx.v2.relayPasses
  const method = ctx.method === 'HEAD' ? 'GET' : ctx.method
  if (feature === null || ctx.via === 'auth' || method !== (pass ? 'POST' : 'GET')) {
    refuse(ctx.response, 404, 'not_found')
    return true
  }
  if (feed) answerFeed(ctx, feature)
  else void issueRelayPass(ctx, feature)
  return true
}

function answerFeed(ctx: V2Context, feature: RelayPassFeature): void {
  if (!feature.feedLimiter.take(`relay-feed|${asking(ctx)}`)) return refuse(ctx.response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
  v2Json(ctx.response, 200, feedFor(ctx, feature).body)
}

async function issueRelayPass(ctx: V2Context, feature: RelayPassFeature): Promise<void> {
  const { v2, response } = ctx
  if (!feature.askLimiter.take(`relay-ask|${asking(ctx)}`)) return refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
  const body = await readJsonBody(ctx.request, BODY_MAX)
  // ── from here to the signature, nothing awaits ──
  if (!body.ok) return refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
  // A console's kind of session is taken (its allow-list let it this far); a pending phone's is not.
  const signed = signedIn(ctx.request, v2, 'bearer', { console: true })
  if (signed === null) return refuse(response, 401, 'unauthenticated')
  const { account, claims, device } = signed
  if (!feature.limiter.take(`relay-pass|${device.id}`)) return refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
  const ask = readRelayPassAsk(body.value)
  if (ask === null) return refuse(response, 400, 'malformed')
  // A relay reading the feed admits no pass while it is withdrawn: minting one would only mislead the asker.
  if (!feedFor(ctx, feature).complete) {
    return v2Json(response, 503, { error: 'relay_revocations_full', message: FULL }, { 'retry-after': '60' })
  }
  const built = relayPassClaims({
    account,
    device,
    claims,
    sitting: v2.accounts.session(account.username, claims.jti)?.sitting ?? claims.jti,
    ask,
    nodes: feature.nodes,
    now: v2.now(),
    jti: randomUUID(),
    kid: v2.tokens.relayKeyId()
  })
  if (!built.ok) return say(ctx, built.reason)
  const pass = v2.tokens.mintRelayPass(built.claims)
  // The origin is the operator's, looked up by the node id the allow-list just accepted; nothing of the body reaches it.
  const origin = feature.origins.get(ask.node) ?? null
  v2Json(response, 201, { pass, exp: built.claims.exp, node: ask.node, role: ask.role, origin })
}
