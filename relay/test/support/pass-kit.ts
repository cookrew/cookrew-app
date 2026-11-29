import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import type { PassClaims } from '../../src/pass'
import type { PublicJwk } from '../../src/config'

/**
 * A REGISTRY'S SIGNING HALF, as far as a relay test needs one: an Ed25519 key,
 * its public JWK to pin, and passes minted in the registry's own token format
 * (registry/src/v2-tokens.ts · mint): base64url(claims).base64url(signature).
 */

export interface Signer {
  readonly kid: string
  readonly jwk: PublicJwk
  readonly privateKey: KeyObject
  readonly mint: (claims: Partial<PassClaims> & Record<string, unknown>) => string
}

export const NODE_ID = 'relay-test'
export const AUDIENCE = `relay:${NODE_ID}`
export const DESKTOP = '0f0e0d0c-0b0a-4909-8807-060504030201'
export const PHONE = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d'

/** Sign a claims object exactly as the registry does. */
export const signToken = (claims: object, privateKey: KeyObject): string => {
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  return `${body}.${sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url')}`
}

export const makeSigner = (kid = `k-${randomUUID().slice(0, 8)}`, withKid = true): Signer => {
  const pair = generateKeyPairSync('ed25519')
  const exported = pair.publicKey.export({ format: 'jwk' }) as unknown as PublicJwk
  const jwk = withKid ? { ...exported, kid } : exported
  return {
    kid,
    jwk,
    privateKey: pair.privateKey,
    mint: (claims) => signToken({ ...passClaims({ kid }), ...claims }, pair.privateKey)
  }
}

/** A complete, valid pass's claims for this relay, any of which a test overrides. */
export const passClaims = (over: Partial<PassClaims> = {}, now = Date.now()): PassClaims => ({
  sub: 'owner',
  dev: DESKTOP,
  dn: 'This Mac',
  scope: 'relay',
  aud: AUDIENCE,
  role: 'line',
  mach: [DESKTOP, PHONE],
  sid: randomUUID(),
  iat: now,
  exp: now + 10 * 60_000,
  jti: randomUUID(),
  kid: 'unset',
  ...over
})
