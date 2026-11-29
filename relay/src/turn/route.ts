import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { RELAY_SESSION_HEADER } from '../../../src/shared/machine-relay'
import { v2Json } from '../answer'
import { RELAY_CORS_MAX_AGE, RELAY_PRIVATE } from '../canvas-policy'
import { relayRefuse } from '../copy'
import type { CanvasGate } from '../gate'
import type { TurnCredentials } from './credentials'
import { createRateLimiter, type RateLimiter, type RateVerdict } from './rate'
import type { TurnStatus } from './supervisor'

/**
 * GET /v1/turn: TURN CREDENTIALS FOR A CALLER THE RELAY ADMITS.
 *
 * Admitted exactly as the relay path admits a caller (canvas.ts · proxy): a
 * caller pass in the relay's own header, never Authorization, no cookie. The
 * page rule is the relay path's too (canvas.ts · originVerdict): no Origin is
 * an app; the console's origin is answered with CORS; any other page is
 * refused before a pass is read.
 *
 * What is answered is a credential coturn will check against its own copy of
 * the secret (credentials.ts), counted against the caller's ACCOUNT. The
 * secret is not in it, and nothing here can be asked for it.
 *
 * HOW OFTEN: at most turn.devicePerMinute to one device and
 * turn.accountPerMinute to one account across all its devices (rate.ts),
 * counted only for a pass that verifies; past either, 429 with how long to
 * wait. A refusal by one spends nothing of the other.
 *
 * turn.localCredentials (off by default) is for one machine and a test page:
 * a request from loopback that carries no pass is answered for the account
 * and device "local". A pass that is there and does not verify is still refused.
 */

/** Who credentials are for: the account they count against, and the device asking. */
export interface TurnHolder {
  readonly account: string
  readonly device: string
}

export interface TurnDesk {
  status(): TurnStatus
  available(): boolean
  issue(holder: TurnHolder): TurnCredentials
}

export const LOCAL_DEVICE = 'local'
const RETRY_AFTER_S = '30'

export const isLoopbackAddress = (address: string | undefined): boolean =>
  address !== undefined && (address === '::1' || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address))

type OriginVerdict = { readonly ok: true; readonly cors: Record<string, string> } | { readonly ok: false }

/** canvas.ts · originVerdict, for this route: the console exactly, or no page at all. */
const originVerdict = (request: IncomingMessage, consoleOrigin: string | null): OriginVerdict => {
  const origin = request.headers.origin
  if (origin === undefined) return { ok: true, cors: {} }
  if (consoleOrigin === null || origin !== consoleOrigin) return { ok: false }
  return { ok: true, cors: { 'access-control-allow-origin': consoleOrigin, 'access-control-expose-headers': 'retry-after' } }
}

export interface TurnRouteDeps {
  readonly desk: TurnDesk
  readonly gate: CanvasGate
  readonly localCredentials: boolean
  /** Credentials one device may be handed a minute. */
  readonly devicePerMinute: number
  /** Credentials one account may be handed a minute, across its devices. */
  readonly accountPerMinute: number
  readonly now?: () => number
}

/** Who credentials are for: the pass's own account and device, or "local" when allowed; null for nobody. */
const holderOf = (request: IncomingMessage, deps: TurnRouteDeps): TurnHolder | null => {
  const caller = deps.gate.caller(request)
  if (caller !== null) return { account: caller.account, device: caller.tokenDevice }
  const passless = request.headers[RELAY_SESSION_HEADER] === undefined
  return deps.localCredentials && passless && isLoopbackAddress(request.socket.remoteAddress) ? { account: LOCAL_DEVICE, device: LOCAL_DEVICE } : null
}

/** Both buckets asked before either is spent, so a refusal by one costs nothing of the other. */
const allowed = (limits: { readonly device: RateLimiter; readonly account: RateLimiter }, holder: TurnHolder): RateVerdict => {
  const deviceKey = `${holder.account}/${holder.device}`
  const refusals = [limits.device.peek(deviceKey), limits.account.peek(holder.account)].flatMap((verdict) => (verdict.ok ? [] : [verdict.retryAfterMs]))
  if (refusals.length > 0) return { ok: false, retryAfterMs: Math.max(...refusals) }
  limits.device.take(deviceKey)
  limits.account.take(holder.account)
  return { ok: true }
}

const preflight = (response: ServerResponse, headers: Record<string, string>): void => {
  response.writeHead(204, {
    ...headers,
    'access-control-allow-methods': 'GET',
    'access-control-allow-headers': RELAY_SESSION_HEADER,
    'access-control-max-age': RELAY_CORS_MAX_AGE
  })
  response.end()
}

export function turnHandler(deps: TurnRouteDeps): RequestListener {
  const limits = {
    device: createRateLimiter({ perMinute: deps.devicePerMinute, ...(deps.now === undefined ? {} : { now: deps.now }) }),
    account: createRateLimiter({ perMinute: deps.accountPerMinute, ...(deps.now === undefined ? {} : { now: deps.now }) })
  }
  return (request, response) => {
    const verdict = originVerdict(request, deps.gate.consoleOrigin)
    if (!verdict.ok) {
      relayRefuse(response, 403, 'bad_origin', RELAY_PRIVATE)
      return
    }
    const headers = { ...RELAY_PRIVATE, ...verdict.cors }
    const method = request.method ?? 'GET'
    if (method === 'OPTIONS') {
      if (verdict.cors['access-control-allow-origin'] === undefined) relayRefuse(response, 403, 'bad_origin', RELAY_PRIVATE)
      else preflight(response, headers)
      return
    }
    if (method !== 'GET') {
      relayRefuse(response, 405, 'method_not_allowed', headers)
      return
    }
    const holder = holderOf(request, deps)
    if (holder === null) {
      relayRefuse(response, 401, 'unauthenticated', headers)
      return
    }
    const rate = allowed(limits, holder)
    if (!rate.ok) {
      v2Json(
        response,
        429,
        { error: 'too_many_requests', message: 'That is more TURN credentials than this relay hands out in a minute. Try again shortly.' },
        { ...headers, 'retry-after': String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))) }
      )
      return
    }
    if (!deps.desk.available()) {
      v2Json(
        response,
        503,
        { error: 'turn_unavailable', message: 'This relay’s TURN server is not answering just now. Try again in a minute.' },
        { ...headers, 'retry-after': RETRY_AFTER_S }
      )
      return
    }
    v2Json(response, 200, deps.desk.issue(holder), headers)
  }
}
