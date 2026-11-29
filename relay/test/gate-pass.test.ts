import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CALLER_IN_FLIGHT_MS, createPassGate, retiredDigest } from '../src/gate-pass'
import { createKeyRing } from '../src/keys'
import { PASS_SKEW_MS, type PassRefusal } from '../src/pass'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createV2 } from '../../registry/src/v2-routes'
import { V2_FILE } from '../../registry/src/v2-accounts'
import { DESKTOP, NODE_ID, PHONE, makeSigner } from './support/pass-kit'

/**
 * THE RELAY'S GATE, OVER A PASS (relay/src/gate.ts · CanvasGate).
 *
 * A desktop opens its own line with a `line` pass as a Bearer, and only for a
 * device the pass itself counts among the account's machines. A caller shows
 * a `caller` pass in the relay's own header; Authorization belongs to the
 * machine and crosses unread. No cookie admits anyone. A deleted account is
 * known by the registry's own digest of its name, never the name.
 */

const signer = makeSigner('gate-key')
const revokedIds: { ids: string[]; retired: string[] } = { ids: [], retired: [] }
const keys = createKeyRing({
  pinned: [signer.jwk],
  keysUrl: 'https://keys.example/v2/keys',
  pollMs: 60_000,
  fetch: (async () =>
    new Response(JSON.stringify({ keys: [signer.jwk], revoked: revokedIds.ids, retired: revokedIds.retired }))) as unknown as typeof fetch
})
const verdicts: { role: string; reason: PassRefusal | 'ok' }[] = []
const gate = createPassGate({
  keys,
  nodeId: NODE_ID,
  consoleOrigin: 'https://console.cookrew.dev',
  onVerdict: (role, verdict) => verdicts.push({ role, reason: verdict.ok ? 'ok' : verdict.reason })
})

const request = (headers: Record<string, string>): IncomingMessage => ({ headers }) as unknown as IncomingMessage
const linePass = (over: Record<string, unknown> = {}): string => signer.mint({ role: 'line', ...over })
const callerPass = (over: Record<string, unknown> = {}): string => signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone', ...over })

// With a keys url, nothing is admitted before the first list has come (pass.test.ts).
beforeAll(async () => {
  expect(await keys.refresh()).toBe(true)
})

describe('a desktop’s own line', () => {
  it('is admitted with a line pass as a Bearer, as the desktop it names', () => {
    expect(gate.line(request({ authorization: `Bearer ${linePass()}` }))).toEqual({
      account: 'owner',
      tokenDevice: DESKTOP,
      device: { id: DESKTOP, name: 'This Mac' },
      machines: [DESKTOP, PHONE]
    })
  })

  it('is refused for a device the pass does not count among the account’s machines', () => {
    expect(gate.line(request({ authorization: `Bearer ${linePass({ mach: [PHONE] })}` }))).toBeNull()
  })

  it('is refused with a caller’s pass, with the relay header, with a cookie, with no Bearer', () => {
    expect(gate.line(request({ authorization: `Bearer ${callerPass()}` }))).toBeNull()
    expect(gate.line(request({ [RELAY_SESSION_HEADER]: linePass() }))).toBeNull()
    expect(gate.line(request({ cookie: `cookrew_session=${linePass()}` }))).toBeNull()
    expect(gate.line(request({ authorization: `Basic ${linePass()}` }))).toBeNull()
    expect(gate.line(request({}))).toBeNull()
  })

  it('is refused with a pass for another relay', () => {
    expect(gate.line(request({ authorization: `Bearer ${linePass({ aud: 'relay:elsewhere' })}` }))).toBeNull()
  })
})

describe('a caller', () => {
  it('is admitted with a caller pass in the relay header', () => {
    expect(gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))).toEqual({
      account: 'owner',
      tokenDevice: PHONE,
      device: { id: PHONE, name: 'A phone' },
      machines: [DESKTOP, PHONE]
    })
  })

  it('is refused with a line pass, or a caller pass sent as the machine’s credential', () => {
    expect(gate.caller(request({ [RELAY_SESSION_HEADER]: linePass() }))).toBeNull()
    expect(gate.caller(request({ authorization: `Bearer ${callerPass()}` }))).toBeNull()
    expect(gate.caller(request({ [RELAY_SESSION_HEADER]: '' }))).toBeNull()
  })

  it('is refused once its sitting is revoked and the list polled', async () => {
    const pass = callerPass({ sid: 'sitting-gate' })
    expect(gate.caller(request({ [RELAY_SESSION_HEADER]: pass }))).not.toBeNull()
    revokedIds.ids = ['sitting-gate']
    await keys.refresh()
    expect(gate.caller(request({ [RELAY_SESSION_HEADER]: pass }))).toBeNull()
    revokedIds.ids = []
    await keys.refresh()
  })
})

