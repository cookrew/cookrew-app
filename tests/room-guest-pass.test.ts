import { describe, expect, it, vi } from 'vitest'
import { createGuestGate, type GuestAsk } from '../src/main/room/guest-gate'
import { createV2CallTokenVerifier, v2AnyGrantClaimsFor, v2GuestClaimsFor, verifyV2GuestPass } from '../src/main/v2-call-token'
import { deviceKey, GUEST, GUEST_DEVICE, NOW, OWNER, proofHeader, registry, SANDBOX, type DeviceKey, type Registry } from './support/room-fixtures'

/**
 * A GUEST'S PASS AT THE ROOM'S DOOR (S6): cookrew.dev's signature, the one
 * scope, this account's this device, not expired, nothing cut off, and a
 * fresh signature from the device key the pass names, spent once.
 */

const PATH = '/api/room/messages?after=0'

function setup(over: { revoked?: readonly string[]; now?: () => number } = {}): { reg: Registry; key: DeviceKey; gate: ReturnType<typeof createGuestGate>; ask: (o?: Partial<GuestAsk> & { passOver?: Record<string, unknown>; at?: number }) => GuestAsk } {
  const reg = registry(over.revoked ?? [])
  const key = deviceKey()
  const now = over.now ?? (() => NOW)
  const gate = createGuestGate({
    verify: async (pass) => verifyV2GuestPass(pass, reg.material, now()),
    self: () => ({ username: OWNER, deviceId: SANDBOX }),
    now
  })
  const ask = (o: Partial<GuestAsk> & { passOver?: Record<string, unknown>; at?: number } = {}): GuestAsk => ({
    method: 'GET',
    path: PATH,
    pass: reg.pass(key, o.passOver),
    proof: proofHeader(key, o.method ?? 'GET', o.path ?? PATH, o.at ?? NOW),
    bridgedDeviceId: GUEST_DEVICE,
    hint: GUEST,
    ...o
  })
  return { reg, key, gate, ask }
}

