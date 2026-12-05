// DEPRECATED (owner, 2026-12-05): there are no served agents and nothing in use
// spawns one. This module stays only until the served code is removed; do not
// build on it. Name-reach (ask-reach.ts) no longer treats served callers apart.
import { createHash } from 'node:crypto'
import { validateCallPrompt } from './call-prompt'
import { safeCallReply } from './call-reply'
import type { ServedTemplate } from './session-served'
import { ACCOUNT_SUB_PREFIX, type ServedCallers } from './served-callers'
import type { RegistryTokenVerifier } from './registry-token'
import type { V2CallIdentity, V2CallTokenVerifier } from './v2-call-token'
import { noSeatSentence } from '../shared/seats'
import { pageTurns, wireTurns, type TurnPageRequest, type TurnRecord } from '../shared/turn'
import type {
  TraceBoundaryMarker,
  TraceIndexEntry,
  TraceIndexRequest,
  TracePageRequest
} from '../shared/trace-blocks'
import {
  SERVED_SESSION_END_PATH,
  SERVED_TRANSCRIPT_PATHS,
  type ServedTracePage,
  type ServedTranscriptPath,
  type ServedTurnsWireResponse
} from '../shared/served-transcript'
import {
  MKT_GATE,
  MKT_SVC,
  fillCopy
} from '../shared/marketplace-copy'
import {
  servedPaymentRails,
  type ServedPaymentRail
} from '../shared/served-payment-rails'

/**
 * THE SERVED CREW's public face and gate, over HTTP — the caller side of
 * share-on-save. Mounted at a served slug (a slug no live workspace holds),
 * these are the only routes a stranger meets:
 *
 *   GET  /crew                → the public face (name, door, price, version)
 *   POST /api/call/challenge  → a nonce (sign-in starts here; discloses nothing)
 *   POST /api/call/assert     → sign in / sign UP (TOFU) → Bearer token
 *   POST /ask                 → the product: 401/403/402 → mint or reuse → the
 *                               conductor answers. 402 fires only at session
 *                               START (per-session price), so R5 holds — no
 *                               conversation is ever interrupted for money.
 *   GET  /turns + /trace/*    → that credential subject's own open session;
 *                               no session or terminal id is accepted.
 *
 * PURE OVER ITS DEPS. No http types here: the mobile-server adapter feeds
 * (method, path, headers, body) and writes the returned descriptor, so every
 * branch is testable without a socket. Payment and transcript reads both stay
 * behind narrow seams so the gate knows neither rail nor harness format.
 */

export interface ServedResponse {
  status: number
  headers?: Record<string, string>
  body: unknown
}

export interface CrewFace {
  name: string
  /** The identity the sign-in payload binds to. Public — it IS the address. */
  serviceId: string
  slug: string
  /** The public address the caller pastes into Cookrew's + IMPORT. */
  address: string
  version: number
  access: 'account' | 'paid'
  priceUsd?: string
  /** The door — the orch's display name. The roster behind it is never listed. */
  door: string
  agents: number
  /** Stable identifiers only; quote/config details never enter surface data. */
  paymentRails: readonly ServedPaymentRail[]
}

export type Settle = 'ok' | 'refused' | 'unverifiable'

