import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { consoleGuestCalls, consoleRooms, passOf, type ConsoleRoomsDeps } from '../src/renderer/src/console/console-rooms'
import { ROOMS_COPY } from '../src/renderer/src/room/rooms-transport'
import { guestProofMessage, GUEST_PROOF_HEADER } from '../src/shared/room'
import type { RegistryCall } from '../src/renderer/src/console/console-session'

/**
 * THE CONSOLE'S ROOMS (console/console-rooms.ts): the four registry routes
 * with this page's session, PUT where the contract says PUT, each refusal its
 * sentence; a room of this account through its machine call, another
 * account's as a guest with a pass and a proof of this browser's key.
 */

const SANDBOX = '11111111-2222-4333-8444-555555555555'
const ROOM = { id: 'room_1', deviceId: SANDBOX, account: 'drej', workspace: 'main', owner: 'drej', members: [{ username: 'drej', role: 'owner' }], state: 'open', createdAt: 1, endsAt: 2, lastMessageAt: 0 }

function world(answers: readonly { status: number; body?: unknown }[], token: string | null = 'session') {
  const asked: { method: string; path: string; body: unknown; headers?: Record<string, string> }[] = []
  let index = 0
  const registry: RegistryCall = async (method, path, body, headers) => {
    asked.push({ method, path, body, headers })
    const answer = answers[Math.min(index, answers.length - 1)]
    index += 1
    return { status: answer.status, body: answer.body ?? null }
  }
  const refused = vi.fn()
  const machineCall = vi.fn(async () => ({ status: 200, body: { name: 'main', owner: 'drej', agent: {}, members: [] } }))
  const deps: ConsoleRoomsDeps = { registry, session: { fresh: async () => token, refused }, machineCall }
  return { rooms: consoleRooms(deps), asked, refused, machineCall }
}

describe('the console’s rooms at the registry', () => {
  it('lists with the session, and shares and hands over with PUT', async () => {
    const { rooms, asked } = world([{ status: 200, body: { rooms: [ROOM] } }, { status: 200, body: ROOM }, { status: 200, body: { ...ROOM, owner: 'mira' } }, { status: 204 }])
    expect(await rooms.list()).toEqual({ ok: true, value: [ROOM] })
    expect(await rooms.share('room_1', ['@Mira', 'bob'])).toEqual({ ok: true, value: ROOM })
    expect((await rooms.transfer('room_1', '@mira')).ok).toBe(true)
    expect(await rooms.leave('room_1')).toEqual({ ok: true, value: true })
    expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual(['GET /v2/me/rooms', 'PUT /v2/rooms/room_1/members', 'PUT /v2/rooms/room_1/owner', 'DELETE /v2/rooms/room_1/members/me'])
    expect(asked[1].body).toEqual({ usernames: ['mira', 'bob'] })
    expect(asked[2].body).toEqual({ username: 'mira' })
    expect(asked.every((one) => one.headers?.authorization === 'Bearer session')).toBe(true)
  })

  it('asks nothing for an id that is no id, or names that are no usernames', async () => {
    const { rooms, asked } = world([{ status: 200, body: ROOM }])
    expect(await rooms.share('../x', ['mira'])).toEqual({ ok: false, why: ROOMS_COPY.not_found })
    expect(await rooms.share('room_1', ['bad name!'])).toEqual({ ok: false, why: ROOMS_COPY.bad_members })
    expect(await rooms.transfer('a/b', 'mira')).toEqual({ ok: false, why: ROOMS_COPY.not_found })
    expect(await rooms.transfer('room_1', 'Not A Name')).toEqual({ ok: false, why: ROOMS_COPY.not_member })
    expect(await rooms.leave('')).toEqual({ ok: false, why: ROOMS_COPY.not_found })
    expect(asked).toEqual([])
  })

  it.each([
    [{ status: 403, body: { error: 'not_owner' } }, ROOMS_COPY.not_owner],
    [{ status: 409, body: { error: 'room_ended' } }, ROOMS_COPY.room_ended],
    [{ status: 400, body: { error: 'guest_full' } }, ROOMS_COPY.guest_full],
    [{ status: 400, body: { error: 'unknown_user', usernames: ['zed'] } }, 'Nobody on cookrew.dev is called @zed.'],
    [{ status: 429, body: {} }, ROOMS_COPY.rate_limited],
    [{ status: 0 }, ROOMS_COPY.offline],
    [{ status: 403, body: { error: 'forbidden' } }, ROOMS_COPY.failed]
  ])('says a refusal as its sentence: %o', async (answer, sentence) => {
    const { rooms } = world([answer])
    expect(await rooms.share('room_1', ['mira'])).toEqual({ ok: false, why: sentence })
  })

  it('an owner leaving is told to hand the room over', async () => {
    const { rooms } = world([{ status: 409, body: { error: 'owner_must_transfer' } }])
    expect(await rooms.leave('room_1')).toEqual({ ok: false, why: ROOMS_COPY.owner_must_transfer })
  })

  it('a 401 tells the session; no session asks nothing', async () => {
    const expired = world([{ status: 401, body: { error: 'unauthenticated' } }])
    expect(await expired.rooms.list()).toEqual({ ok: false, why: ROOMS_COPY.signedOut })
    expect(expired.refused).toHaveBeenCalledTimes(1)
    const out = world([{ status: 200, body: { rooms: [] } }], null)
    expect(await out.rooms.list()).toEqual({ ok: false, why: ROOMS_COPY.signedOut })
    expect(out.asked).toEqual([])
  })

  it('goes into its own account’s room by its machine call, and into another’s as a guest', async () => {
    const { rooms, machineCall } = world([])
    const own = rooms.inside({ ...ROOM, parseable: true } as never, 'drej')
    expect(own.key).toBe(`owner/${SANDBOX}`)
    expect((await own.info()).ok).toBe(true)
    expect(machineCall).toHaveBeenCalledWith(SANDBOX, 'GET', 'api/room', undefined)
    const theirs = rooms.inside({ ...ROOM, account: 'carol' } as never, 'drej')
    expect(theirs.key).toBe(`guest/carol/${SANDBOX}`)
    // No guest way on this page: the room is said to be unreachable, never asked as an owner.
    expect(await theirs.info()).toMatchObject({ ok: false, gone: false })
    expect(machineCall).toHaveBeenCalledTimes(1)
  })
})

