import { describe, expect, it, vi } from 'vitest'
import { CALL_MS, createGuestClient, PASS_REFRESH_MS, readEvents, type GuestClientDeps } from '../src/main/room/guest-client'
import { createGuestGate } from '../src/main/room/guest-gate'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { GUEST_PROOF_HEADER } from '../src/shared/room'
import { longAnswer } from './support/long-answer'
import { deviceKey, GUEST, NOW, OWNER, registry, SANDBOX } from './support/room-fixtures'

/**
 * A GUEST'S DESKTOP (S6): passes minted and kept in main, renewed at eight
 * minutes, a proof the room accepts on every call, and nothing past the room's
 * routes sent at all.
 */

const ROOM = { owner: OWNER, deviceId: SANDBOX }

function client(over: Partial<GuestClientDeps> = {}) {
  let clock = NOW
  const reg = registry()
  const key = deviceKey()
  let minted = 0
  const mintPass = vi.fn(async () => {
    minted += 1
    return { ok: true as const, value: { pass: reg.pass(key, { jti: `jti-${minted}`, exp: clock + 600_000 }), exp: clock + 600_000 } }
  })
  const sent: { route: string; init: RequestInit }[] = []
  const relayed = vi.fn(async (_device: string, route: string, init: RequestInit) => {
    sent.push({ route, init })
    return { ok: true as const, response: new Response(JSON.stringify({ messages: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) }
  })
  const deps: GuestClientDeps = {
    publicJwk: () => key.jwk,
    sign: (message) => key.sign(message),
    mintPass,
    relayed,
    now: () => clock,
    ...over
  }
  return { c: createGuestClient(deps), mintPass, relayed, sent, reg, tick: (ms: number) => void (clock += ms), now: () => clock }
}

const header = (init: RequestInit, name: string): string => (init.headers as Record<string, string>)[name]

describe('the guest client', () => {
  it('keeps one pass for eight minutes, then asks for a new one', async () => {
    const { c, mintPass, tick } = client()
    await c.call(ROOM, 'GET', 'api/room')
    await c.call(ROOM, 'GET', 'api/room/messages?after=0')
    expect(mintPass).toHaveBeenCalledTimes(1)
    tick(PASS_REFRESH_MS - 1)
    await c.call(ROOM, 'GET', 'api/room')
    expect(mintPass).toHaveBeenCalledTimes(1)
    tick(1)
    await c.call(ROOM, 'GET', 'api/room')
    expect(mintPass).toHaveBeenCalledTimes(2)
  })

  it('reads an answer that states no length up to 3 MB, then lets go of it', async () => {
    const long = longAnswer(8 * 1024 * 1024, 200, '{"messages":[]}')
    const { c } = client({ relayed: async () => ({ ok: true as const, response: long.response }) })
    expect(await c.call(ROOM, 'GET', 'api/room')).toEqual({ status: 200, body: null })
    expect(long.seen.taken).toBeLessThanOrEqual(3 * 1024 * 1024 + 16 * 1024)
    expect(long.seen.letGo).toBe(true)
    // One under it is read, its length stated or not.
    const short = longAnswer(1024 * 1024, 200, '{"messages":[]}')
    const other = client({ relayed: async () => ({ ok: true as const, response: short.response }) })
    expect(await other.c.call(ROOM, 'GET', 'api/room')).toEqual({ status: 200, body: { messages: [] } })
  })

  it('has so long for its answer, however it comes, and then nobody answered', async () => {
    // The longest answer, 3 MB, on a line of 22 KB/s, and the relay's half minute for a first word.
    expect(CALL_MS).toBeGreaterThan(((3 * 1024 * 1024) / 22_000 + 30) * 1000)
    // As a fetch does: a signal ends it, before its head and after.
    const until = (signal?: AbortSignal | null): Promise<never> => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
    const drip = (signal?: AbortSignal | null): Response =>
      new Response(new ReadableStream<Uint8Array>({ start: (c) => void until(signal).catch((why) => c.error(why)), pull: async (c) => (await new Promise((r) => setTimeout(r, 5)), c.enqueue(new Uint8Array([0x20]))) }))
    const never = client({ callMs: 60, relayed: async (_id, _route, init) => until(init.signal) })
    const slow = client({ callMs: 60, relayed: async (_id, _route, init) => ({ ok: true as const, response: drip(init.signal) }) })
    for (const { c } of [never, slow]) expect(await c.call(ROOM, 'GET', 'api/room')).toEqual({ status: 0, body: null })
    // An answer that is no JSON keeps its status, and one that came in time is not touched.
    const odd = client({ callMs: 5_000, relayed: async () => ({ ok: true as const, response: new Response('no', { status: 502 }) }) })
    expect(await odd.c.call(ROOM, 'GET', 'api/room')).toEqual({ status: 502, body: null })
  })

  it('mints one pass for calls made together', async () => {
    const { c, mintPass } = client()
    await Promise.all([c.call(ROOM, 'GET', 'api/room'), c.call(ROOM, 'GET', 'api/room/diff'), c.call(ROOM, 'GET', 'api/room')])
    expect(mintPass).toHaveBeenCalledTimes(1)
  })

  it('sends the pass as a bearer and a proof the room’s gate accepts, a new one each call', async () => {
    const { c, sent, reg, now } = client()
    await c.call(ROOM, 'GET', 'api/room/messages?after=3')
    await c.call(ROOM, 'GET', 'api/room/messages?after=3')
    const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, now()), self: () => ({ username: OWNER, deviceId: SANDBOX }), now })
    for (const one of sent) {
      const pass = header(one.init, 'authorization').replace(/^Bearer /, '')
      const admitted = await gate.admit({ method: 'GET', path: '/api/room/messages?after=3', pass, proof: header(one.init, GUEST_PROOF_HEADER), bridgedDeviceId: null, hint: GUEST })
      expect(admitted).toMatchObject({ username: GUEST })
    }
    expect(header(sent[0].init, GUEST_PROOF_HEADER)).not.toBe(header(sent[1].init, GUEST_PROOF_HEADER))
  })

  it('a 401 gets one fresh pass and one more try, no more', async () => {
    const reg = registry()
    const key = deviceKey()
    const mintPass = vi.fn(async () => ({ ok: true as const, value: { pass: reg.pass(key), exp: NOW + 600_000 } }))
    const relayed = vi.fn(async () => ({ ok: true as const, response: new Response('{"error":"no"}', { status: 401 }) }))
    const c = createGuestClient({ publicJwk: () => key.jwk, sign: key.sign, mintPass, relayed, now: () => NOW })
    expect((await c.call(ROOM, 'GET', 'api/room')).status).toBe(401)
    expect(relayed).toHaveBeenCalledTimes(2)
    expect(mintPass).toHaveBeenCalledTimes(2)
  })

  it('sends nothing past the room’s routes, and nothing when not a guest or signed out', async () => {
    const { c, relayed } = client()
    for (const route of ['api/presets', 'api/room/../presets', 'api/room?x=<script>', 'api/sandboxes']) {
      expect((await c.call(ROOM, 'GET', route)).status, route).toBe(0)
    }
    expect(relayed).not.toHaveBeenCalled()
    const refused = client({ mintPass: async () => ({ ok: false, reason: 'denied' }) })
    expect((await refused.c.call(ROOM, 'GET', 'api/room')).status).toBe(0)
    expect(refused.relayed).not.toHaveBeenCalled()
    const out = client({ publicJwk: () => null, sign: () => null })
    expect((await out.c.call(ROOM, 'GET', 'api/room')).status).toBe(0)
  })

  it('reads a stream’s message events', async () => {
    const frames = 'event: hb\ndata: 1\n\nevent: message\ndata: {"id":1,"at":1,"author":{"username":"mira","role":"guest"},"text":"hi"}\n\n:ok\n\n'
    const body = new Response(frames).body as ReadableStream<Uint8Array>
    const seen: [string, unknown][] = []
    await readEvents(body.getReader(), (event, data) => seen.push([event, data]))
    expect(seen.map(([event]) => event)).toEqual(['hb', 'message'])
  })
})
