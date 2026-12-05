import { describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { createGuestClient } from '../src/shared/room-guest-client'
import { createGuestGate } from '../src/main/room/guest-gate'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { createConsoleRoomApi, type ConsoleRoomDeps } from '../src/renderer/src/console/console-room-api'
import { GUEST_PROOF_HEADER } from '../src/shared/room'
import { RELAY_MACHINE_HEADER, RELAY_ROUTE_HEADER, RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { jwkThumbprint } from '../src/shared/jwk-thumbprint'
import { GUEST, NOW, OWNER, registry, SANDBOX, type DeviceKey } from './support/room-fixtures'

/**
 * A ROOM'S MEMBER ON THE CONSOLE (owner 2026-12-05: the console's member has the desktop's Room).
 * The console has no main process, so the guest client runs in the page: the pass minted with the
 * console's session, each request's proof signed by the console's own non-extractable P-256 key
 * (WebCrypto, r‖s), sent down the relay at its one address. The sandbox's door (main/room/guest-gate.ts)
 * is the judge of that proof, so it is asked here, unchanged.
 */

const API = 'https://api.cookrew.test'

/** The console's key, as device-key.ts mints it: P-256, the private half non-extractable. */
async function consoleKey(): Promise<{ jwk: Record<string, string>; jkt: string; sign: (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer> }> {
  const made = (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair
  const open = await webcrypto.subtle.exportKey('jwk', made.publicKey)
  const jwk = { kty: String(open.kty), crv: String(open.crv), x: String(open.x), y: String(open.y) }
  return { jwk, jkt: jwkThumbprint(jwk) as string, sign: (bytes) => webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, made.privateKey, bytes) as Promise<ArrayBuffer> }
}

const asDeviceKey = (key: { jwk: Record<string, string>; jkt: string }): DeviceKey => ({ jwk: key.jwk, jkt: key.jkt, sign: () => '' })

interface Sent {
  readonly url: string
  readonly method: string
  readonly headers: Record<string, string>
  readonly body: string | undefined
}

const ROOM_VIEW = {
  id: 'r'.repeat(22),
  account: OWNER,
  owner: OWNER,
  deviceId: SANDBOX,
  workspace: 'main',
  state: 'open',
  members: [
    { username: OWNER, role: 'owner' },
    { username: GUEST, role: 'member' }
  ],
  createdAt: NOW,
  endsAt: NOW + 3_600_000,
  lastMessageAt: NOW
}

async function world(over: Partial<ConsoleRoomDeps> = {}) {
  const reg = registry()
  const key = await consoleKey()
  const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, NOW), self: () => ({ username: OWNER, deviceId: SANDBOX }), now: () => NOW })
  const sent: Sent[] = []
  const admitted: string[] = []
  const registryCalls: { method: string; path: string; body: unknown; headers: Record<string, string> }[] = []
  const answers = new Map<string, () => Response>([
    ['GET api/room', () => Response.json({ name: 'main', owner: OWNER, agent: { name: 'claude', status: 'idle' }, members: [{ username: OWNER, role: 'owner' }, { username: GUEST, role: 'guest' }], workspace: 'main', state: 'open', present: [], workingFor: null, last: null, cardId: 'c-1', collab: { on: true, hosted: 'yes' } })],
    ['GET api/room/messages?after=0', () => Response.json({ messages: [{ id: 1, author: { username: OWNER, role: 'owner' }, text: 'hello room', at: NOW }] })],
    ['POST api/room/messages', () => Response.json({ message: { id: 2, author: { username: GUEST, role: 'guest' }, text: 'hi', at: NOW } }, { status: 201 })]
  ])
  const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = init.headers as Record<string, string>
    const entry: Sent = { url, method: init.method ?? 'GET', headers, body: typeof init.body === 'string' ? init.body : undefined }
    sent.push(entry)
    const route = headers[RELAY_ROUTE_HEADER]
    // The sandbox's own door: the pass and the proof, as it reads them off the relayed request.
    const auth = headers.authorization ?? ''
    const identity = await gate.admit({ method: entry.method, path: `/${route}`, pass: auth.startsWith('Bearer ') ? auth.slice(7) : null, proof: headers[GUEST_PROOF_HEADER] ?? null, bridgedDeviceId: null, hint: GUEST })
    if (identity === null || identity === 'unchecked') return new Response(JSON.stringify({ error: 'Not let in.' }), { status: 401 })
    admitted.push(`${entry.method} ${route}`)
    return answers.get(`${entry.method} ${route}`)?.() ?? new Response('{}', { status: 404 })
  })
  const deps: ConsoleRoomDeps = {
    apiOrigin: API,
    registry: async (method, path, body, headers = {}) => {
      registryCalls.push({ method, path, body, headers })
      if (method === 'GET' && path === '/v2/me/rooms') return { status: 200, body: { rooms: [ROOM_VIEW] } }
      if (method === 'POST' && path === '/v2/guest-pass') return { status: 201, body: { pass: reg.pass(asDeviceKey(key), { gdev: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }), exp: NOW + 600_000 } }
      if (method === 'DELETE' && path === `/v2/rooms/${ROOM_VIEW.id}/members/me`) return { status: 204, body: null }
      return { status: 404, body: null }
    },
    session: { fresh: async () => 'console-session', refused: vi.fn(), username: () => GUEST },
    device: async () => ({ jwk: key.jwk, sign: key.sign }),
    fetch: fetcher as unknown as typeof fetch,
    now: () => NOW,
    ...over
  }
  return { api: createConsoleRoomApi(deps), sent, admitted, registryCalls, fetcher, key }
}

