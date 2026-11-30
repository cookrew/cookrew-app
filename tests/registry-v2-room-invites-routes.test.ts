import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { consoleMayAsk } from '../registry/src/console-scope'
import { ROOMS_FILE, RoomStore } from '../registry/src/v2-rooms'
import { ROOM_INVITES_LIVE_MAX, ROOM_INVITE_KEEP_MS, hashInvite } from '../registry/src/v2-room-invites-held'
import { parseRoomView, parseRoomViews, type RoomView } from '../src/shared/rooms'
import {
  ROOM_INVITE_PAGE,
  ROOM_INVITE_TOKEN,
  parseRoomInvite,
  parseRoomInvitePreview,
  roomInviteTokenOf,
  type RoomInvite,
  type RoomInvitePreview
} from '../src/shared/room-invites'
import { bearer, bodyOf, cloudWorld, errorOf, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * ROOM INVITE LINKS — THE FOUR ROUTES (src/shared/room-invites.ts): every
 * refusal, the token in the fragment and hashed at rest, the bounds, the two
 * limiters, and the console's allow-list. What a member who joined by a link
 * can then do, and what deletes and ends do to links, is
 * registry-v2-room-invites-lifecycle.test.ts.
 */

let world: CloudWorld
beforeAll(async () => {
  world = await cloudWorld()
})
afterAll(async () => {
  await world.close()
})

const HOUR = 60 * 60 * 1000
const tick = (ms = 1000): void => {
  world.clock.now += ms
}

async function listOf(who: Signed): Promise<RoomView[]> {
  const res = await world.call('GET', '/v2/me/rooms', undefined, bearer(who.token))
  expect(res.status).toBe(200)
  return parseRoomViews(await res.json()) ?? []
}

async function roomOf(prefix = 'iv'): Promise<{ owner: Signed; vm: Signed; room: RoomView }> {
  const owner = await world.host(prefix)
  const vm = await world.sandboxOf(owner)
  const room = (await listOf(owner)).find((r) => r.deviceId === vm.deviceId)
  expect(room).toBeDefined()
  return { owner, vm, room: room as RoomView }
}

const mintRes = (who: Signed, id: string, body?: unknown): Promise<Response> => world.call('POST', `/v2/rooms/${id}/invites`, body, bearer(who.token))
const revoke = (who: Signed, id: string, token: string): Promise<Response> =>
  world.call('DELETE', `/v2/rooms/${id}/invites/${token}`, undefined, bearer(who.token))
const peek = (who: Signed, token: string): Promise<Response> => world.call('GET', `/v2/room-invites/${token}`, undefined, bearer(who.token))
const accept = (who: Signed, token: string, body: unknown = { accept: true }): Promise<Response> =>
  world.call('POST', `/v2/room-invites/${token}`, body, bearer(who.token))
const putMembers = (who: Signed, id: string, usernames: unknown): Promise<Response> =>
  world.call('PUT', `/v2/rooms/${id}/members`, { usernames }, bearer(who.token))

async function mint(who: Signed, id: string, body?: unknown): Promise<RoomInvite> {
  const res = await mintRes(who, id, body)
  expect(res.status).toBe(201)
  expect(res.headers.get('cache-control')).toContain('no-store')
  const invite = parseRoomInvite(await res.json())
  expect(invite).not.toBeNull()
  return invite as RoomInvite
}

async function previewOf(res: Response): Promise<RoomInvitePreview> {
  expect(res.status).toBe(200)
  const raw = (await res.json()) as Record<string, unknown>
  // Never the members, by any name.
  expect(Object.keys(raw).sort()).toEqual(expect.arrayContaining(['expiresAt', 'room']))
  expect(raw).not.toHaveProperty('members')
  expect(raw.room).not.toHaveProperty('members')
  const preview = parseRoomInvitePreview(raw)
  expect(preview).not.toBeNull()
  return preview as RoomInvitePreview
}

async function viewOf(res: Response): Promise<RoomView> {
  expect(res.status).toBe(200)
  const view = parseRoomView(await res.json())
  expect(view).not.toBeNull()
  return view as RoomView
}

const names = (room: RoomView): string[] => room.members.map((m) => m.username)
const heldOf = (deviceId: string) => world.v2.rooms.store.forDevice(deviceId)?.invites ?? []

function consoleOf(username: string): Signed {
  const id = randomUUID()
  const page = { id, kind: 'browser', name: 'Console', jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') } }
  expect(world.v2.accounts.attachDevice(username, page).ok).toBe(true)
  const session = world.v2.accounts.startSession(username, id, { via: 'console' })
  if (session === null) throw new Error('no console session')
  return { username, deviceId: id, token: world.v2.tokens.mintSession(username, id, session.jti, undefined, 'console').token }
}

describe('POST /v2/rooms/:id/invites — the owner makes a link', () => {
  it('answers 201 with 32 random bytes as base64url, in the URL fragment only, for 24 hours by default', async () => {
    const { owner, room } = await roomOf()
    const invite = await mint(owner, room.id)
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(invite.token, 'base64url')).toHaveLength(32)
    expect(invite.token).toMatch(ROOM_INVITE_TOKEN)
    expect(invite.url).toBe(`https://console.cookrew.dev/invite#${invite.token}`)
    const url = new URL(invite.url)
    expect(`${url.origin}${url.pathname}`).toBe(ROOM_INVITE_PAGE)
    expect(url.search).toBe('')
    expect(url.hash).toBe(`#${invite.token}`)
    expect(roomInviteTokenOf(invite.url)).toBe(invite.token)
    expect(invite.expiresAt).toBe(world.clock.now + 24 * HOUR)
    // Two links are two tokens.
    expect((await mint(owner, room.id)).token).not.toBe(invite.token)
  })

  it('takes expiresInHours from 1 to 168, whole, and refuses anything else with bad_invite', async () => {
    const { owner, room } = await roomOf()
    expect((await mint(owner, room.id, { expiresInHours: 1 })).expiresAt).toBe(world.clock.now + HOUR)
    expect((await mint(owner, room.id, { expiresInHours: 168 })).expiresAt).toBe(world.clock.now + 168 * HOUR)
    expect((await mint(owner, room.id, {})).expiresAt).toBe(world.clock.now + 24 * HOUR)
    for (const bad of [0, 169, 1.5, -1, '24', null, Number.MAX_SAFE_INTEGER]) {
      const res = await mintRes(owner, room.id, { expiresInHours: bad })
      expect(res.status, JSON.stringify(bad)).toBe(400)
      expect(await errorOf(res)).toBe('bad_invite')
    }
    const torn = await fetch(`${world.origin}/v2/rooms/${room.id}/invites`, {
      method: 'POST',
      headers: { ...bearer(owner.token), 'content-type': 'application/json' },
      body: '{x'
    })
    expect(torn.status).toBe(400)
    expect(await errorOf(torn)).toBe('malformed')
  })

  it('is the owner’s alone: 403 not_owner for a member, 404 for a stranger and a bad id, 403 for the sandbox, 401 signed out', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const member = await mintRes(ana, room.id)
    expect(member.status).toBe(403)
    expect(await bodyOf(member)).toMatchObject({ error: 'not_owner', message: expect.stringContaining('room') })
    const stranger = await world.host('str')
    for (const id of [room.id, 'A'.repeat(22), 'short']) {
      const res = await mintRes(stranger, id)
      expect(res.status, id).toBe(404)
      expect(await errorOf(res)).toBe('not_found')
    }
    const boxed = await mintRes(vm, room.id)
    expect(boxed.status).toBe(403)
    expect(await errorOf(boxed)).toBe('sandbox_device')
    expect((await world.call('POST', `/v2/rooms/${room.id}/invites`)).status).toBe(401)
    expect(heldOf(vm.deviceId)).toEqual([])
  })

  it('answers 409 room_ended once the sandbox is gone', async () => {
    const { owner, vm, room } = await roomOf()
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    const res = await mintRes(owner, room.id)
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('room_ended')
  })

  it('counts thirty an hour per account, then 429 rate_limited; refusals before the room is known are not counted', async () => {
    const { owner, room } = await roomOf('lim')
    const stranger = await world.host('lim')
    expect((await mintRes(owner, 'B'.repeat(22))).status).toBe(404)
    for (let i = 0; i < 30; i++) expect((await mintRes(owner, room.id)).status, `mint ${i + 1}`).toBe(201)
    const res = await mintRes(owner, room.id)
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toBe('rate_limited')
    expect(res.headers.get('retry-after')).toBe('3600')
    expect((await mintRes(stranger, room.id)).status).toBe(404)
    // The room changes (PUT members) keep their own hour.
    expect((await putMembers(owner, room.id, [])).status).toBe(200)
    tick(HOUR + 1)
    expect((await mintRes(owner, room.id)).status).toBe(201)
  })
})

