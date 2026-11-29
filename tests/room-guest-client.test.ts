import { describe, expect, it, vi } from 'vitest'
import { createGuestClient, PASS_REFRESH_MS, readEvents, type GuestClientDeps } from '../src/main/room/guest-client'
import { createGuestGate } from '../src/main/room/guest-gate'
import { registerRoomIpc } from '../src/main/room/room-ipc'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { GUEST_PROOF_HEADER } from '../src/shared/room'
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
    guestOf: async () => ({ ok: true, value: { rooms: [{ owner: OWNER, deviceId: SANDBOX, name: 'Lab', online: true }, { owner: 'BAD!', deviceId: 'x' }] } }),
    mintPass,
    relayed,
    now: () => clock,
    ...over
  }
  return { c: createGuestClient(deps), mintPass, relayed, sent, reg, tick: (ms: number) => void (clock += ms), now: () => clock }
}

const header = (init: RequestInit, name: string): string => (init.headers as Record<string, string>)[name]

describe('the guest client', () => {
  it('lists the rooms it may enter, dropping rows it cannot read', async () => {
    const { c } = client()
    expect(await c.list()).toEqual({ ok: true, rooms: [{ owner: OWNER, deviceId: SANDBOX, name: 'Lab', online: true }] })
  })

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
      expect(admitted?.username).toBe(GUEST)
    }
    expect(header(sent[0].init, GUEST_PROOF_HEADER)).not.toBe(header(sent[1].init, GUEST_PROOF_HEADER))
  })

  it('a 401 gets one fresh pass and one more try, no more', async () => {
    const reg = registry()
    const key = deviceKey()
    const mintPass = vi.fn(async () => ({ ok: true as const, value: { pass: reg.pass(key), exp: NOW + 600_000 } }))
    const relayed = vi.fn(async () => ({ ok: true as const, response: new Response('{"error":"no"}', { status: 401 }) }))
    const c = createGuestClient({ publicJwk: () => key.jwk, sign: key.sign, guestOf: async () => ({ ok: true, value: {} }), mintPass, relayed, now: () => NOW })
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

describe('the room IPC', () => {
  const handlers = (): Map<string, (...args: unknown[]) => unknown> => {
    const table = new Map<string, (...args: unknown[]) => unknown>()
    const c = createGuestClient({ publicJwk: () => null, sign: () => null, guestOf: async () => ({ ok: true, value: {} }), mintPass: async () => ({ ok: false, reason: 'denied' }), relayed: async () => ({ ok: false, reason: 'offline' }) })
    registerRoomIpc({
      handle: (channel, handler) => void table.set(channel, handler),
      client: c,
      push: () => undefined,
      guestsOf: async () => ({ ok: true, guests: [] }),
      setGuests: async (_id, names) => ({ ok: true, guests: names })
    })
    return table
  }

  it('checks every room it is asked for', async () => {
    const table = handlers()
    expect(await table.get('room:open')?.('Not A Name', SANDBOX)).toEqual({ status: 0, body: null })
    expect(await table.get('room:open')?.(OWNER, '../x')).toEqual({ status: 0, body: null })
    expect(await table.get('room:send')?.(OWNER, SANDBOX, 'x'.repeat(4001))).toEqual({ status: 0, body: null })
    expect(table.get('room:watch')?.(OWNER, 'nope', 0)).toBe(false)
  })

  it('reads a typed guest list, and refuses names that cannot be usernames before asking cookrew.dev', async () => {
    const table = handlers()
    expect(await table.get('sandbox:set-guests')?.(SANDBOX, '@Mira, bob  bob')).toEqual({ ok: true, guests: ['mira', 'bob'] })
    expect(await table.get('sandbox:set-guests')?.(SANDBOX, 'mira bad_name!')).toEqual({ ok: false, error: 'unknown_user', unknown: ['bad_name!'] })
    expect(await table.get('sandbox:set-guests')?.('not-a-device', 'mira')).toEqual({ ok: false, error: 'bad_device' })
    expect(await table.get('sandbox:set-guests')?.(SANDBOX, '')).toEqual({ ok: true, guests: [] })
  })
})
