import { verify, type KeyObject } from 'node:crypto'
import { canvasName, isCanvasDeviceId, isCanvasName } from './canvas-policy'

/**
 * A RELAY PASS — the registry's signed word about who is at this relay.
 *
 * The registry's own token format (registry/src/v2-tokens.ts): the claims as
 * base64url JSON, a dot, and an Ed25519 signature over that text. Times are
 * the registry's milliseconds. What makes it a relay pass:
 *
 *   scope 'relay'        never a session: a pass is useless anywhere else
 *   aud 'relay:<id>'     one relay, so a pass for one node opens no other
 *   role                 'line' (a desktop holding its own line) or 'caller'
 *   mach                 every machine of the account, as the registry knew it
 *   kid                  which registry key signed it (keys.ts)
 *
 * The answer is a verdict with a reason, for the operator's metrics. The
 * reason never reaches the person asking: every refusal reads the same to
 * them (gate-pass.ts), so a forger cannot tell which part it got wrong.
 *
 * A PASS IS CHECKED AGAIN WHILE IT IS USED. A line is held for hours and an
 * answer streams for as long as it is read; `passStanding` is the question
 * the relay puts, on a clock, about a pass it already let in: still in date,
 * its key still known, the revocation list still recent, and none of its ids
 * on it. And no pass at all is let in on a list too old to believe
 * (`revocations_stale`, keys.ts · fresh): that is a refusal, not a pass.
 */

export const PASS_SKEW_MS = 60_000
export const PASS_MAX_BYTES = 8 * 1024
const MACHINES_MAX = 1_024
const ID_MAX = 128
const NAME_MAX = 256
const KID = /^[A-Za-z0-9._-]{1,128}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/

export type PassRole = 'line' | 'caller'

export interface PassClaims {
  /** The account's username. */
  readonly sub: string
  /** The device the pass was issued to. */
  readonly dev: string
  /** That device's name, as its owner sees it. */
  readonly dn: string
  readonly scope: 'relay'
  readonly aud: string
  readonly role: PassRole
  /** Every machine of the account. */
  readonly mach: readonly string[]
  /** The sitting the pass was minted under: revoking it ends the pass. */
  readonly sid: string
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

export type PassRefusal =
  | 'malformed'
  | 'unknown_kid'
  | 'bad_signature'
  | 'wrong_scope'
  | 'wrong_audience'
  | 'wrong_role'
  | 'expired'
  | 'not_yet_valid'
  | 'revocations_stale'
  | 'revoked'
  /** The account was deleted (gate-pass.ts: the retired digests ride the keys document). */
  | 'retired'

export type PassVerdict = { readonly ok: true; readonly claims: PassClaims } | { readonly ok: false; readonly reason: PassRefusal }

/** What the verifier needs of the key ring (keys.ts). */
export interface PassKeys {
  key(kid: string): KeyObject | null
  missing(kid: string): void
  revoked(): ReadonlySet<string>
  /**
   * Is the revocation list recent enough to admit anyone on? The relay's own
   * ring always says (keys.ts · KeyRing, where it is required, and false
   * refuses every pass). A source without it has no list to wait for — as a
   * ring without a keys url — which is how a test holds the verifier to a
   * fixed list.
   */
  fresh?(): boolean
}

export interface PassWanted {
  readonly audience: string
  readonly role: PassRole
  readonly now: number
}

export const relayAudience = (nodeId: string): string => `relay:${nodeId}`

const refuse = (reason: PassRefusal): PassVerdict => ({ ok: false, reason })

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= ID_MAX
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The claims, if every one has its shape; extra members are dropped, not trusted. */
function shapeOf(raw: Record<string, unknown>): PassClaims | null {
  const { sub, dev, dn, scope, aud, role, mach, sid, iat, exp, jti, kid } = raw
  if (typeof sub !== 'string' || typeof dev !== 'string' || !isCanvasName(canvasName(sub, dev))) return null
  if (typeof dn !== 'string' || dn.length > NAME_MAX) return null
  if (typeof scope !== 'string' || typeof aud !== 'string') return null
  if (role !== 'line' && role !== 'caller') return null
  if (!Array.isArray(mach) || mach.length > MACHINES_MAX || !mach.every((id) => typeof id === 'string' && isCanvasDeviceId(id))) return null
  if (!isId(sid) || !isId(jti) || typeof kid !== 'string' || !KID.test(kid)) return null
  if (!isTime(iat) || !isTime(exp) || exp <= iat) return null
  return { sub, dev, dn, scope: scope as 'relay', aud, role, mach: [...(mach as string[])], sid, iat, exp, jti, kid }
}

/** The claims of a body, read before the signature only to learn which key to check it with. */
function bodyOf(token: unknown): { readonly body: string; readonly signature: string; readonly raw: Record<string, unknown> } | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > PASS_MAX_BYTES) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [body, signature] = parts
  if (!BASE64URL.test(body) || !BASE64URL.test(signature)) return null
  try {
    const raw: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { body, signature, raw: raw as Record<string, unknown> } : null
  } catch {
    return null
  }
}

/**
 * The pass's claims, or why not. The signature is checked before any claim is
 * believed; the kid is read first only to choose which key checks it.
 */
export function verifyPass(token: unknown, want: PassWanted, keys: PassKeys): PassVerdict {
  const read = bodyOf(token)
  if (read === null) return refuse('malformed')
  const kid = read.raw.kid
  if (typeof kid !== 'string' || !KID.test(kid)) return refuse('malformed')
  const key = keys.key(kid)
  if (key === null) {
    keys.missing(kid)
    return refuse('unknown_kid')
  }
  let signed = false
  try {
    signed = verify(null, Buffer.from(read.body, 'utf8'), key, Buffer.from(read.signature, 'base64url'))
  } catch {
    signed = false
  }
  if (!signed) return refuse('bad_signature')
  const claims = shapeOf(read.raw)
  if (claims === null) return refuse('malformed')
  if (claims.scope !== 'relay') return refuse('wrong_scope')
  if (claims.aud !== want.audience) return refuse('wrong_audience')
  if (claims.role !== want.role) return refuse('wrong_role')
  if (claims.exp + PASS_SKEW_MS < want.now) return refuse('expired')
  if (claims.iat - PASS_SKEW_MS > want.now) return refuse('not_yet_valid')
  const listed = revocation(claims, keys)
  return listed === null ? { ok: true, claims } : refuse(listed)
}

/** What the revocation list says of these claims: nothing, or that it cannot be believed, or that they are on it. */
function revocation(claims: PassClaims, keys: PassKeys): 'revocations_stale' | 'revoked' | null {
  if (keys.fresh !== undefined && !keys.fresh()) return 'revocations_stale'
  const revoked = keys.revoked()
  return revoked.has(claims.dev) || revoked.has(claims.sid) || revoked.has(claims.jti) ? 'revoked' : null
}

/**
 * Does a pass the relay already let in still stand, `now`? Null while it does;
 * otherwise why not. Its signature was checked at the door and is not checked
 * again — but the key it was checked with must still be one the relay knows,
 * so a key the registry withdrew takes its passes with it.
 */
export function passStanding(claims: PassClaims, now: number, keys: PassKeys): PassRefusal | null {
  if (claims.exp + PASS_SKEW_MS < now) return 'expired'
  if (keys.key(claims.kid) === null) return 'unknown_kid'
  return revocation(claims, keys)
}