describe('the store holds invites hashed and bounded', () => {
  it('keeps sha256 of the token on the room’s record, never the token', async () => {
    const { owner, vm, room } = await roomOf('hash')
    const invite = await mint(owner, room.id)
    world.v2.rooms.store.flush()
    const file = readFileSync(path.join(world.dir, ROOMS_FILE), 'utf8')
    expect(file).not.toContain(invite.token)
    expect(file).toContain(hashInvite(invite.token))
    expect(heldOf(vm.deviceId)).toEqual([{ hash: hashInvite(invite.token), createdAt: world.clock.now, expiresAt: invite.expiresAt }])
    // A restart reads the same invites back, and the token still opens the room.
    const reloaded = world.reload()
    try {
      const out = reloaded.roomInvites.preview('somebody', invite.token)
      expect(out.ok && out.preview.room.id).toBe(room.id)
    } finally {
      reloaded.rooms.close()
    }
  })

  it(`holds at most ${ROOM_INVITES_LIVE_MAX} live invites per room, the oldest dropped`, async () => {
    const { owner, vm, room } = await roomOf('cap')
    const ana = await world.host('ana')
    const made: RoomInvite[] = []
    for (let i = 0; i <= ROOM_INVITES_LIVE_MAX; i++) {
      made.push(await mint(owner, room.id))
      tick()
    }
    expect(heldOf(vm.deviceId)).toHaveLength(ROOM_INVITES_LIVE_MAX)
    expect((await peek(ana, made[0].token)).status).toBe(404)
    for (const invite of made.slice(1)) expect((await peek(ana, invite.token)).status).toBe(200)
  })

  it('keeps a revoked invite a week (still not opening anything), then forgets it', async () => {
    const { owner, vm, room } = await roomOf('keep')
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id, { expiresInHours: 168 })
    expect((await revoke(owner, room.id, invite.token)).status).toBe(204)
    expect(heldOf(vm.deviceId)).toEqual([expect.objectContaining({ hash: hashInvite(invite.token), revokedAt: world.clock.now })])
    expect((await peek(ana, invite.token)).status).toBe(404)
    // A week on (the store read back at that time: the sessions here would not live so long).
    world.v2.rooms.store.flush()
    const revokedAt = world.clock.now
    const heldAt = (at: number) => new RoomStore(world.dir, () => at).forDevice(vm.deviceId)?.invites ?? []
    expect(heldAt(revokedAt + ROOM_INVITE_KEEP_MS - 1).map((i) => i.hash)).toEqual([hashInvite(invite.token)])
    expect(heldAt(revokedAt + ROOM_INVITE_KEEP_MS + 1)).toEqual([])
  })
})

