import { deviceSignatureValid } from '../device-signature'
import { v2GuestClaimsFor, type V2GuestClaims } from '../v2-call-token'
import { jwkThumbprint } from '../../shared/jwk-thumbprint'
import { GUEST_PROOF_WINDOW_MS, guestProofMessage } from '../../shared/room'
import { isGuestPath } from '../../shared/room-guest-routes'

/**
 * A GUEST AT THE ROOM'S DOOR (S6). Two facts, and the door needs both:
 *
 *   the pass   `authorization: Bearer <guest pass>`: cookrew.dev signed that
 *              this person may enter the room of THIS account's THIS device,
 *              from that device of theirs, holding the key `jkt` names;
 *   the proof  `x-cookrew-guest-proof: <unix-ms>.<jwk>.<sig>`: the key `jkt`
 *              names signed this method and path just now. A pass lifted off
 *              the relay is worth nothing without the device's key, and a
 *              proof is spent once (replay cache) within ±60 s.
 *
 * The same check account-pair.ts makes of a device's grant (the thumbprint of
 * the key shown is the one the registry signed for), with a signature over a
 * fresh line in place of a challenge: a room is read many times a minute, and
 * a round trip per read is not worth what a challenge adds over a ±60 s window
 * and a cache of every proof seen in it.
 *
 * Whether the person is STILL a guest is not this file's question: the pass
 * lives ten minutes, the list at the registry can change in one. room-members.ts
 * answers that, after this.
 *
 * Every refusal is the same null: which check failed is not a stranger's to learn.
 */

export interface GuestIdentity {
  readonly username: string
  readonly gdev: string
  readonly jti: string
  readonly exp: number
}

export interface GuestGateDeps {
  /**
   * Signature, scope, expiry, revoked list (v2-call-token.ts · verifier.guest);
   * 'unreachable' when cookrew.dev's keys could not be read to check it with.
   */
  readonly verify: (pass: string) => Promise<V2GuestClaims | null | 'unreachable'>
  /** This sandbox as the account knows it; null when it is signed out. */
  readonly self: () => { readonly username: string; readonly deviceId: string } | null
  readonly now?: () => number
}

export interface GuestAsk {
  readonly method: string
  /** The machine's own path with its query, as the request line names it. */
  readonly path: string
  readonly pass: string | null
  readonly proof: string | null
  /** The device the relay named from the guest's own session, if it named one. */
  readonly bridgedDeviceId: string | null
  /** The relay's hint of the username, if it gave one. */
  readonly hint: string | null
}

export interface GuestGate {
  /** The guest, null for a refusal, or 'unchecked': a pass that could not be checked just now (cookrew.dev silent). */
  admit(ask: GuestAsk): Promise<GuestIdentity | null | 'unchecked'>
}

/** Proofs remembered at most: one per request in a ±60 s window is far under this for a room. */
const SEEN_MAX = 8192
const PROOF = /^(\d{1,16})\.([A-Za-z0-9_-]{1,1024})\.([A-Za-z0-9_-]{1,320})$/

type Proof = { readonly at: number; readonly jwk: Record<string, unknown>; readonly sig: string }

export function parseGuestProof(header: string | null): Proof | null {
  if (header === null) return null
  const found = PROOF.exec(header)
  if (found === null) return null
  const at = Number(found[1])
  let jwk: unknown
  try {
    jwk = JSON.parse(Buffer.from(found[2], 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof jwk !== 'object' || jwk === null || Array.isArray(jwk)) return null
  return { at, jwk: jwk as Record<string, unknown>, sig: found[3] }
}

export function createGuestGate(deps: GuestGateDeps): GuestGate {
  const now = deps.now ?? Date.now
  /** Every proof accepted, until its window is over: a proof opens one request. */
  const seen = new Map<string, number>()
  const sweep = (at: number): void => {
    for (const [key, until] of seen) if (until < at) seen.delete(key)
  }

  const check = async (ask: GuestAsk): Promise<GuestIdentity | null | 'unchecked'> => {
    // A pass opens the member's routes and nothing else (shared/room-guest-routes.ts), whoever mounts this gate.
    if (!isGuestPath(ask.method, ask.path)) return null
    const self = deps.self()
    const proof = parseGuestProof(ask.proof)
    if (self === null || ask.pass === null || proof === null) return null
    const at = now()
    // Outside the window either way: a clock that far off, or a proof kept for later.
    if (Math.abs(at - proof.at) > GUEST_PROOF_WINDOW_MS) return null
    const message = guestProofMessage(ask.method, ask.path, proof.at)
    // Keyed by the key and the line it signed, never the signature's bytes: a P-256 signature can be
    // rewritten into another that verifies the same line, and must not open a second request.
    const spent = (jkt: string): string => `${jkt} ${message}`
    // The claims read unsigned first, cheaply: a pass for another device or account, or for another key,
    // goes no further, so it never makes this machine ask cookrew.dev for its keys again.
    const unsigned = v2GuestClaimsFor(ask.pass, at)
    if (unsigned === null || unsigned.dev !== self.deviceId || unsigned.owner !== self.username) return null
    if (seen.has(spent(unsigned.jkt)) || jwkThumbprint(proof.jwk) !== unsigned.jkt) return null
    if (!deviceSignatureValid(proof.jwk, message, proof.sig)) return null
    // Now signed: the very claims checked above, now cookrew.dev's own words and not cut off.
    const claims = await deps.verify(ask.pass)
    // Not a refusal of this person: the registry could not be asked. Still no way in; said as what it is.
    if (claims === 'unreachable') return 'unchecked'
    if (claims === null || claims.jti !== unsigned.jti || claims.jkt !== unsigned.jkt) return null
    if (claims.dev !== self.deviceId || claims.owner !== self.username) return null
    if (ask.hint !== null && ask.hint !== claims.username) return null
    // The relay names the device from the guest's own session: it must be the one the pass was minted for.
    if (ask.bridgedDeviceId !== null && ask.bridgedDeviceId !== claims.gdev) return null
    // Checked once more after the await: two requests carrying one proof may both have got this far.
    if (seen.has(spent(claims.jkt))) return null
    sweep(at)
    if (seen.size >= SEEN_MAX) return null
    seen.set(spent(claims.jkt), proof.at + GUEST_PROOF_WINDOW_MS)
    return { username: claims.username, gdev: claims.gdev, jti: claims.jti, exp: claims.exp }
  }

  return { admit: check }
}