describe('the rest of the gate', () => {
  it('reports every verdict with its reason, for metrics, and never to the asker', () => {
    const before = verdicts.length
    gate.line(request({ authorization: `Bearer ${linePass({ aud: 'relay:elsewhere' })}` }))
    gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))
    expect(verdicts.slice(before)).toEqual([
      { role: 'line', reason: 'wrong_audience' },
      { role: 'caller', reason: 'ok' }
    ])
  })

  it('says the configured console origin', () => {
    expect(gate.consoleOrigin).toBe('https://console.cookrew.dev')
  })

  it('knows a retired account by digest, from the polled list', async () => {
    expect(gate.isRetired('gone-owner')).toBe(false)
    revokedIds.retired = [retiredDigest('gone-owner')]
    await keys.refresh()
    expect(gate.isRetired('gone-owner')).toBe(true)
    expect(gate.isRetired('Gone-Owner ')).toBe(true)
    expect(gate.isRetired('owner')).toBe(false)
    revokedIds.retired = []
    await keys.refresh()
  })
})

describe('a deleted account', () => {
  it('is let in neither as a line nor as a caller, though its passes are well signed and in date', async () => {
    const line = linePass({ sub: 'deleted-owner' })
    const caller = callerPass({ sub: 'deleted-owner' })
    expect(gate.line(request({ authorization: `Bearer ${line}` }))).not.toBeNull()
    revokedIds.retired = [retiredDigest('deleted-owner')]
    await keys.refresh()
    try {
      const before = verdicts.length
      expect(gate.line(request({ authorization: `Bearer ${line}` }))).toBeNull()
      expect(gate.caller(request({ [RELAY_SESSION_HEADER]: caller }))).toBeNull()
      expect(verdicts.slice(before)).toEqual([
        { role: 'line', reason: 'retired' },
        { role: 'caller', reason: 'retired' }
      ])
      // Every other account is let in as before.
      expect(gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))).not.toBeNull()
    } finally {
      revokedIds.retired = []
      await keys.refresh()
    }
  })
})

