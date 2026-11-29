import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import type { CanvasGate, LineRenewal, RelayCaller } from './gate'
import { passStanding, relayAudience, verifyPass, type PassClaims, type PassKeys, type PassRole, type PassVerdict } from './pass'

/**
 * THE STANDALONE RELAY'S GATE: every identity question answered from a pass
 * the registry signed (pass.ts), with no account store behind it.
 *
 *   A DESKTOP'S OWN LINE: a `line` pass as `Authorization: Bearer`, for a
 *   device the pass itself lists among the account's machines. The line is
 *   then named from the pass's own `sub` and `dev` (canvas.ts · lineFor).
 *
 *   A CALLER: a `caller` pass in the relay's own header, never Authorization
 *   (that is the caller's credential at the machine, and crosses unread).
 *
 *   NO COOKIE ADMITS ANYONE, here more simply than at the registry: this
 *   relay sets none and reads none.
 *
 *   A DELETED ACCOUNT is known by the digest the registry keeps for it
 *   (registry/src/v2-accounts.ts · retiredDigest), from the polled keys
 *   document, so the name itself never has to travel — and its passes, well
 *   signed and in date as they may be, admit nobody (`retired`).
 *
 *   EVERY CALLER IT LETS IN IS ASKED ABOUT AGAIN (stillValid): the gate keeps
 *   the claims each was admitted on, beside the caller itself and nowhere
 *   else, so the relay can end a line or an answer whose pass no longer
 *   stands. A caller it did not make itself is never valid.
 *
 *   A LINE'S PASS MAY BE RENEWED IN PLACE (renewLine): a later line pass of
 *   the same account, device and sitting takes the seat, and from then on it
 *   is that pass the line is asked about. Nothing else may take a seat.
 *
 *   A CALLER'S PASS LETS AN EXCHANGE START; it does not time one that is
 *   already running. A live view's sealed down stream outlives a 10-minute
 *   pass, and cutting it at expiry broke the owner's view every ~11 minutes
 *   (2026-11-29). So a running caller exchange is asked about revocation, a
 *   deleted account, a withdrawn key and a stale list exactly as before, and
 *   about expiry only CALLER_IN_FLIGHT_MS late. A new exchange still needs a
 *   pass in date at the door, and a line still ends with its pass.
 */

/** How long past its pass a caller's exchange that is already running may go on. */
export const CALLER_IN_FLIGHT_MS = 12 * 3_600_000

export interface PassGateDeps {
  readonly keys: PassKeys & { retired(): ReadonlySet<string> }
  readonly nodeId: string
  readonly consoleOrigin: string | null
  readonly now?: () => number
  /** Every verdict, for the operator's counters. Never shown to the asker. */
  readonly onVerdict?: (role: PassRole, verdict: PassVerdict) => void
}

/** The registry's digest of a deleted account's name. */
export const retiredDigest = (username: string): string =>
  createHash('sha256').update(`cookrew-retired:${username.trim().toLowerCase()}`).digest('hex')

const bearerOf = (request: IncomingMessage): string | null => {
  const header = request.headers.authorization
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null
}

const sessionHeaderOf = (request: IncomingMessage): string | null => {
  const header = request.headers[RELAY_SESSION_HEADER]
  return typeof header === 'string' && header !== '' ? header : null
}

export function createPassGate(deps: PassGateDeps): CanvasGate {
  const now = deps.now ?? Date.now
  const audience = relayAudience(deps.nodeId)
  const report = deps.onVerdict ?? ((): void => undefined)
  /** The claims each caller was let in on. Weak: a caller the relay let go of takes its claims with it. */
  const admittedOn = new WeakMap<RelayCaller, PassClaims>()
  const isRetired = (account: string): boolean => deps.keys.retired().has(retiredDigest(account))

  const callerOf = (claims: PassClaims): RelayCaller => {
    const caller: RelayCaller = {
      account: claims.sub,
      tokenDevice: claims.dev,
      device: { id: claims.dev, name: claims.dn },
      machines: claims.mach
    }
    admittedOn.set(caller, claims)
    return caller
  }

  /** The pass's verdict, a deleted account's refused, and counted. */
  const verdictOf = (token: string, role: PassRole): PassVerdict => {
    const verified = verifyPass(token, { audience, role, now: now() }, deps.keys)
    const verdict: PassVerdict = verified.ok && isRetired(verified.claims.sub) ? { ok: false, reason: 'retired' } : verified
    report(role, verdict)
    return verdict
  }

  const admit = (token: string | null, role: PassRole): PassClaims | null => {
    if (token === null) return null
    const verdict = verdictOf(token, role)
    return verdict.ok ? verdict.claims : null
  }

  const stands = (claims: PassClaims): boolean => passStanding(claims, now(), deps.keys) === null && !isRetired(claims.sub)

  /** Asked of what is already running: a caller's pass counts as in date for CALLER_IN_FLIGHT_MS past it. */
  const standsRunning = (claims: PassClaims): boolean => {
    const at = now()
    const asOf = claims.role === 'caller' && at <= claims.exp + CALLER_IN_FLIGHT_MS ? Math.min(at, claims.exp) : at
    return passStanding(claims, asOf, deps.keys) === null && !isRetired(claims.sub)
  }

  /** One line, one sign-in: the same account, device and sitting. */
  const sameLine = (a: PassClaims, b: PassClaims): boolean => a.sub === b.sub && a.dev === b.dev && a.sid === b.sid && a.aud === b.aud

  /**
   * A LINE'S PASS, RENEWED IN PLACE. The seat must still stand (a renewal does
   * not bring an ended line back), the new pass must be admissible on its own
   * as a line pass, and it must be the same desktop on the same sign-in. Then
   * either it already is the seat (a renewal asked again: nothing changes), or
   * what was shown is the seat and the new pass runs later than it.
   */
  const renewLine = (seated: RelayCaller, presented: RelayCaller, next: string): LineRenewal => {
    const seat = admittedOn.get(seated)
    const shown = admittedOn.get(presented)
    if (seat === undefined || shown === undefined) return { ok: false, reason: 'not_admitted' }
    if (!stands(seat)) return { ok: false, reason: 'seat_ended' }
    const verdict = verdictOf(next, 'line')
    if (!verdict.ok) return { ok: false, reason: `pass_${verdict.reason}` }
    const claims = verdict.claims
    if (!claims.mach.includes(claims.dev)) return { ok: false, reason: 'not_a_machine' }
    if (!sameLine(claims, seat) || !sameLine(shown, seat)) return { ok: false, reason: 'other_line' }
    if (claims.jti === seat.jti) return { ok: true, caller: seated, exp: seat.exp, already: true }
    if (shown.jti !== seat.jti) return { ok: false, reason: 'not_seated' }
    if (claims.exp <= seat.exp) return { ok: false, reason: 'not_later' }
    return { ok: true, caller: callerOf(claims), exp: claims.exp, already: false }
  }

  return {
    line: (request) => {
      const claims = admit(bearerOf(request), 'line')
      // A pass for a device the account does not list as a machine opens no line.
      return claims !== null && claims.mach.includes(claims.dev) ? callerOf(claims) : null
    },
    caller: (request) => {
      const claims = admit(sessionHeaderOf(request), 'caller')
      return claims === null ? null : callerOf(claims)
    },
    isRetired,
    deviceGone: (deviceId) => deps.keys.revoked().has(deviceId),
    consoleOrigin: deps.consoleOrigin,
    stillValid: (caller) => {
      const claims = admittedOn.get(caller)
      return claims !== undefined && standsRunning(claims)
    },
    renewLine
  }
}