describe('a guest from this browser', () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = key.publicKey.export({ format: 'jwk' }) as Record<string, string>
  const device = { jwk, sign: async (bytes: Uint8Array) => {
    const { sign } = await import('node:crypto')
    const sig = sign('sha256', bytes, { key: key.privateKey, dsaEncoding: 'ieee-p1363' })
    return sig.buffer.slice(sig.byteOffset, sig.byteOffset + sig.byteLength) as ArrayBuffer
  } }

  it('sends the pass and a proof the sandbox’s gate verifies, through the relay with the session header', async () => {
    const sent: { url: string; init: RequestInit }[] = []
    const mint = vi.fn(async () => ({ pass: 'pass-1', exp: 2e12 }))
    const call = consoleGuestCalls({
      mint,
      device: async () => device,
      base: (id) => `https://relay.test/api/m/${id}`,
      headers: () => ({ 'x-relay-session': 'session' }),
      fetch: async (url, init) => {
        sent.push({ url, init })
        return new Response(JSON.stringify({ messages: [] }), { status: 200 })
      },
      now: () => 1_780_000_000_000
    })('carol', SANDBOX)
    expect(await call('GET', 'api/room/messages?after=0')).toEqual({ status: 200, body: { messages: [] } })
    expect(mint).toHaveBeenCalledWith('carol', SANDBOX)
    const headers = sent[0].init.headers as Record<string, string>
    expect(sent[0].url).toBe(`https://relay.test/api/m/${SANDBOX}/api/room/messages?after=0`)
    expect(headers.authorization).toBe('Bearer pass-1')
    expect(headers['x-relay-session']).toBe('session')
    const [at, key64, sig64] = headers[GUEST_PROOF_HEADER].split('.')
    const shown = JSON.parse(Buffer.from(key64, 'base64url').toString('utf8'))
    expect(Object.keys(shown).sort()).toEqual(['crv', 'kty', 'x', 'y'])
    const message = guestProofMessage('GET', '/api/room/messages?after=0', Number(at))
    expect(verify('sha256', Buffer.from(message), { key: createPublicKey({ key: shown, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig64, 'base64url'))).toBe(true)
  })

  it('a 401 gets one new pass and one more try; a route that is no room’s is never sent', async () => {
    let answers = [401, 200]
    const mint = vi.fn(async () => ({ pass: `pass-${mint.mock.calls.length}`, exp: 2e12 }))
    const fetch = vi.fn(async () => new Response('{}', { status: answers.shift() ?? 200 }))
    const call = consoleGuestCalls({ mint, device: async () => device, base: (id) => `https://relay.test/api/m/${id}`, headers: () => ({}), fetch })('carol', SANDBOX)
    expect((await call('GET', 'api/room'))?.status).toBe(200)
    expect(mint).toHaveBeenCalledTimes(2)
    expect(await call('GET', 'api/fleet')).toBeNull()
    expect(await call('GET', 'api/room/../fleet')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    answers = []
  })

  it('without a pass or a key nothing is sent', async () => {
    const fetch = vi.fn(async () => new Response('{}'))
    const noPass = consoleGuestCalls({ mint: async () => null, device: async () => device, base: () => 'https://relay.test/x', headers: () => ({}), fetch })('carol', SANDBOX)
    expect(await noPass('GET', 'api/room')).toBeNull()
    const noKey = consoleGuestCalls({ mint: async () => ({ pass: 'p', exp: 2e12 }), device: async () => null, base: () => 'https://relay.test/x', headers: () => ({}), fetch })('carol', SANDBOX)
    expect(await noKey('GET', 'api/room')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads the registry’s pass, and nothing else as one', () => {
    expect(passOf({ status: 200, body: { pass: 'p', exp: 5 } })).toEqual({ pass: 'p', exp: 5 })
    expect(passOf({ status: 403, body: { pass: 'p', exp: 5 } })).toBeNull()
    expect(passOf({ status: 200, body: { pass: '' } })).toBeNull()
  })
})