describe('a caller the gate let in, asked again', () => {
  it('still stands while its pass does', () => {
    const caller = gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))
    expect(caller).not.toBeNull()
    expect(gate.stillValid?.(caller!)).toBe(true)
  })

  it('no longer stands once its sitting, its device or its token id is revoked', async () => {
    const bySitting = gate.line(request({ authorization: `Bearer ${linePass({ sid: 'held-sitting' })}` }))!
    const byToken = gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass({ jti: 'held-jti' }) }))!
    const other = gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))!
    revokedIds.ids = ['held-sitting', 'held-jti']
    await keys.refresh()
    try {
      expect(gate.stillValid?.(bySitting)).toBe(false)
      expect(gate.stillValid?.(byToken)).toBe(false)
      expect(gate.stillValid?.(other)).toBe(true)
    } finally {
      revokedIds.ids = []
      await keys.refresh()
    }
  })

  it('no longer stands once its account is deleted', async () => {
    const held = gate.caller(request({ [RELAY_SESSION_HEADER]: callerPass({ sub: 'leaving-owner' }) }))!
    revokedIds.retired = [retiredDigest('leaving-owner')]
    await keys.refresh()
    try {
      expect(gate.stillValid?.(held)).toBe(false)
    } finally {
      revokedIds.retired = []
      await keys.refresh()
    }
  })

  it('a line no longer stands once its pass runs out (it renews in place instead)', () => {
    let now = Date.now()
    const timed = createPassGate({ keys, nodeId: NODE_ID, consoleOrigin: null, now: () => now })
    const held = timed.line(request({ authorization: `Bearer ${linePass({ iat: now, exp: now + 1000 })}` }))!
    now += 1000 + PASS_SKEW_MS
    expect(timed.stillValid?.(held)).toBe(true)
    now += 1
    expect(timed.stillValid?.(held)).toBe(false)
  })

  // A caller's pass lets an exchange START; one already running (a live view's
  // sealed down stream) is not cut just because the pass ran out. Owner's phone,
  // 2026-11-29: the live view was cut every ~11 minutes. Revocation, a deleted
  // account, a withdrawn key and a stale list still cut it at once; and nothing
  // runs on for more than CALLER_IN_FLIGHT_MS past the pass.
  it('a caller already running is not cut by its pass running out, only by a revocation or the in-flight limit', async () => {
    let now = Date.now()
    const timed = createPassGate({ keys, nodeId: NODE_ID, consoleOrigin: null, now: () => now })
    const held = timed.caller(request({ [RELAY_SESSION_HEADER]: callerPass({ iat: now, exp: now + 1000, jti: 'running-jti' }) }))!
    now += 1000 + PASS_SKEW_MS + 30 * 60_000
    expect(timed.stillValid?.(held)).toBe(true)
    // A new exchange on the same pass is refused at the door.
    expect(timed.caller(request({ [RELAY_SESSION_HEADER]: callerPass({ iat: now - 40 * 60_000, exp: now - 30 * 60_000 }) }))).toBeNull()
    revokedIds.ids = ['running-jti']
    await keys.refresh()
    try {
      expect(timed.stillValid?.(held)).toBe(false)
    } finally {
      revokedIds.ids = []
      await keys.refresh()
    }
    expect(timed.stillValid?.(held)).toBe(true)
    now += CALLER_IN_FLIGHT_MS
    expect(timed.stillValid?.(held)).toBe(false)
  })

  it('no longer stands while the revocation list is stale, and stands again once it is not', async () => {
    let now = Date.now()
    const registry = { up: true }
    const ring = createKeyRing({
      pinned: [signer.jwk],
      keysUrl: 'https://keys.example/v2/keys',
      pollMs: 60_000,
      maxStaleMs: 60_000,
      now: () => now,
      fetch: (async () => {
        if (!registry.up) throw new Error('registry unreachable')
        return new Response(JSON.stringify({ keys: [signer.jwk], revoked: [] }))
      }) as unknown as typeof fetch
    })
    const staleable = createPassGate({ keys: ring, nodeId: NODE_ID, consoleOrigin: null, now: () => now })
    // Before the first list: nobody, whatever they hold.
    registry.up = false
    expect(staleable.caller(request({ [RELAY_SESSION_HEADER]: callerPass() }))).toBeNull()
    await ring.settled()
    registry.up = true
    await ring.refresh()
    const held = staleable.caller(request({ [RELAY_SESSION_HEADER]: callerPass({ iat: now, exp: now + 3_600_000 }) }))!
    expect(staleable.stillValid?.(held)).toBe(true)
    // The registry goes quiet for longer than maxStaleMs.
    registry.up = false
    now += 60_001
    expect(staleable.stillValid?.(held)).toBe(false)
    await ring.settled()
    registry.up = true
    await ring.refresh()
    expect(staleable.stillValid?.(held)).toBe(true)
  })

  it('says a device is gone once its id is on the revoked list, which is how a deleted account’s devices are published', async () => {
    expect(gate.deviceGone?.(PHONE)).toBe(false)
    revokedIds.ids = [PHONE]
    await keys.refresh()
    try {
      expect(gate.deviceGone?.(PHONE)).toBe(true)
      expect(gate.deviceGone?.(DESKTOP)).toBe(false)
    } finally {
      revokedIds.ids = []
      await keys.refresh()
    }
  })

  it('is refused for anyone the gate did not let in itself', () => {
    const forged = { account: 'owner', tokenDevice: PHONE, device: { id: PHONE, name: 'A phone' }, machines: [DESKTOP, PHONE] }
    expect(gate.stillValid?.(forged)).toBe(false)
  })
})

