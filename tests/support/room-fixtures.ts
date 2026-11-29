import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { GUEST_PROOF_HEADER, guestProofMessage } from '../../src/shared/room'
import type { V2KeyMaterial } from '../../src/main/v2-call-token'

/**
 * A REGISTRY, A SANDBOX AND A GUEST'S DEVICE, for the room's tests (S6). The
 * pass is minted as registry/src/v2-tokens.ts mints every token: two parts,
 * the signature over the base64url body text.
 */

export const NOW = 1_780_000_000_000
export const OWNER = 'drej'
export const GUEST = 'mira'
export const SANDBOX = '11111111-2222-4333-8444-555555555555'
export const GUEST_DEVICE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

export function mintToken(privateKey: KeyObject, claims: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  return `${body}.${sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64url')}`
}

export interface DeviceKey {
  readonly jwk: Record<string, unknown>
  readonly jkt: string
  sign(message: string): string
}

export function deviceKey(kind: 'ed25519' | 'p256' = 'ed25519'): DeviceKey {
  if (kind === 'ed25519') {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
    return { jwk, jkt: jwkThumbprint(jwk) as string, sign: (message) => sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url') }
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  return {
    jwk,
    jkt: jwkThumbprint(jwk) as string,
    sign: (message) => sign('sha256', Buffer.from(message, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  }
}

export interface Registry {
  readonly material: V2KeyMaterial
  pass(device: DeviceKey, over?: Record<string, unknown>): string
}

export function registry(revoked: readonly string[] = []): Registry {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  return {
    material: { jwk, revoked },
    pass: (device, over = {}) =>
      mintToken(privateKey, {
        sub: GUEST,
        owner: OWNER,
        dev: SANDBOX,
        gdev: GUEST_DEVICE,
        jkt: device.jkt,
        sid: 'sid-1',
        scope: 'guest',
        exp: NOW + 600_000,
        jti: 'jti-1',
        ...over
      })
  }
}

/** The proof header a guest's desktop sends with one request. */
export function proofHeader(device: DeviceKey, method: string, path: string, at: number, jwk: Record<string, unknown> = device.jwk): string {
  const sig = device.sign(guestProofMessage(method, path, at))
  return `${at}.${Buffer.from(JSON.stringify(jwk), 'utf8').toString('base64url')}.${sig}`
}

export const PROOF_HEADER = GUEST_PROOF_HEADER