describe('DELETE /v2/rooms/:id/invites/:token — the owner takes a link back', () => {
  it('revokes (204), and is 204 again for the same, an unknown, a malformed and an expired token', async () => {
    const { owner, room } = await roomOf('rv')
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    const brief = await mint(owner, room.id, { expiresInHours: 1 })
    expect((await revoke(owner, room.id, invite.token)).status).toBe(204)
    const gone = await peek(ana, invite.token)
    expect(gone.status).toBe(404)
    expect(await errorOf(gone)).toBe('not_found')
    const refused = await accept(ana, invite.token)
    expect(refused.status).toBe(404)
    tick(HOUR)
    for (const token of [invite.token, randomBytes(32).toString('base64url'), 'not-a-token', brief.token]) {
      expect((await revoke(owner, room.id, token)).status, token).toBe(204)
    }
  })

  it('is the owner’s alone, and a token of another room revokes nothing there', async () => {
    const { owner, vm, room } = await roomOf('rv')
    const other = await roomOf('rv')
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const invite = await mint(owner, room.id)
    const byMember = await revoke(ana, room.id, invite.token)
    expect(byMember.status).toBe(403)
    expect(await errorOf(byMember)).toBe('not_owner')
    expect((await revoke(vm, room.id, invite.token)).status).toBe(403)
    expect((await revoke(other.owner, room.id, invite.token)).status).toBe(404)
    // Named under the other owner's own room, it is no token of theirs: 204, and the link still opens.
    expect((await revoke(other.owner, other.room.id, invite.token)).status).toBe(204)
    expect((await peek(ana, invite.token)).status).toBe(200)
  })
})