describe('a line’s pass, renewed in place (renewLine)', () => {
  /** A second machine of the same account: a line pass it holds is for its own line, not this one. */
  const OTHER_MAC = '2b3c4d5e-6f70-4182-9394-a5b6c7d8e9f0'
  const seatOn = (pass: string) => {
    const caller = gate.line(request({ authorization: `Bearer ${pass}` }))
    expect(caller).not.toBeNull()
    return caller!
  }
  /** A line pass of one sitting, running out `ms` from now. */
  const sittingPass = (sid: string, ms: number, over: Record<string, unknown> = {}): string => {
    const now = Date.now()
    return linePass({ sid, iat: now, exp: now + ms, ...over })
  }

  it('seats a later pass of the same desktop and sitting, and the line then stands on it', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const exp = Date.now() + 600_000
    const result = gate.renewLine?.(seated, seated, linePass({ sid, exp }))
    expect(result).toMatchObject({ ok: true, exp, already: false })
    const next = result?.ok === true ? result.caller : null
    expect(next).toEqual({ account: 'owner', tokenDevice: DESKTOP, device: { id: DESKTOP, name: 'This Mac' }, machines: [DESKTOP, PHONE] })
    expect(next).not.toBe(seated)
    expect(gate.stillValid?.(next!)).toBe(true)
  })

  it('answers a renewal already made as made, so a desktop that lost the answer can ask again', () => {
    const sid = randomUUID()
    const old = sittingPass(sid, 60_000)
    const exp = Date.now() + 600_000
    const next = linePass({ sid, exp })
    const seatedOld = seatOn(old)
    const first = gate.renewLine?.(seatedOld, seatedOld, next)
    expect(first?.ok).toBe(true)
    const seat = first?.ok === true ? first.caller : null
    // The old pass shown again, the new one already seated: nothing changes.
    expect(gate.renewLine?.(seat!, seatOn(old), next)).toEqual({ ok: true, caller: seat, exp, already: true })
  })

  it('refuses a pass for another device, another account or another sitting', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const machines = { mach: [DESKTOP, OTHER_MAC, PHONE] }
    expect(gate.renewLine?.(seated, seated, sittingPass(sid, 600_000, { dev: OTHER_MAC, ...machines }))).toEqual({ ok: false, reason: 'other_line' })
    expect(gate.renewLine?.(seated, seated, sittingPass(sid, 600_000, { sub: 'intruder' }))).toEqual({ ok: false, reason: 'other_line' })
    expect(gate.renewLine?.(seated, seated, sittingPass(randomUUID(), 600_000))).toEqual({ ok: false, reason: 'other_line' })
  })

  it('refuses a caller’s pass, a pass for another relay, one signed by another key, and one that is not a pass', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const later = Date.now() + 600_000
    const refusals = [
      callerPass({ dev: DESKTOP, sid, exp: later }),
      linePass({ sid, exp: later, aud: 'relay:elsewhere' }),
      makeSigner('gate-key').mint({ role: 'line', sid, exp: later }),
      'not-a-pass',
      ''
    ].map((next) => gate.renewLine?.(seated, seated, next))
    expect(refusals.every((one) => one?.ok === false)).toBe(true)
    expect(refusals.map((one) => (one?.ok === false ? one.reason : 'ok'))).toEqual([
      'pass_wrong_role',
      'pass_wrong_audience',
      'pass_bad_signature',
      'pass_malformed',
      'pass_malformed'
    ])
  })

  it('refuses a pass for a device the account does not list as a machine', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    expect(gate.renewLine?.(seated, seated, sittingPass(sid, 600_000, { mach: [PHONE] }))).toEqual({ ok: false, reason: 'not_a_machine' })
  })

  it('refuses a run-out pass, a revoked one and a deleted account’s', async () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const now = Date.now()
    expect(gate.renewLine?.(seated, seated, linePass({ sid, iat: now - 3_600_000, exp: now - PASS_SKEW_MS - 1 }))).toEqual({
      ok: false,
      reason: 'pass_expired'
    })
    const revokedJti = randomUUID()
    revokedIds.ids = [revokedJti]
    await keys.refresh()
    try {
      expect(gate.renewLine?.(seated, seated, sittingPass(sid, 600_000, { jti: revokedJti }))).toEqual({ ok: false, reason: 'pass_revoked' })
    } finally {
      revokedIds.ids = []
      await keys.refresh()
    }
    const leaving = seatOn(sittingPass(sid, 60_000, { sub: 'leaving-renewer' }))
    revokedIds.retired = [retiredDigest('leaving-renewer')]
    await keys.refresh()
    try {
      // The seat is the deleted account's too, so it is the seat that no longer stands.
      expect(gate.renewLine?.(leaving, leaving, sittingPass(sid, 600_000, { sub: 'leaving-renewer' }))).toEqual({ ok: false, reason: 'seat_ended' })
    } finally {
      revokedIds.retired = []
      await keys.refresh()
    }
  })

  it('refuses a pass that does not run later than the one the line stands on', () => {
    const sid = randomUUID()
    const now = Date.now()
    const seated = seatOn(linePass({ sid, iat: now, exp: now + 600_000 }))
    expect(gate.renewLine?.(seated, seated, linePass({ sid, iat: now, exp: now + 600_000 }))).toEqual({ ok: false, reason: 'not_later' })
    expect(gate.renewLine?.(seated, seated, linePass({ sid, iat: now, exp: now + 300_000 }))).toEqual({ ok: false, reason: 'not_later' })
  })

  it('refuses when the pass shown is not the one the line stands on, though it is the same desktop’s', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const another = seatOn(sittingPass(sid, 60_000))
    expect(gate.renewLine?.(seated, another, sittingPass(sid, 600_000))).toEqual({ ok: false, reason: 'not_seated' })
  })

  it('refuses once the seated pass no longer stands: a renewal does not bring a line back', () => {
    let now = Date.now()
    const timed = createPassGate({ keys, nodeId: NODE_ID, consoleOrigin: null, now: () => now })
    const sid = randomUUID()
    const seated = timed.line(request({ authorization: `Bearer ${linePass({ sid, iat: now, exp: now + 1_000 })}` }))!
    const next = linePass({ sid, iat: now, exp: now + 600_000 })
    now += 1_000 + PASS_SKEW_MS + 1
    expect(timed.renewLine?.(seated, seated, next)).toEqual({ ok: false, reason: 'seat_ended' })
  })

  it('refuses a seat, or a pass shown, that the gate did not let in itself', () => {
    const sid = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000))
    const forged = { account: 'owner', tokenDevice: DESKTOP, device: { id: DESKTOP, name: 'This Mac' }, machines: [DESKTOP, PHONE] }
    expect(gate.renewLine?.(forged, seated, sittingPass(sid, 600_000))).toEqual({ ok: false, reason: 'not_admitted' })
    expect(gate.renewLine?.(seated, forged, sittingPass(sid, 600_000))).toEqual({ ok: false, reason: 'not_admitted' })
  })

  it('once renewed, stands on the new pass: its token id or sitting revoked ends it, the old pass’s token id does not', async () => {
    const sid = randomUUID()
    const oldJti = randomUUID()
    const newJti = randomUUID()
    const seated = seatOn(sittingPass(sid, 60_000, { jti: oldJti }))
    const result = gate.renewLine?.(seated, seated, sittingPass(sid, 600_000, { jti: newJti }))
    const renewed = result?.ok === true ? result.caller : null
    expect(renewed).not.toBeNull()
    try {
      revokedIds.ids = [oldJti]
      await keys.refresh()
      expect(gate.stillValid?.(renewed!)).toBe(true)
      revokedIds.ids = [newJti]
      await keys.refresh()
      expect(gate.stillValid?.(renewed!)).toBe(false)
      revokedIds.ids = [sid]
      await keys.refresh()
      expect(gate.stillValid?.(renewed!)).toBe(false)
    } finally {
      revokedIds.ids = []
      await keys.refresh()
    }
  })
})

describe('the retired digest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-retired-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('is the very digest the registry keeps for a deleted account', async () => {
    const v2 = createV2(dir, { secondStep: 'legacy', limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 } })
    const created = await v2.accounts.create({
      username: 'parity-gone',
      password: 'correct horse battery staple',
      device: {
        id: randomUUID(),
        kind: 'desktop',
        name: 'Gone Mac',
        jwk: generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as Record<string, string>
      }
    })
    expect(created.ok).toBe(true)
    expect(v2.accounts.close('parity-gone')).toBe(true)
    const stored = JSON.parse(readFileSync(path.join(dir, V2_FILE), 'utf8')) as { retired: { digest: string }[] }
    expect(stored.retired.map((one) => one.digest)).toEqual([retiredDigest('parity-gone')])
  })
})