export interface ServedEndpointDeps {
  issuer: {
    challenge(binding: string): string
    consumeChallenge(value: string, binding?: string): boolean
    mint(sub: string, scope: string): string
    verifyToken(token: string): { sub: string; workspace: string } | null
    /** Whether mint() can answer NOW, without waiting. Absent means always. */
    ready?(): boolean
  }
  callers: ServedCallers
  /**
   * THE DOOR'S PUBLISHED NAME — `@handle/team` — or null when this door is
   * not on the relay. A registry token is minted for exactly one name, so a
   * door without one has nothing a token could be for and refuses them all.
   */
  doorName?(template: ServedTemplate): string | null
  /** Sign-in with a cookrew.dev token; absent means the door takes keys only. */
  registryTokens?: RegistryTokenVerifier
  /**
   * IDENTITY v2 — sign in with an ACCOUNT and, at a paid door, a SEAT.
   *
   * Beside `registryTokens` rather than replacing it: a v1 token and a v2
   * token are two wire contracts that overlap in nothing but their shape, and
   * phase 6 is where the old one retires. Absent means this door does not
   * take v2 tokens yet, which is a 401 like any other unreadable credential.
   */
  v2Tokens?: V2CallTokenVerifier
  /**
   * A v2 caller was admitted. Told to main so the owner's canvas can put a
   * face on them (D7) — the username, the device kind and the seat that let
   * them in are all in the token and nowhere else, so this is the only moment
   * they can be recorded.
   */
  onV2Seated?(seated: V2Seated): void
  /**
   * MONEY MOVED, at this door, for this caller. Fires once, immediately after
   * a settle returns 'ok' and before the caller is admitted — the moment the
   * 402 is paid, which is the only moment a seat can be reported to
   * cookrew.dev as bought (seat-settle.ts). Never fires for a refused or an
   * unverifiable settlement: a seat is a receipt, not an attempt.
   */
  onPaid?(paid: DoorPayment): void
  admit(serviceId: string, sub: string): Promise<{ workspaceId: string; sessionId: string; created: boolean }>
  /** Does this account hold an OPEN session? Open = already paid for. */
  hasOpenSession(serviceId: string, sub: string): boolean
  /**
   * IS THIS CALLER ENTITLED WITHOUT PAYING — the seat their sign-in named, or
   * the fact that they own the door. A seat is the entitlement (G1: the price
   * is "a seat"), granted by the owner or bought once at the 402, and it is
   * not charged again per session. Absent means the door records nothing and
   * every new session is quoted, which is exactly what it did before seats.
   */
  entitled?(serviceId: string, sub: string): boolean
  /**
   * END the caller's open session and DESTROY what was minted for it — the
   * workspace on the owner's canvas, its terminals, its sandbox. The caller
   * said "end this session"; a workspace that outlives that is a stranger's
   * agents left running on the owner's machine with nobody to talk to.
   * Returns false when the caller has no open session.
   */
  endSession(serviceId: string, sub: string): boolean
  conductorFor(sessionId: string): string | null
  /** Run the prompt against the conductor's terminal; resolves to raw output. */
  ask(conductorId: string, prompt: string): Promise<string>
  /** Resolve from verified subject only; no session id ever arrives over HTTP. */
  sessionForCaller(
    serviceId: string,
    sub: string
  ): { conductorId: string | null } | null
  /** Real parser-derived turns for the resolved session's orch. */
  turns: { history(terminalId: string): TurnRecord[] }
  /** Registry-driven trace blocks for that same orch/session file. */
  traces: {
    index(terminalId: string, request?: TraceIndexRequest): Promise<TraceIndexEntry[]>
    boundaryMarkers(terminalId: string): Promise<TraceBoundaryMarker[]>
    page(terminalId: string, request?: TracePageRequest): Promise<ServedTracePage>
  }
  /**
   * May this service mint ANOTHER session under the owner's grant (R30 G2)?
   *
   * The owner's budget, not the caller's payment — a paid door and a lent key
   * bound two different people's spending, and collapsing them would let a
   * caller buy their way past a limit the owner set on their own credential.
   * True when nothing was lent: a crew that needs no key has no budget to
   * exceed.
   */
  grantBudget: { allowsNewSession(serviceId: string): boolean }
  /**
   * The payment rail, behind a seam the gate never sees through.
   *
   * ASYNC because a real rail is: verifying money has moved means asking
   * something outside this process. The three answers are all this surface
   * knows, and they are about FAULT, not mechanism — see x402-rail.ts.
   */
  settle(payment: string, amountUsd: string): Promise<Settle>
  /**
   * The 402 body: what this crew costs, in whatever shape the rail speaks.
   *
   * Also behind the seam. The quote used to be built here with `chain: 'dev'`
   * baked in, which meant the gate DID know the rail — swapping x402 for
   * anything else would have edited gate logic. Returns null when the price
   * cannot be quoted, which is a 503: our misconfiguration, not the caller's
   * problem, and admitting free would be worse.
   */
  paymentTerms(template: ServedTemplate): unknown | null
  crewFace(template: ServedTemplate): Omit<CrewFace, 'paymentRails'>
}