describe('GET /v2/room-invites/:token — which room a link opens', () => {
  it('shows any signed-in account the room, its account, workspace and owner, and never its members', async () => {
    const { owner, room } = await roomOf('pv')
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const invite = await mint(owner, room.id)
    const seen = await previewOf(await peek(bo, invite.token))
    expect(seen).toEqual({ room: { id: room.id, account: owner.username, workspace: room.workspace, owner: owner.username }, expiresAt: invite.expiresAt })
    expect(JSON.stringify(seen)).not.toContain(ana.username)
    // A member, and the owner, are told they are in it already.
    expect((await previewOf(await peek(ana, invite.token))).alreadyMember).toBe(true)
    expect((await previewOf(await peek(owner, invite.token))).alreadyMember).toBe(true)
    expect((await world.call('GET', `/v2/room-invites/${invite.token}`)).status).toBe(401)
  })

  it('404 for a token never minted or not one; 410 once it expires; 409 once the room ends', async () => {
    const { owner, vm, room } = await roomOf('pv')
    const ana = await world.host('ana')
    for (const token of [randomBytes(32).toString('base64url'), 'x'.repeat(31), 'x'.repeat(65), 'a%2Fb'.repeat(8)]) {
      const res = await peek(ana, token)
      expect(res.status, token).toBe(404)
      expect(await bodyOf(res)).toMatchObject({ error: 'not_found', message: expect.stringContaining('invite link') })
    }
    const brief = await mint(owner, room.id, { expiresInHours: 1 })
    const long = await mint(owner, room.id, { expiresInHours: 168 })
    tick(HOUR - 1)
    expect((await peek(ana, brief.token)).status).toBe(200)
    tick(1)
    for (const res of [await peek(ana, brief.token), await accept(ana, brief.token)]) {
      expect(res.status).toBe(410)
      expect(await errorOf(res)).toBe('invite_expired')
    }
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    for (const res of [await peek(ana, long.token), await accept(ana, long.token)]) {
      expect(res.status).toBe(409)
      expect(await errorOf(res)).toBe('room_ended')
    }
  })
})

describe('POST /v2/room-invites/:token — join by a link', () => {
  it('joins the caller as a member, and is not spent: a second account joins by the same link', async () => {
    const { owner, vm, room } = await roomOf('ac')
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    const invite = await mint(owner, room.id)
    const joined = await viewOf(await accept(ana, invite.token))
    expect(joined.id).toBe(room.id)
    expect(names(joined)).toEqual([owner.username, ana.username])
    expect(joined.members.find((m) => m.username === ana.username)?.role).toBe('member')
    expect(names(await viewOf(await accept(bo, invite.token)))).toEqual([owner.username, ana.username, bo.username])
    // The one list the door reads: the sandbox's row.
    expect(world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests).toEqual([ana.username, bo.username])
    expect((await listOf(ana)).map((r) => r.id)).toContain(room.id)
  })

  it('is idempotent for a member, and for the owner', async () => {
    const { owner, room } = await roomOf('ac')
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    const first = await viewOf(await accept(ana, invite.token))
    const again = await viewOf(await accept(ana, invite.token))
    expect(again).toEqual(first)
    expect(names(await viewOf(await accept(owner, invite.token)))).toEqual([owner.username, ana.username])
  })

  it('refuses a sandbox device, a body that does not say yes, and a signed-out caller', async () => {
    const { owner, room } = await roomOf('ac')
    const invite = await mint(owner, room.id)
    const other = await world.host('box')
    const otherVm = await world.sandboxOf(other)
    const boxed = await accept(otherVm, invite.token)
    expect(boxed.status).toBe(403)
    expect(await errorOf(boxed)).toBe('sandbox_device')
    const ana = await world.host('ana')
    for (const body of [{}, { accept: 'true' }, { accept: false }, { accept: 1 }]) {
      const res = await accept(ana, invite.token, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await errorOf(res)).toBe('malformed')
    }
    expect((await world.call('POST', `/v2/room-invites/${invite.token}`, { accept: true })).status).toBe(401)
    expect((await listOf(ana)).some((r) => r.id === room.id)).toBe(false)
  })

  it('keeps the members’ rules: twenty at most, and a person in as many rooms as one may be (guest_full)', async () => {
    const { owner, room } = await roomOf('full')
    const invite = await mint(owner, room.id)
    for (let i = 0; i < 20; i++) expect((await accept(await world.host('m'), invite.token)).status, `member ${i + 1}`).toBe(200)
    const late = await accept(await world.host('late'), invite.token)
    expect(late.status).toBe(400)
    expect(await errorOf(late)).toBe('guest_full')

    const busy = await world.host('busy')
    for (let i = 0; i < 8; i++) {
      const elsewhere = await roomOf('bz')
      expect((await accept(busy, (await mint(elsewhere.owner, elsewhere.room.id)).token)).status).toBe(200)
    }
    const ninth = await roomOf('bz')
    const res = await accept(busy, (await mint(ninth.owner, ninth.room.id)).token)
    expect(res.status).toBe(400)
    expect(await bodyOf(res)).toMatchObject({ error: 'guest_full', usernames: [busy.username] })
  }, 60_000)

  it('counts sixty tries an hour per account, then 429 rate_limited', async () => {
    const { owner, room } = await roomOf('alim')
    const invite = await mint(owner, room.id)
    const ana = await world.host('alim')
    for (let i = 0; i < 60; i++) expect((await accept(ana, invite.token)).status, `try ${i + 1}`).toBe(200)
    const res = await accept(ana, invite.token)
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toBe('rate_limited')
    // Guessing is a try too.
    const bo = await world.host('alim')
    for (let i = 0; i < 60; i++) expect((await accept(bo, randomBytes(32).toString('base64url'))).status).toBe(404)
    expect((await accept(bo, invite.token)).status).toBe(429)
    tick(HOUR + 1)
    expect((await accept(bo, invite.token)).status).toBe(200)
  })
})

