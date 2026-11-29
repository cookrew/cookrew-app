import { verify, type KeyObject } from 'node:crypto'
import { MODEL_PASS_TTL_MS, type ModelPassClaims } from '../../src/shared/cloud'

/**
 * A MODEL PASS (src/shared/cloud.ts · ModelPassClaims): the registry's
 * two-part token, base64url(claims).base64url(Ed25519 signature), checked
 * offline against the keys /v2/keys publishes. The signature is checked
 * before any claim is believed; a `kid`, when the pass carries one, only
 * chooses which key checks it. The reason is for the gateway alone: every
 * refusal reads the same to the caller (auth.ts).
 *
 * TIMES are integer seconds, as the registry mints them (v2-tokens.ts ·
 * mintModelPass): `iat` and `exp` both, `iat` no later than the clock allows,
 * and a lifetime no longer than MODEL_PASS_TTL_MS (plus slack). Exactly the
 * contract's seven claims, and a `kid` if a future registry names its key.
 */

export const MODEL_PASS_MAX_BYTES = 4096
const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
const ID_MAX = 128

export type PassRefusal = 'malformed' | 'unknown_key' | 'bad_signature' | 'wrong_scope' | 'wrong_audience' | 'expired' | 'revoked'
export type PassVerdict = { readonly ok: true; readonly claims: ModelPassClaims } | { readonly ok: false; readonly reason: PassRefusal }

/** The keys a pass may be signed with (by kid and by thumbprint), and the ids no pass may name. */
export interface PassKeys {
  readonly keys: ReadonlyMap<string, KeyObject>
  readonly revoked: ReadonlySet<string>
}

/** How far the registry's clock may run ahead of ours, and how much longer than the TTL a pass may say it lives. */
export const PASS_SKEW_S = 60
export const PASS_LIFETIME_SLACK_S = 300
const CLAIMS = new Set(['scope', 'aud', 'sub', 'dev', 'jti', 'iat', 'exp', 'kid'])

const refuse = (reason: PassRefusal): PassVerdict => ({ ok: false, reason })
const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= ID_MAX
const isSeconds = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

function partsOf(token: unknown): { readonly body: string; readonly signature: string; readonly raw: Record<string, unknown> } | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > MODEL_PASS_MAX_BYTES) return null
  const parts = token.split('.')
  if (parts.length !== 2 || !BASE64URL.test(parts[0]) || !BASE64URL.test(parts[1])) return null
  try {
    const raw: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { body: parts[0], signature: parts[1], raw: raw as Record<string, unknown> } : null
  } catch {
    return null
  }
}

const signedBy = (body: string, signature: string, key: KeyObject): boolean => {
  try {
    return verify(null, Buffer.from(body, 'utf8'), key, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

/** Which keys may have signed it: the one its kid names, or every key held when it names none. */
const candidatesFor = (raw: Record<string, unknown>, keys: PassKeys): readonly KeyObject[] | null => {
  if (raw.kid === undefined) return [...new Set(keys.keys.values())]
  if (typeof raw.kid !== 'string') return []
  const key = keys.keys.get(raw.kid)
  return key === undefined ? null : [key]
}

function shapeOf(raw: Record<string, unknown>, now: number): ModelPassClaims | null {
  if (Object.keys(raw).some((name) => !CLAIMS.has(name))) return null
  const { scope, aud, sub, dev, jti, iat, exp } = raw
  if (typeof sub !== 'string' || !USERNAME.test(sub) || !isId(dev) || !isId(jti) || !isSeconds(iat) || !isSeconds(exp)) return null
  if (exp <= iat || exp - iat > MODEL_PASS_TTL_MS / 1000 + PASS_LIFETIME_SLACK_S) return null
  if (iat > Math.floor(now / 1000) + PASS_SKEW_S) return null
  return { scope: scope as 'models', aud: aud as 'cookrew-models', sub, dev, jti, iat, exp }
}

export function verifyModelPass(token: unknown, keys: PassKeys, now: number): PassVerdict {
  const read = partsOf(token)
  if (read === null) return refuse('malformed')
  const candidates = candidatesFor(read.raw, keys)
  if (candidates === null) return refuse('unknown_key')
  if (!candidates.some((key) => signedBy(read.body, read.signature, key))) return refuse('bad_signature')
  const claims = shapeOf(read.raw, now)
  if (claims === null) return refuse('malformed')
  if (claims.scope !== 'models') return refuse('wrong_scope')
  if (claims.aud !== 'cookrew-models') return refuse('wrong_audience')
  if (claims.exp * 1000 <= now) return refuse('expired')
  if (keys.revoked.has(claims.jti) || keys.revoked.has(claims.dev)) return refuse('revoked')
  return { ok: true, claims }
}