const json = (status: number, body: unknown, headers?: Record<string, string>): ServedResponse =>
  headers ? { status, headers, body } : { status, body }

const html = (body: string): ServedResponse => ({
  status: 200,
  headers: {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff'
  },
  body
})

const escapeHtml = (value: string | number): string =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

function publicCrewFace(deps: ServedEndpointDeps, template: ServedTemplate): CrewFace {
  const paymentRails =
    template.access === 'paid' ? servedPaymentRails(deps.paymentTerms(template)) : []
  return { ...deps.crewFace(template), paymentRails }
}

/** Static public face at the address the owner hands to a caller. */
export function renderServedCrewFace(face: CrewFace, paymentReceived: boolean): string {
  const copy = (template: string, vars: Readonly<Record<string, string | number>> = {}): string =>
    escapeHtml(fillCopy(template, vars))
  const railRows = face.paymentRails
    .map((rail) => {
      const title =
        rail === 'x402'
          ? MKT_SVC['mkt.svc.pay.x402.title']
          : MKT_SVC['mkt.svc.pay.stripe.title']
      const body =
        rail === 'x402'
          ? MKT_SVC['mkt.svc.pay.x402.body']
          : MKT_SVC['mkt.svc.pay.stripe.body']
      return `<li><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></li>`
    })
    .join('')
  const paidReady = face.access === 'paid' && railRows.length > 0
  const ways =
    face.access !== 'paid'
      ? ''
      : paidReady
        ? `<section class="ways"><h2>${copy(MKT_SVC['mkt.svc.pay.title'])}</h2><p class="price">${copy(
            MKT_SVC['mkt.svc.price.usd'],
            { price: face.priceUsd ?? '' }
          )}</p><ul>${railRows}</ul></section>`
        : `<section class="availability"><h2>${copy(
            MKT_SVC['mkt.svc.availability.title']
          )}</h2><p class="unavailable">${copy(MKT_SVC['mkt.svc.pay.none'])}</p></section>`
  const open =
    face.access === 'account' || paidReady
      ? `<section class="open"><h2>${copy(MKT_SVC['mkt.svc.open.title'])}</h2>${
          face.access === 'account'
            ? `<p class="price">${copy(MKT_SVC['mkt.svc.price.free'])}</p>`
            : ''
        }<p>${copy(
          face.access === 'account'
            ? MKT_SVC['mkt.svc.open.account']
            : MKT_SVC['mkt.svc.open.paid'],
          { orch: face.door }
        )}</p><span class="address-label">${copy(
          MKT_SVC['mkt.svc.open.address']
        )}</span><code class="address">${escapeHtml(face.address)}</code></section>`
      : ''
  const received = paymentReceived
    ? `<p class="received" role="status">${copy(MKT_SVC['mkt.svc.payment.received'])}</p>`
    : ''

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy(MKT_SVC['mkt.svc.document.title'], { templateName: face.name })}</title>
<style>
:root{color-scheme:light dark;--bg:#f3f4f1;--paper:#fff;--ink:#181b1e;--muted:#60676f;--line:#d8dadd;--accent:#146c43;--mark:#f1b84b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(680px,calc(100% - 32px));margin:clamp(28px,8vh,88px) auto;padding:0 0 48px}header{border-top:5px solid var(--ink);padding:22px 0 20px;border-bottom:1px solid var(--line)}
.eyebrow{margin:0 0 8px;color:var(--accent);font:700 12px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace}.eyebrow,.meta{text-transform:uppercase}
h1{margin:0;font-size:clamp(30px,7vw,50px);line-height:1.08;letter-spacing:0}.meta{margin:10px 0 0;color:var(--muted);font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.received{margin:18px 0 0;padding:12px 14px;border-left:4px solid var(--accent);background:color-mix(in srgb,var(--accent) 9%,var(--paper));font-weight:700}
.intro,.ways,.availability,.open{padding:24px 0;border-bottom:1px solid var(--line)}.intro p,.open p{margin:0 0 12px}.intro p:last-child,.open p:last-of-type{margin-bottom:0}.price{font-weight:700}
h2{margin:0 0 12px;font-size:15px}ul{list-style:none;margin:0;padding:0}li{display:grid;grid-template-columns:minmax(74px,110px) 1fr;gap:18px;padding:14px 0;border-top:1px solid var(--line)}
li strong{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--accent)}li span{color:var(--muted)}.unavailable{margin:0;color:var(--muted)}
.address-label{display:block;margin-top:18px;color:var(--muted);font:700 11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase}.address{display:block;margin-top:6px;padding:12px 14px;border:1px solid var(--line);background:var(--paper);font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere;user-select:all}
@media(prefers-color-scheme:dark){:root{--bg:#111416;--paper:#191d20;--ink:#f1f2ee;--muted:#a9b0b6;--line:#353a3e;--accent:#61c996;--mark:#edbd60}}
@media(max-width:460px){li{grid-template-columns:1fr;gap:4px}}
</style></head><body><main><header><p class="eyebrow">${copy(MKT_SVC['mkt.svc.eyebrow'])}</p>
<h1>${escapeHtml(face.name)}</h1><p class="meta">${copy(MKT_SVC['mkt.svc.byline.served'], {
    n: face.agents,
    version: `V${face.version}`
  })}</p>${received}</header>
<section class="intro"><p>${copy(MKT_SVC['mkt.svc.what'], { orch: face.door })}</p><p>${copy(MKT_SVC['mkt.svc.yours'])}</p></section>
${ways}${open}</main></body></html>`
}

/*
 * devSettle USED TO LIVE HERE, and it is deliberately gone rather than merely
 * unwired: it admitted any string starting 'tx-', so anything that could reach
 * the gate could buy a crew with a word. Leaving it exported would leave that
 * one line — `settle: devSettle` — available to anyone wiring this surface in a
 * hurry, and the failure would be silent and free.
 *
 * The real rail is x402-rail.ts. Tests supply their own stub against the
 * `settle` seam, which is what a seam is for.
 */

/**
 * Handle one request addressed at a served slug. Returns null for a path this
 * surface does not own (the caller 404s it); otherwise the full answer.
 */
export async function handleServedRoute(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  method: string,
  pathname: string,
  input: {
    headers: Record<string, string | undefined>
    body: unknown
    query?: Readonly<Record<string, string | undefined>>
  }
): Promise<ServedResponse | null> {
  const { serviceId } = template

  if (method === 'GET' && pathname === '/') {
    return html(
      renderServedCrewFace(publicCrewFace(deps, template), input.query?.payment === 'received')
    )
  }

  if (method === 'GET' && pathname === '/crew') {
    // The public face — the import sheet's preview. Free to read: it is exactly
    // what the owner chose to publish, and nothing else.
    return json(200, publicCrewFace(deps, template))
  }

  if (method === 'POST' && pathname === '/api/call/challenge') {
    return json(200, { challenge: deps.issuer.challenge(serviceId) })
  }

  if (method === 'POST' && pathname === '/api/call/assert') {
    const body = (input.body ?? {}) as Record<string, unknown>
    // A TOKEN MUST BE MINTABLE BEFORE ANYTHING IS SPENT OR BOUND. The first
    // assert binds a name to a key for good; a door that bound it and then
    // could not mint (on Windows the signing key is proven off the request
    // path, call-credential.ts) left the holder refused on every retry. 503 is
    // "not yet": the caller keeps its key and tries again.
    if (deps.issuer.ready?.() === false) return json(503, { reason: 'starting' })
    // THREE SIGN-INS, ONE VERB, and the body picks which. Each is exclusive —
    // a token beside a key is two claims about who is knocking — so the field
    // that is present decides, and the other paths are left byte-identical.
    if ('v2Token' in body) return v2Assert(deps, template, body)
    if ('registryToken' in body) return registryAssert(deps, template, body)
    const result = deps.callers.assert(
      serviceId,
      (input.body ?? {}) as Record<string, unknown>,
      (value) => deps.issuer.consumeChallenge(value, serviceId)
    )
    // One 401 for every failure — which half of a forgery was wrong is not
    // something a stranger gets to learn (the ceremony's own rule).
    if (!result.ok) return json(401, {})
    try {
      return json(200, { ok: true, token: deps.issuer.mint(result.sub, serviceId) })
    } catch {
      // Bound by THIS request and not answered: unbound, so the same key (or,
      // if it is lost, a new one) can take the name when the door is ready.
      if (result.enrolled) deps.callers.forget(serviceId, result.sub, body.jwk)
      return json(503, { reason: 'starting' })
    }
  }

  if (method === 'POST' && pathname === '/ask') {
    return askRoute(deps, template, input)
  }

  if (method === 'POST' && pathname === SERVED_SESSION_END_PATH) {
    // The same 401/403 bearer scope as every caller route; the session is
    // the credential subject's own, never one named on the wire.
    const auth = authorizeCaller(deps, template, input.headers)
    if (!auth.ok) return auth.response
    return deps.endSession(serviceId, auth.claims.sub) ? json(200, { ended: true }) : json(404, {})
  }

  if (
    method === 'GET' &&
    Object.values(SERVED_TRANSCRIPT_PATHS).includes(pathname as ServedTranscriptPath)
  ) {
    return transcriptRoute(deps, template, pathname as ServedTranscriptPath, input)
  }

  return null
}

/**
 * The second sign-in: a registry token, no key. The body is that ONE field —
 * a token beside a sub or a challenge is two claims about who is knocking,
 * and a gate that picked one would be choosing which story to believe.
 * The seated sub is `acct-<handle>`, the namespace served-callers refuses to
 * the key path, so a registry caller and a key caller can never share a
 * session directory.
 */
async function registryAssert(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  body: Record<string, unknown>
): Promise<ServedResponse> {
  const token = body.registryToken
  const name = deps.doorName?.(template) ?? null
  if (Object.keys(body).length !== 1 || typeof token !== 'string' || name === null) {
    return json(401, {})
  }
  const verified = (await deps.registryTokens?.verify(token, name)) ?? null
  if (verified === null) return json(401, {})
  return json(200, {
    ok: true,
    token: deps.issuer.mint(`${ACCOUNT_SUB_PREFIX}${verified.sub}`, template.serviceId)
  })
}

/** What a v2 sign-in put at the door, for the surfaces that draw people. */
export interface V2Seated {
  serviceId: string
  /** The door-side account id: `acct-<username>`. */
  sub: string
  username: string
  dev: string
  /**
   * The seat that admitted them, or null. The SOURCE is deliberately not here:
   * a token says which seat, never how it was come by, and inventing a value
   * would put a guess on the owner's canvas. door-seats.ts resolves it against
   * the team's real seat list, where the answer actually lives.
   */
  seat: string | null
  /** The owner of the door, who is entitled at their own team by no seat at all. */
  owner?: boolean
}

/** One settled payment at this door, named by who made it. */
export interface DoorPayment {
  serviceId: string
  /** The door-side account id that paid — `acct-<username>` for a v2 caller. */
  sub: string
  /** Which rail moved the money. */
  by: 'stripe' | 'x402'
  /** The rail's own reference, so a settle can be traced back to a charge. */
  receipt: string
  amountUsd: string
}

/**
 * WHICH RAIL MOVED THE MONEY, read off the caller's own X-Payment envelope.
 *
 * The gate itself still knows no rail — this is the payment-rails dispatch
 * rule restated for a LABEL, not for a decision: a Stripe envelope is base64
 * JSON naming `rail: 'stripe'`, and everything else on this seam is x402.
 * Getting the label wrong costs a wrong word on a receipt at cookrew.dev; it
 * cannot admit or refuse anybody, which is why it is allowed to be a guess.
 */
export function paymentRailOf(payment: string): 'stripe' | 'x402' {
  try {
    const value: unknown = JSON.parse(Buffer.from(payment, 'base64').toString('utf8'))
    return (value as { rail?: unknown } | null)?.rail === 'stripe' ? 'stripe' : 'x402'
  } catch {
    return 'x402'
  }
}

/**
 * The rail's own reference for this payment — a `cs_…` Checkout id, or a hash
 * of the x402 envelope. NEVER the envelope itself: it carries the caller's
 * signed authorization, and a receipt is filed at cookrew.dev.
 */
export function paymentReceiptOf(payment: string): string {
  try {
    const value: unknown = JSON.parse(Buffer.from(payment, 'base64').toString('utf8'))
    const session = (value as { session?: unknown } | null)?.session
    if (typeof session === 'string' && /^cs_[A-Za-z0-9_]+$/.test(session)) return session
  } catch {
    // Not a Stripe envelope; fall through to the digest.
  }
  return `x402:${createHash('sha256').update(payment).digest('base64url').slice(0, 32)}`
}

/** The owner's handle, out of the door's published `@handle/team`. */
export function doorOwnerOf(name: string): string {
  return name.slice(1).split('/')[0] ?? ''
}

/**
 * THE v2 SIGN-IN — an account, and at a paid door a SEAT.
 *
 * The ladder, in the architecture note's order: 401 (this returns it for any
 * token it cannot read), then 403 for a paid door the caller holds no seat at,
 * and only then the 402 — which lives in `gateCaller`, at session start, as it
 * always has. Nothing here takes money; a seat is bought at the 402 and
 * reported to cookrew.dev afterwards (seat-settle.ts).
 *
 * ABSENCE IS NOT A WILDCARD. A token with no `seat` claim is a person who was
 * not admitted by a seat — never "a seat we could not read". The registry only
 * ever puts a seat in a token it minted from one, so the two cases the door
 * must let through without one are named explicitly: the OWNER of the door
 * (their own team is not something they buy into) and a FREE team, where
 * signing in IS the gate (P7).
 *
 * THE SEATED IDENTITY IS THE USERNAME. `acct-<username>` — the same namespace
 * the v1 registry path seats into and the one served-callers refuses to
 * key-based subs, so @mira the account and 'mira' the key-holder can never
 * share a session directory. The prefix is required because the key namespace
 * is the older tenant of that string; the identity is the username, and the
 * prefix is how it is spelled where a path segment is what it becomes.
 */
async function v2Assert(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  body: Record<string, unknown>
): Promise<ServedResponse> {
  const token = body.v2Token
  const name = deps.doorName?.(template) ?? null
  if (Object.keys(body).length !== 1 || typeof token !== 'string' || name === null) {
    return json(401, {})
  }
  const verified: V2CallIdentity | null = (await deps.v2Tokens?.verify(token, name)) ?? null
  if (verified === null) return json(401, {})

  const owner = doorOwnerOf(name)
  const isOwner = owner !== '' && verified.username === owner
  // NO SEAT IS NOT A REFUSAL HERE ANY MORE. The 402 is where a seat is bought
  // — with the owner's own keys, reported back to cookrew.dev as `bought` —
  // and this rung used to refuse an unseated token before it could get there.
  // With the registry refusing to mint one in the first place, "Buy a seat"
  // was a dead button on every surface. An unseated caller is admitted as far
  // as the money rung and no further: the Bearer minted here opens nothing
  // until gateCaller has been paid, and the sign-in is recorded UNSEATED so
  // that rung knows to quote them (the sentence, noSeatSentence, is now the
  // surfaces' to show beside the two ways in).

  const sub = `${ACCOUNT_SUB_PREFIX}${verified.username}`
  deps.onV2Seated?.({
    serviceId: template.serviceId,
    sub,
    username: verified.username,
    dev: verified.dev,
    seat: verified.seat,
    ...(isOwner ? { owner: true } : {})
  })
  return json(200, {
    ok: true,
    token: deps.issuer.mint(sub, template.serviceId),
    // The caller's own UI names who it just opened the line as, without a
    // second round trip for a fact it has already proved.
    account: verified.username,
    seat: verified.seat
  })
}

export type CallerClaims = { sub: string; workspace: string }

/**
 * Identity alone: the 401/403 rungs, no budget and no money. The caller's
 * input routes gate on THIS — they prove their session with an open-session
 * lookup, and running the money rung there would settle a presented payment
 * for a session those routes never mint.
 */
export function identifyCaller(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  headers: Record<string, string | undefined>
): { ok: true; claims: CallerClaims } | { ok: false; response: ServedResponse } {
  return authorizeCaller(deps, template, headers)
}

function authorizeCaller(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  headers: Record<string, string | undefined>
): { ok: true; claims: CallerClaims } | { ok: false; response: ServedResponse } {
  const auth = headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null
  const claims = token === null ? null : deps.issuer.verifyToken(token)
  if (claims === null) {
    // THE CHALLENGE HALF IS THE DIRECT WALK's (identity v3, clean start). A
    // door the directory lists is entered with an account token minted at
    // cookrew.dev, and a nonce beside that realm would be an invitation to
    // the key ceremony this door no longer offers there. An unlisted door
    // (no published name) keeps it: the key is the only way in.
    const listed = (deps.doorName?.(template) ?? null) !== null
    const realm = `Cookrew realm="${template.slug}"`
    return {
      ok: false,
      response: json(401, {}, {
        'www-authenticate': listed
          ? realm
          : `${realm}, challenge=${deps.issuer.challenge(template.serviceId)}`
      })
    }
  }
  if (claims.workspace !== template.serviceId) {
    return { ok: false, response: json(403, { reason: 'workspace' }) }
  }
  return { ok: true, claims }
}

const queryNumber = (
  query: Readonly<Record<string, string | undefined>> | undefined,
  key: string
): number | undefined => {
  const raw = query?.[key]
  const parsed = raw === undefined ? NaN : Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

async function transcriptRoute(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  pathname: ServedTranscriptPath,
  input: {
    headers: Record<string, string | undefined>
    query?: Readonly<Record<string, string | undefined>>
  }
): Promise<ServedResponse> {
  const auth = authorizeCaller(deps, template, input.headers)
  if (!auth.ok) return auth.response

  const session = deps.sessionForCaller(template.serviceId, auth.claims.sub)
  // The route never accepts a session id. A caller without an open session and
  // a caller guessing somebody else's id therefore receive the same absence.
  if (session === null) return json(404, {})
  if (session.conductorId === null) {
    return json(503, { error: 'the crew transcript is not available — try again shortly' })
  }

  const terminalId = session.conductorId
  if (pathname === SERVED_TRANSCRIPT_PATHS.traceIndex) {
    return json(
      200,
      await deps.traces.index(terminalId, {
        afterIndex: queryNumber(input.query, 'afterIndex')
      })
    )
  }
  if (pathname === SERVED_TRANSCRIPT_PATHS.traceMarkers) {
    return json(200, await deps.traces.boundaryMarkers(terminalId))
  }
  if (pathname === SERVED_TRANSCRIPT_PATHS.trace) {
    return json(
      200,
      await deps.traces.page(terminalId, {
        beforeIndex: queryNumber(input.query, 'beforeIndex'),
        afterIndex: queryNumber(input.query, 'afterIndex'),
        aroundIndex: queryNumber(input.query, 'aroundIndex'),
        limit: queryNumber(input.query, 'limit')
      })
    )
  }

  const request: TurnPageRequest = {
    offset: queryNumber(input.query, 'offset'),
    limit: queryNumber(input.query, 'limit'),
    aroundIndex: queryNumber(input.query, 'aroundIndex'),
    beforeIndex: queryNumber(input.query, 'beforeIndex')
  }
  const paged =
    request.offset !== undefined ||
    request.limit !== undefined ||
    request.aroundIndex !== undefined ||
    request.beforeIndex !== undefined
  // A caller is never sent this machine's `inputs` safety fact (shared/turn.ts · wireTurns).
  const history = wireTurns(deps.turns.history(terminalId))
  const response: ServedTurnsWireResponse = paged ? pageTurns(history, request) : history
  return json(200, response)
}

/**
 * The whole admission ladder short of the prompt: identity (401/403), the
 * owner's grant budget (429, BEFORE the money), the 402 at session start.
 * Shared by /ask and the caller's PTY line — one gate, two doors, so the
 * ladder cannot drift between them.
 */
export async function gateCaller(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  headers: Record<string, string | undefined>
): Promise<{ ok: true; claims: CallerClaims } | { ok: false; response: ServedResponse }> {
  const { serviceId } = template

  // ── identity: shared byte-for-byte with the caller transcript reads ──
  const auth = authorizeCaller(deps, template, headers)
  if (!auth.ok) return auth
  const { claims } = auth

  // ── the owner's grant budget — BEFORE the money, deliberately ──
  //
  // A crew that cannot mint must not quote and must not settle. Checking this
  // after the 402 reads fine and takes a caller's payment for a session that
  // was never going to exist; the order is the whole correctness of it.
  //
  // Only a MINT spends the grant, so only a mint is bounded: a caller with an
  // open session is asking their existing crew a second question, and cutting
  // them off would end a conversation over a limit their message did not move.
  if (
    !deps.hasOpenSession(serviceId, claims.sub) &&
    !deps.grantBudget.allowsNewSession(serviceId)
  ) {
    // 429, not 503: nothing is broken. The owner lent this crew a fixed number
    // of sessions and they are gone — a limit a caller can understand and an
    // owner can raise, so it is named rather than hidden behind "try again
    // shortly", which would be a lie about a wait that never ends.
    return {
      ok: false,
      response: json(429, {
        reason: 'budget',
        error: 'this crew has used up what its owner lent it — ask them to raise it'
      })
    }
  }

  // ── the 402, at session START only — and only for somebody with no seat ──
  //
  // A SEAT IS THE ENTITLEMENT. This rung was written before seats existed and
  // charged every new session; with seats it charged a guest the owner had
  // GRANTED, and charged a buyer again the next time they came — not what "a
  // seat that follows you to any device" means. What the door recorded at
  // sign-in (the token's seat claim, or that this is the owner) settles it.
  const entitled = deps.entitled?.(serviceId, claims.sub) === true
  if (template.access === 'paid' && !entitled && !deps.hasOpenSession(serviceId, claims.sub)) {
    const payment = headers['x-payment']
    if (payment === undefined || payment.length === 0) {
      const terms = deps.paymentTerms(template)
      // A crew we cannot price is not a crew a stranger may use for free.
      if (terms === null) {
        return {
          ok: false,
          response: json(503, {
            reason: 'payment_unavailable',
            error: MKT_GATE['mkt.gate.payment.unavailable']
          })
        }
      }
      return { ok: false, response: json(402, { terms }) }
    }
    const settled = await deps.settle(payment, template.priceUsd ?? '')
    if (settled === 'ok') {
      // THE MOMENT THE 402 IS PAID, and the only one. Reported before the
      // caller is admitted so a registry outage cannot lose the purchase —
      // the settle queue takes it to disk first and to cookrew.dev after.
      deps.onPaid?.({
        serviceId,
        sub: claims.sub,
        by: paymentRailOf(payment),
        receipt: paymentReceiptOf(payment),
        amountUsd: template.priceUsd ?? ''
      })
    }
    if (settled === 'refused') {
      // The accusation voice: the payment is at fault, nothing was charged here.
      return { ok: false, response: json(402, { reason: 'invalid', retryable: false }) }
    }
    if (settled === 'unverifiable') {
      // The apology voice: WE could not check; retrying will not double-charge.
      return { ok: false, response: json(402, { reason: 'unverifiable', retryable: true }) }
    }
  }

  return { ok: true, claims }
}

async function askRoute(
  deps: ServedEndpointDeps,
  template: ServedTemplate,
  input: { headers: Record<string, string | undefined>; body: unknown }
): Promise<ServedResponse> {
  const { serviceId } = template

  const gate = await gateCaller(deps, template, input.headers)
  if (!gate.ok) return gate.response
  const { claims } = gate

  // ── the prompt, refused not stripped ──
  const body = (input.body ?? {}) as Record<string, unknown>
  const verdict = validateCallPrompt(body.prompt)
  if (!verdict.ok) return json(400, { error: verdict.reason })

  // ── mint or reuse, then the one door ──
  const { sessionId, created } = await deps.admit(serviceId, claims.sub)
  const conductorId = deps.conductorFor(sessionId)
  if (conductorId === null) {
    // A minted session with no door is our failure, not the caller's.
    return json(503, { error: 'the crew is not answering — try again shortly' })
  }
  const raw = await deps.ask(conductorId, verdict.text)
  // A reply leaves as TEXT: this lands in someone else's terminal, and pty
  // bytes are a command language (the outbound-injection rule).
  const reply = safeCallReply(raw)
  return json(200, { reply: reply.text, sessionId, created })
}
