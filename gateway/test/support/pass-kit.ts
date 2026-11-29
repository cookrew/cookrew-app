import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'

/**
 * A registry of the test's own: an Ed25519 key, the keys document it would
 * publish at /v2/keys, and model passes signed with it, in the registry's
 * two-part format (base64url(claims).base64url(signature)).
 */

export const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)
export const USER = 'ada'
export const DEVICE = '6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f'

export interface Signer {
  readonly jwk: Record<string, unknown>
  readonly privateKey: KeyObject
  mint(overrides?: Record<string, unknown>, drop?: readonly string[]): string
}

export function makeSigner(kid?: string): Signer {
  const pair = generateKeyPairSync('ed25519')
  const jwk = { ...(pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), ...(kid === undefined ? {} : { kid }) }
  return {
    jwk,
    privateKey: pair.privateKey,
    mint: (overrides = {}, drop = []) => {
      const base: Record<string, unknown> = {
        scope: 'models',
        aud: 'cookrew-models',
        sub: USER,
        dev: DEVICE,
        jti: `jti-${Math.random().toString(36).slice(2)}`,
        iat: Math.floor(NOW / 1000) - 60,
        exp: Math.floor(NOW / 1000) + 3600,
        ...(kid === undefined ? {} : { kid }),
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