describe('the guest pass claims', () => {
  it('reads exactly the guest scope, and never as any other pass', () => {
    const { reg, key } = setup()
    const pass = reg.pass(key)
    expect(v2GuestClaimsFor(pass, NOW)).toMatchObject({ username: GUEST, owner: OWNER, dev: SANDBOX, gdev: GUEST_DEVICE, jkt: key.jkt, sid: 'sid-1', jti: 'jti-1' })
    // No door that reads device, watch, machine or phone passes reads this one.
    expect(v2AnyGrantClaimsFor(pass, NOW)).toBeNull()
    for (const scope of ['grant', 'machine-grant', 'call', 'session', 'Guest']) {
      expect(v2GuestClaimsFor(reg.pass(key, { scope }), NOW), scope).toBeNull()
    }
  })

  it('refuses a pass naming the owner as their own guest, an aud, or a bad key thumbprint', () => {
    const { reg, key } = setup()
    expect(v2GuestClaimsFor(reg.pass(key, { sub: OWNER }), NOW)).toBeNull()
    expect(v2GuestClaimsFor(reg.pass(key, { aud: '@drej/x' }), NOW)).toBeNull()
    expect(v2GuestClaimsFor(reg.pass(key, { jkt: 'short' }), NOW)).toBeNull()
    expect(v2GuestClaimsFor(reg.pass(key, { gdev: '' }), NOW)).toBeNull()
  })

  it('verifies the signature, the expiry and every revoked id', () => {
    const { reg, key } = setup()
    expect(verifyV2GuestPass(reg.pass(key), reg.material, NOW)).not.toBeNull()
    expect(verifyV2GuestPass(reg.pass(key, { exp: NOW }), reg.material, NOW)).toBeNull()
    for (const id of [SANDBOX, 'jti-1', GUEST_DEVICE, 'sid-1']) {
      expect(verifyV2GuestPass(reg.pass(key), { ...reg.material, revoked: [id] }, NOW), id).toBeNull()
    }
    const forged = `${reg.pass(key).split('.')[0]}.${registry().pass(key).split('.')[1]}`
    expect(verifyV2GuestPass(forged, reg.material, NOW)).toBeNull()
  })

  it('the cached verifier fetches again on a revoked hit, as for any pass', async () => {
    const reg = registry()
    const key = deviceKey()
    const fetch = vi.fn().mockResolvedValueOnce({ ...reg.material, revoked: ['jti-1'] }).mockResolvedValue(reg.material)
    const verifier = createV2CallTokenVerifier({ keys: { fetch }, now: () => NOW })
    // Cut off on the cached list: asked again, and the current list no longer names it.
    expect(await verifier.guest?.(reg.pass(key))).not.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    // Good on the cached list: not asked again.
    expect(await verifier.guest?.(reg.pass(key, { jti: 'jti-2' }))).not.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    // Cut off on the current list: refused.
    const refused = createV2CallTokenVerifier({ keys: { fetch: async () => ({ ...reg.material, revoked: ['sid-1'] }) }, now: () => NOW })
    expect(await refused.guest?.(reg.pass(key))).toBeNull()
  })

  it('verifies the original pass when a key refresh recovers after a transient failure', async () => {
    const { reg, key } = setup()
    const fetch = vi.fn().mockRejectedValueOnce(new Error('registry unavailable')).mockResolvedValueOnce(null).mockResolvedValue(reg.material)
    const verifier = createV2CallTokenVerifier({ keys: { fetch }, now: () => NOW })
    expect(await verifier.guest?.(reg.pass(key))).toMatchObject({ username: GUEST })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('still refuses a revoked pass when the keys recover, and distinguishes a persistent outage', async () => {
    const { reg, key } = setup()
    const fetch = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue({ ...reg.material, revoked: ['jti-1'] })
    const recovered = createV2CallTokenVerifier({ keys: { fetch }, now: () => NOW })
    expect(await recovered.guest?.(reg.pass(key))).toBeNull()
    const unreachable = createV2CallTokenVerifier({ keys: { fetch: async () => null }, now: () => NOW })
    expect(await unreachable.guest?.(reg.pass(key))).toBe('unreachable')
  })

})

describe('the guest gate', () => {
  it('admits a good pass with a fresh proof, once', async () => {
    const { gate, ask } = setup()
    const one = ask()
    expect(await gate.admit(one)).toEqual({ username: GUEST, gdev: GUEST_DEVICE, jti: 'jti-1', exp: NOW + 600_000 })
    // The same proof again: a replay.
    expect(await gate.admit(one)).toBeNull()
    // A new moment is a new proof.
    expect(await gate.admit(ask({ at: NOW + 1 }))).not.toBeNull()
  })

  it('refuses a wrong scope, another device, another owner, an expired pass', async () => {
    const { gate, ask } = setup()
    expect(await gate.admit(ask({ passOver: { scope: 'grant' } }))).toBeNull()
    expect(await gate.admit(ask({ passOver: { dev: '99999999-2222-4333-8444-555555555555' }, at: NOW + 1 }))).toBeNull()
    expect(await gate.admit(ask({ passOver: { owner: 'someone' }, at: NOW + 2 }))).toBeNull()
    expect(await gate.admit(ask({ passOver: { exp: NOW - 1 }, at: NOW + 3 }))).toBeNull()
  })

  it('refuses a pass whose jti, guest device or sign-in was revoked', async () => {
    for (const id of ['jti-1', GUEST_DEVICE, 'sid-1', SANDBOX]) {
      const { gate, ask } = setup({ revoked: [id] })
      expect(await gate.admit(ask()), id).toBeNull()
    }
  })

  it('refuses a proof by another key, over another path or method, or with a bad signature', async () => {
    const { gate, ask } = setup()
    const other = deviceKey()
    expect(await gate.admit(ask({ proof: proofHeader(other, 'GET', PATH, NOW) }))).toBeNull()
    expect(await gate.admit(ask({ proof: proofHeader(setup().key, 'GET', PATH, NOW + 1) }))).toBeNull()
    const { gate: g2, ask: a2, key } = setup()
    expect(await g2.admit(a2({ proof: proofHeader(key, 'GET', '/api/room/diff', NOW) }))).toBeNull()
    expect(await g2.admit(a2({ method: 'POST', proof: proofHeader(key, 'GET', PATH, NOW + 1) }))).toBeNull()
    // Another key's JWK shown with this key's signature: the thumbprint is not the pass's.
    expect(await g2.admit(a2({ proof: proofHeader(key, 'GET', PATH, NOW + 2, other.jwk) }))).toBeNull()
    const good = proofHeader(key, 'GET', PATH, NOW + 3)
    const broken = `${good.slice(0, -4)}AAAA`
    expect(await g2.admit(a2({ proof: broken }))).toBeNull()
    expect(await g2.admit(a2({ proof: 'not-a-proof' }))).toBeNull()
    expect(await g2.admit(a2({ proof: null }))).toBeNull()
    expect(await g2.admit(a2({ pass: null }))).toBeNull()
  })

  it('holds the clock to ±60 s', async () => {
    const { gate, ask } = setup()
    expect(await gate.admit(ask({ at: NOW - 60_000 }))).not.toBeNull()
    expect(await gate.admit(ask({ at: NOW + 60_000 }))).not.toBeNull()
    expect(await gate.admit(ask({ at: NOW - 60_001 }))).toBeNull()
    expect(await gate.admit(ask({ at: NOW + 60_001 }))).toBeNull()
  })

  it('refuses a device or a name the relay says is not the pass’s', async () => {
    const { gate, ask } = setup()
    expect(await gate.admit(ask({ bridgedDeviceId: '00000000-0000-4000-8000-000000000000' }))).toBeNull()
    expect(await gate.admit(ask({ hint: 'someone-else', at: NOW + 1 }))).toBeNull()
    // No word from the relay is not a refusal: the pass and the proof are the authority.
    expect(await gate.admit(ask({ bridgedDeviceId: null, hint: null, at: NOW + 2 }))).not.toBeNull()
  })

  it('a P-256 device key works, and a rewritten signature over a spent line is still a replay', async () => {
    const reg = registry()
    const key = deviceKey('p256')
    const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, NOW), self: () => ({ username: OWNER, deviceId: SANDBOX }), now: () => NOW })
    const first: GuestAsk = { method: 'GET', path: PATH, pass: reg.pass(key), proof: proofHeader(key, 'GET', PATH, NOW), bridgedDeviceId: null, hint: null }
    expect(await gate.admit(first)).not.toBeNull()
    // ECDSA signs afresh each time: a second signature of the same line is a different string.
    expect(await gate.admit({ ...first, proof: proofHeader(key, 'GET', PATH, NOW) })).toBeNull()
  })

  it('asks cookrew.dev nothing for a pass that is not for this device or key', async () => {
    const reg = registry()
    const key = deviceKey()
    const verify = vi.fn(async (pass: string) => verifyV2GuestPass(pass, reg.material, NOW))
    const gate = createGuestGate({ verify, self: () => ({ username: OWNER, deviceId: SANDBOX }), now: () => NOW })
    await gate.admit({ method: 'GET', path: PATH, pass: reg.pass(key, { dev: 'other' }), proof: proofHeader(key, 'GET', PATH, NOW), bridgedDeviceId: null, hint: null })
    await gate.admit({ method: 'GET', path: PATH, pass: reg.pass(key), proof: proofHeader(deviceKey(), 'GET', PATH, NOW), bridgedDeviceId: null, hint: null })
    expect(verify).not.toHaveBeenCalled()
  })

  it('admits nobody while this sandbox is signed out', async () => {
    const reg = registry()
    const key = deviceKey()
    const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, NOW), self: () => null, now: () => NOW })
    expect(await gate.admit({ method: 'GET', path: PATH, pass: reg.pass(key), proof: proofHeader(key, 'GET', PATH, NOW), bridgedDeviceId: null, hint: null })).toBeNull()
  })
})
