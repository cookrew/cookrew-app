import { verify, type KeyObject } from 'node:crypto'
import { MODEL_PASS_TTL_MS, type ModelPassClaims } from '../../src/shared/cloud'
import { OPS_PASS_AUDIENCE, OPS_PASS_SCOPE, OPS_PASS_TTL_MS, type OpsPassClaims } from '../../src/shared/ops'

/**
 * A MODEL PASS (src/shared/cloud.ts · ModelPassClaims): the registry's
 * two-part token, base64url(claims).base64url(Ed25519 signature), checked
 * offline against the key GET /v2/keys/models publishes (keys.ts). The pass
 * must name that key by its `kid` (the RFC 7638 thumbprint of its jwk); the
 * kid only chooses the key, and the signature is checked before any claim is
 * believed. The reason is for the gateway alone: every refusal reads the
 * same to the caller (auth.ts).
 *
 * TIMES are integer seconds, as the registry mints them (v2-tokens.ts ·
 * mintModelPass): `iat` and `exp` both, `iat` no later than the clock allows,
 * and a lifetime no longer than MODEL_PASS_TTL_MS (a day, plus slack).
 * Exactly the contract's eight claims, no more and no fewer.
 */

export const MODEL_PASS_MAX_BYTES = 4096
const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
const ID_MAX = 128

export type PassRefusal = 'malformed' | 'unknown_key' | 'bad_signature' | 'wrong_scope' | 'wrong_audience' | 'expired' | 'revoked'
export type PassVerdict = { readonly ok: true; readonly claims: ModelPassClaims } | { readonly ok: false; readonly reason: PassRefusal }

/** The key a pass may be signed with, by its kid, and the jtis taken back. */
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


function shapeOf(raw: Record<string, unknown>, now: number): ModelPassClaims | null {
  if (Object.keys(raw).length !== CLAIMS.size || Object.keys(raw).some((name) => !CLAIMS.has(name))) return null
  const { scope, aud, sub, dev, jti, iat, exp, kid } = raw
  if (typeof kid !== 'string') return null
  if (typeof sub !== 'string' || !USERNAME.test(sub) || !isId(dev) || !isId(jti) || !isSeconds(iat) || !isSeconds(exp)) return null
  if (exp <= iat || exp - iat > MODEL_PASS_TTL_MS / 1000 + PASS_LIFETIME_SLACK_S) return null
  if (iat > Math.floor(now / 1000) + PASS_SKEW_S) return null
  return { scope: scope as 'models', aud: aud as 'cookrew-models', sub, dev, jti, iat, exp, kid }
}

export function verifyModelPass(token: unknown, keys: PassKeys, now: number): PassVerdict {
  const read = partsOf(token)
  if (read === null) return refuse('malformed')
  if (typeof read.raw.kid !== 'string' || read.raw.kid === '') return refuse('malformed')
  const key = keys.keys.get(read.raw.kid)
  if (key === undefined) return refuse('unknown_key')
  if (!signedBy(read.body, read.signature, key)) return refuse('bad_signature')
  const claims = shapeOf(read.raw, now)
  if (claims === null) return refuse('malformed')
  if (claims.scope !== 'models') return refuse('wrong_scope')
  if (claims.aud !== 'cookrew-models') return refuse('wrong_audience')
  if (claims.exp * 1000 <= now) return refuse('expired')
  // A removed device or deleted account has its live pass's jti put on this same list by the registry.
  if (keys.revoked.has(claims.jti)) return refuse('revoked')
  return { ok: true, claims }
}

const OPS_CLAIMS = new Set(['scope', 'aud', 'sub', 'jti', 'iat', 'exp', 'kid'])

/**
 * AN OPS PASS (src/shared/ops.ts): the same token and key as a model pass, its
 * own seven claims, scope and audience, and at most OPS_PASS_TTL_MS of life.
 * Whose it is (the operator this gateway names) is the route's question.
 */
export function verifyOpsPass(token: unknown, keys: PassKeys, now: number): { readonly ok: true; readonly claims: OpsPassClaims } | { readonly ok: false; readonly unknownKey?: true } {
  const read = partsOf(token)
  if (read === null || typeof read.raw.kid !== 'string') return { ok: false }
  const key = keys.keys.get(read.raw.kid)
  if (key === undefined) return { ok: false, unknownKey: true }
  if (!signedBy(read.body, read.signature, key)) return { ok: false }
  const raw = read.raw
  if (Object.keys(raw).length !== OPS_CLAIMS.size || Object.keys(raw).some((name) => !OPS_CLAIMS.has(name))) return { ok: false }
  const { scope, aud, sub, jti, iat, exp, kid } = raw
  if (scope !== OPS_PASS_SCOPE || aud !== OPS_PASS_AUDIENCE || typeof sub !== 'string' || !USERNAME.test(sub) || !isId(jti)) return { ok: false }
  if (!isSeconds(iat) || !isSeconds(exp) || exp <= iat || exp - iat > OPS_PASS_TTL_MS / 1000) return { ok: false }
  if (iat > Math.floor(now / 1000) + PASS_SKEW_S || exp * 1000 <= now) return { ok: false }
  if (keys.revoked.has(jti)) return { ok: false }
  return { ok: true, claims: { scope: OPS_PASS_SCOPE, aud: OPS_PASS_AUDIENCE, sub, jti, iat, exp, kid: kid as string } }
}
