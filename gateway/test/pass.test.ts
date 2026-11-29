import { describe, expect, it } from 'vitest'
import { createPublicKey } from 'node:crypto'
import { verifyModelPass, timeAsMs, type PassKeys } from '../src/pass'
import { DEVICE, NOW, USER, makeSigner } from './support/pass-kit'

const signer = makeSigner()
const other = makeSigner()
const keysOf = (jwk: Record<string, unknown>, revoked: readonly string[] = []): PassKeys => ({
  keys: new Map([['k', createPublicKey({ key: jwk as never, format: 'jwk' })]]),
  revoked: new Set(revoked)
})
const ring = keysOf(signer.jwk)

describe('a model pass', () => {
  it('admits a good pass and reads its claims', () => {
    const verdict = verifyModelPass(signer.mint({ jti: 'j1' }), ring, NOW)
    expect(verdict).toMatchObject({ ok: true, claims: { sub: USER, dev: DEVICE, jti: 'j1', scope: 'models', aud: 'cookrew-models' } })
  })

  it('refuses another scope and another audience', () => {
    expect(verifyModelPass(signer.mint({ scope: 'session' }), ring, NOW)).toEqual({ ok: false, reason: 'wrong_scope' })
    expect(verifyModelPass(signer.mint({ aud: 'relay:fra-1' }), ring, NOW)).toEqual({ ok: false, reason: 'wrong_audience' })
    expect(verifyModelPass(signer.mint({}, ['aud']), ring, NOW)).toEqual({ ok: false, reason: 'wrong_audience' })
  })

  it('refuses an expired pass, in seconds as the contract says and in the registry’s milliseconds', () => {
    expect(verifyModelPass(signer.mint({ exp: Math.floor(NOW / 1000) - 1 }), ring, NOW)).toEqual({ ok: false, reason: 'expired' })
    expect(verifyModelPass(signer.mint({ exp: NOW - 1 }), ring, NOW)).toEqual({ ok: false, reason: 'expired' })
    expect(verifyModelPass(signer.mint({ exp: NOW + 60_000 }), ring, NOW).ok).toBe(true)
    expect(timeAsMs(1_800_000_000)).toBe(1_800_000_000_000)
    expect(timeAsMs(1_800_000_000_000)).toBe(1_800_000_000_000)
  })

  it('refuses a revoked jti and a revoked device', () => {
    expect(verifyModelPass(signer.mint({ jti: 'gone' }), keysOf(signer.jwk, ['gone']), NOW)).toEqual({ ok: false, reason: 'revoked' })
    expect(verifyModelPass(signer.mint(), keysOf(signer.jwk, [DEVICE]), NOW)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('refuses a pass signed by a key it does not hold, and a body changed after signing', () => {
    expect(verifyModelPass(other.mint(), ring, NOW)).toEqual({ ok: false, reason: 'bad_signature' })
    const [, signature] = signer.mint().split('.')
    const forged = Buffer.from(JSON.stringify({ scope: 'models', aud: 'cookrew-models', sub: 'eve', dev: DEVICE, jti: 'x', iat: 1, exp: 9e9 })).toString('base64url')
    expect(verifyModelPass(`${forged}.${signature}`, ring, NOW)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('names an unknown key when the pass says which key signed it', () => {
    const named = makeSigner('reg-2027')
    expect(verifyModelPass(named.mint(), ring, NOW)).toEqual({ ok: false, reason: 'unknown_key' })
    const held: PassKeys = { keys: new Map([['reg-2027', createPublicKey({ key: named.jwk as never, format: 'jwk' })]]), revoked: new Set() }
    expect(verifyModelPass(named.mint(), held, NOW).ok).toBe(true)
  })

  it('refuses what is not a pass at all', () => {
    for (const token of [undefined, '', 'abc', 'a.b.c', '!!.??', 'x'.repeat(5000), `${Buffer.from('[]').toString('base64url')}.AA`]) {
      expect(verifyModelPass(token, ring, NOW)).toMatchObject({ ok: false })
    }
    expect(verifyModelPass(signer.mint({ sub: 'Not A Name' }), ring, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(verifyModelPass(signer.mint({}, ['jti']), ring, NOW)).toEqual({ ok: false, reason: 'malformed' })
  })
})
