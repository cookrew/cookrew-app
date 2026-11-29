import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { ModelKeys } from '../../../src/shared/cloud'
import { jwkThumbprint } from '../../../src/shared/jwk-thumbprint'

/**
 * A registry of the test's own, built the way the registry builds it
 * (registry/src at feat/cloud-registry 61b34c09): an Ed25519 key; the
 * document GET /v2/keys/models answers, `{ kid: tokens.relayKeyId(), jwk:
 * tokens.publicKeyJwk(), revoked: passes.revoked() }` (v2-cloud-routes.ts ·
 * modelKeys), where the kid is the RFC 7638 thumbprint of the jwk; and model
 * passes with exactly mintModelPass's eight claims, in the registry's
 * two-part format (base64url(claims).base64url(signature)).
 */

export const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)
export const USER = 'ada'
export const DEVICE = '6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f'

export interface Signer {
  readonly jwk: Record<string, unknown>
  readonly kid: string
  /** GET /v2/keys/models, as the registry answers it. */
  doc(revoked?: readonly { jti: string; exp: number }[]): ModelKeys
  readonly privateKey: KeyObject
  mint(overrides?: Record<string, unknown>, drop?: readonly string[]): string
}

export function makeSigner(): Signer {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  const kid = jwkThumbprint(jwk) as string
  return {
    jwk,
    kid,
    privateKey: pair.privateKey,
    doc: (revoked = []) => ({ kid, jwk, revoked }),
    mint: (overrides = {}, drop = []) => {
      const base: Record<string, unknown> = {
        scope: 'models',
        aud: 'cookrew-models',
        sub: USER,
        dev: DEVICE,
        jti: `jti-${Math.random().toString(36).slice(2)}`,
        iat: Math.floor(NOW / 1000) - 60,
        exp: Math.floor(NOW / 1000) + 3600,
        kid,
        ...overrides
      }
      const claims = Object.fromEntries(Object.entries(base).filter(([key]) => !drop.includes(key)))
      return signClaims(claims, pair.privateKey)
    }
  }
}

export function signClaims(claims: Record<string, unknown>, key: KeyObject): string {
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  return `${body}.${sign(null, Buffer.from(body, 'utf8'), key).toString('base64url')}`
}

/** The claims of a pass, read without checking it: what a test asserts about its own mint. */
export const claimsOf = (pass: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

/** A fetch that answers the keys document a test holds, and counts the asks. */
export function keysFetch(doc: () => unknown): { fetch: typeof fetch; calls: () => number } {
  let calls = 0
  const fake = (async () => {
    calls += 1
    const body = doc()
    if (body instanceof Error) throw body
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetch: fake, calls: () => calls }
}
