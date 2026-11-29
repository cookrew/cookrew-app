import { verify, type KeyObject } from 'node:crypto'
import type { ModelPassClaims } from '../../src/shared/cloud'

/**
 * A MODEL PASS (src/shared/cloud.ts · ModelPassClaims): the registry's
 * two-part token, base64url(claims).base64url(Ed25519 signature), checked
 * offline against the keys /v2/keys publishes. The signature is checked
 * before any claim is believed; a `kid`, when the pass carries one, only
 * chooses which key checks it. The reason is for the gateway alone: every
 * refusal reads the same to the caller (auth.ts).
 *
 * TIMES. The contract says seconds; every other registry token
 * (registry/src/v2-tokens.ts) is in milliseconds. Both are read: a number
 * below 1e11 is seconds (1e11 ms is 1973, 1e11 s is the year 5138).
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

export const timeAsMs = (time: number): number => (time < 1e11 ? time * 1000 : time)

const refuse = (reason: PassRefusal): PassVerdict => ({ ok: false, reason })
const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= ID_MAX
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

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

function shapeOf(raw: Record<string, unknown>): ModelPassClaims | null {
  const { scope, aud, sub, dev, jti, iat, exp } = raw
  if (typeof sub !== 'string' || !USERNAME.test(sub) || !isId(dev) || !isId(jti) || !isTime(exp)) return null
  if (iat !== undefined && !isTime(iat)) return null
  return { scope: scope as 'models', aud: aud as 'cookrew-models', sub, dev, jti, iat: (iat as number | undefined) ?? 0, exp }
}

export function verifyModelPass(token: unknown, keys: PassKeys, now: number): PassVerdict {
  const read = partsOf(token)
  if (read === null) return refuse('malformed')
  const candidates = candidatesFor(read.raw, keys)
  if (candidates === null) return refuse('unknown_key')
  if (!candidates.some((key) => signedBy(read.body, read.signature, key))) return refuse('bad_signature')
  const claims = shapeOf(read.raw)
  if (claims === null) return refuse('malformed')
  if (claims.scope !== 'models') return refuse('wrong_scope')
  if (claims.aud !== 'cookrew-models') return refuse('wrong_audience')
  if (timeAsMs(claims.exp) <= now) return refuse('expired')
  if (keys.revoked.has(claims.jti) || keys.revoked.has(claims.dev)) return refuse('revoked')
  return { ok: true, claims }
}