describe('a change of owner revokes the live links', () => {
  it('the next owner never held those tokens, so they stop opening; members stay', async () => {
    const { owner, room } = await roomOf('hand')
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    const invite = await mint(owner, room.id)
    expect((await accept(ana, invite.token)).status).toBe(200)
    expect((await world.call('PUT', `/v2/rooms/${room.id}/owner`, { username: ana.username }, bearer(owner.token))).status).toBe(200)
    expect((await peek(bo, invite.token)).status).toBe(404)
    // The new owner makes their own.
    const theirs = await mint(ana, room.id)
    expect(names(await viewOf(await accept(bo, theirs.token)))).toEqual([owner.username, ana.username, bo.username])
  })
})

describe('the console asks exactly these four', () => {
  const id = 'AbCdEfGhIjKlMnOpQrStUv'
  const token = 'T'.repeat(43)

  it('allows the four with a 22-character id and a 32–64 character token, and none of their neighbours', () => {
    expect(consoleMayAsk('POST', `/v2/rooms/${id}/invites`)).toBe(true)
    expect(consoleMayAsk('DELETE', `/v2/rooms/${id}/invites/${token}`)).toBe(true)
    expect(consoleMayAsk('GET', `/v2/room-invites/${token}`)).toBe(true)
    expect(consoleMayAsk('POST', `/v2/room-invites/${token}`)).toBe(true)
    expect(consoleMayAsk('GET', `/v2/room-invites/${'a'.repeat(32)}`)).toBe(true)
    expect(consoleMayAsk('GET', `/v2/room-invites/${'a'.repeat(64)}`)).toBe(true)
    for (const [method, p] of [
      ['GET', `/v2/rooms/${id}/invites`],
      ['DELETE', `/v2/rooms/${id}/invites`],
      ['PUT', `/v2/rooms/${id}/invites`],
      ['POST', `/v2/rooms/${id}/invites/${token}`],
      ['GET', `/v2/rooms/${id}/invites/${token}`],
      ['POST', `/v2/rooms/${id.slice(1)}/invites`],
      ['GET', `/v2/room-invites/${'a'.repeat(31)}`],
      ['GET', `/v2/room-invites/${'a'.repeat(65)}`],
      ['GET', `/v2/room-invites/${'a'.repeat(42)}.`],
      ['DELETE', `/v2/room-invites/${token}`],
      ['PUT', `/v2/room-invites/${token}`],
      ['GET', '/v2/room-invites'],
      ['GET', `/v2/room-invites/${token}/x`]
    ] as const) {
      expect(consoleMayAsk(method, p), `${method} ${p}`).toBe(false)
    }
  })

  it('a console session mints, previews, accepts and revokes', async () => {
    const { owner, room } = await roomOf('con')
    const page = consoleOf(owner.username)
    const invite = await mint(page, room.id)
    const ana = await world.host('ana')
    const anaPage = consoleOf(ana.username)
    expect((await previewOf(await peek(anaPage, invite.token))).room.id).toBe(room.id)
    expect(names(await viewOf(await accept(anaPage, invite.token)))).toContain(ana.username)
    expect((await revoke(page, room.id, invite.token)).status).toBe(204)
    const neighbour = await world.call('GET', `/v2/rooms/${room.id}/invites`, undefined, bearer(page.token))
    expect(neighbour.status).toBe(403)
    expect(await errorOf(neighbour)).toBe('console_scope')
  })
})