describe('the guest client, in a page', () => {
  it('signs each proof with a WebCrypto P-256 key (r‖s), and the room’s own gate admits it once', async () => {
    const reg = registry()
    const key = await consoleKey()
    const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, NOW), self: () => ({ username: OWNER, deviceId: SANDBOX }), now: () => NOW })
    const seen: RequestInit[] = []
    const client = createGuestClient({
      publicJwk: async () => key.jwk,
      sign: async (message) => {
        const sig = new Uint8Array(await key.sign(new TextEncoder().encode(message)))
        return Buffer.from(sig).toString('base64url')
      },
      mintPass: async () => ({ ok: true, value: { pass: reg.pass(asDeviceKey(key)), exp: NOW + 600_000 } }),
      relayed: async (_device, _route, init) => {
        seen.push(init)
        return { ok: true, response: Response.json({ messages: [] }) }
      },
      now: () => NOW
    })
    expect((await client.call({ owner: OWNER, deviceId: SANDBOX }, 'GET', 'api/room/messages?after=0')).status).toBe(200)
    const headers = seen[0].headers as Record<string, string>
    const ask = { method: 'GET', path: '/api/room/messages?after=0', pass: headers.authorization.slice(7), proof: headers[GUEST_PROOF_HEADER], bridgedDeviceId: null, hint: GUEST }
    expect(await gate.admit(ask)).toMatchObject({ username: GUEST })
    expect(await gate.admit(ask)).toBeNull()
  })
})

describe('the console’s Room api', () => {
  it('reads the room through the relay’s one address with the session, a pass and a fresh proof on each call', async () => {
    const { api, sent, admitted, registryCalls } = await world()
    const read = await api.chatRoom?.(SANDBOX, 0)
    expect(read?.ok).toBe(true)
    if (!read?.ok) return
    expect(read.value.room).toMatchObject({ owner: OWNER, role: 'member', collab: true })
    expect(read.value.messages.map((one) => one.text)).toEqual(['hello room'])
    expect(admitted).toEqual(['GET api/room', 'GET api/room/messages?after=0'])
    for (const one of sent) {
      expect(one.url).toBe(`${API}/api/m`)
      expect(one.headers[RELAY_MACHINE_HEADER]).toBe(SANDBOX)
      expect(one.headers[RELAY_SESSION_HEADER]).toBe('console-session')
      expect(one.headers.authorization).toMatch(/^Bearer /)
    }
    // One pass for the visit, minted with the console's session, for this owner's this sandbox.
    const minted = registryCalls.filter((one) => one.path === '/v2/guest-pass')
    expect(minted).toHaveLength(1)
    expect(minted[0]).toMatchObject({ method: 'POST', body: { owner: OWNER, deviceId: SANDBOX }, headers: { authorization: 'Bearer console-session' } })
  })

  it('lists this account’s rooms as rows, and says a line in a room it is a member of', async () => {
    const { api, admitted } = await world()
    const rows = await api.chatRooms?.()
    expect(rows).toEqual({ ok: true, value: [expect.objectContaining({ deviceId: SANDBOX, role: 'member', owner: OWNER, workspace: 'main' })] })
    const said = await api.chatPost?.(SANDBOX, 'hi')
    expect(said).toMatchObject({ ok: true, value: { text: 'hi' } })
    expect(admitted).toContain('POST api/room/messages')
  })

  it('never sends a route off the member’s table, and never a pass without the session', async () => {
    const { api, sent } = await world()
    // A card id that is not one: refused before anything leaves the page.
    expect(await api.chatCardNote?.(SANDBOX, '../terminal')).toEqual({ ok: false, error: 'no_room' })
    expect(sent).toHaveLength(0)
    const signedOut = await world({ session: { fresh: async () => null, refused: vi.fn(), username: () => null } })
    expect((await signedOut.api.chatRoom?.(SANDBOX, 0))?.ok).toBe(false)
    expect(signedOut.sent).toHaveLength(0)
  })

  it('another account signing in on this page spends nothing of the last one’s: a new pass, the rooms read again', async () => {
    let who: string | null = GUEST
    // A real clock moves: the next account's first proof is never the same moment as the last one's.
    let clock = NOW
    const { api, registryCalls } = await world({ session: { fresh: async () => 'console-session', refused: vi.fn(), username: () => who }, now: () => (clock += 1) })
    expect((await api.chatRoom?.(SANDBOX, 0))?.ok).toBe(true)
    const passes = (): number => registryCalls.filter((one) => one.path === '/v2/guest-pass').length
    const reads = (): number => registryCalls.filter((one) => one.path === '/v2/me/rooms').length
    expect(passes()).toBe(1)
    const readBefore = reads()
    who = 'someone-else'
    // Not a member of that room: nothing is sent into it, and the rooms are read for this account.
    expect(await api.chatRoom?.(SANDBOX, 0)).toEqual({ ok: false, error: 'no_room' })
    expect(reads()).toBeGreaterThan(readBefore)
    who = GUEST
    expect((await api.chatRoom?.(SANDBOX, 0))?.ok).toBe(true)
    expect(passes()).toBe(2)
  })

  it('leaves through the registry, as the desktop does', async () => {
    const { api, registryCalls } = await world()
    expect(await api.chatLeave?.(SANDBOX)).toEqual({ ok: true, value: true })
    expect(registryCalls.some((one) => one.method === 'DELETE' && one.path === `/v2/rooms/${ROOM_VIEW.id}/members/me`)).toBe(true)
  })
})
