import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { request as httpRequest } from 'node:http'
import { GUEST_HEADER } from '../registry/src/v2-canvas-relay'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { decodeFrame, encodeFrame } from '../src/shared/relay-frame'
import { parseRoomInvite, type RoomInvite } from '../src/shared/room-invites'
import { parseRoomViews, type RoomView } from '../src/shared/rooms'
import { PASSWORD, bearer, bodyOf, cloudWorld, errorOf, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * ROOM INVITE LINKS — WHAT A LINK MAKES, AND WHAT ENDS ONE.
 *
 * Joining by a link writes the same member list the owner writes, so nothing
 * at the door is new: the member gets a guest pass and reaches the room's API
 * through the relay like anyone the owner named. Revoking a link takes nobody
 * out. A deleted owner's links are revoked; a deleted sandbox account's room
 * and links are forgotten; an ended room's links answer room_ended; an owner
 * under "Not me" lets nobody in by a link.
 */

let world: CloudWorld
const links: (() => void)[] = []
beforeAll(async () => {
  world = await cloudWorld()
})
afterAll(async () => {
  for (const close of links.splice(0)) close()
  await world.close()
})

async function listOf(who: Signed): Promise<RoomView[]> {
  const res = await world.call('GET', '/v2/me/rooms', undefined, bearer(who.token))
  expect(res.status).toBe(200)
  return parseRoomViews(await res.json()) ?? []
}

async function roomOf(prefix = 'il'): Promise<{ owner: Signed; vm: Signed; room: RoomView }> {
  const owner = await world.host(prefix)
  const vm = await world.sandboxOf(owner)
  const room = (await listOf(owner)).find((r) => r.deviceId === vm.deviceId)
  expect(room).toBeDefined()
  return { owner, vm, room: room as RoomView }
}

async function mint(who: Signed, id: string): Promise<RoomInvite> {
  const res = await world.call('POST', `/v2/rooms/${id}/invites`, undefined, bearer(who.token))
  expect(res.status).toBe(201)
  return parseRoomInvite(await res.json()) as RoomInvite
}
const peek = (who: Signed, token: string): Promise<Response> => world.call('GET', `/v2/room-invites/${token}`, undefined, bearer(who.token))
const accept = (who: Signed, token: string): Promise<Response> => world.call('POST', `/v2/room-invites/${token}`, { accept: true }, bearer(who.token))
const revoke = (who: Signed, id: string, token: string): Promise<Response> =>
  world.call('DELETE', `/v2/rooms/${id}/invites/${token}`, undefined, bearer(who.token))
const askPass = (who: Signed, owner: string, deviceId: string): Promise<Response> =>
  world.call('POST', '/v2/guest-pass', { owner, deviceId }, bearer(who.token))
const deleteAccount = (who: Signed): Promise<Response> => world.call('DELETE', '/v2/me', { current: PASSWORD, confirm: who.username }, bearer(who.token))

/** THE SANDBOX'S LINE, as small as it can be: every request it is sent is answered with the headers it arrived with. */
async function link(vm: Signed): Promise<void> {
  const address = `${world.origin}/v2/canvas/link/${vm.deviceId}`
  const headers = { authorization: `Bearer ${vm.token}` }
  const up = httpRequest(address, { method: 'POST', headers }, () => undefined)
  const send = (line: string): void => {
    if (!up.writableEnded) up.write(`${line}\n`)
  }
  const opens = new Map<string, { path: string; headers: Record<string, string> }>()
  let ready: () => void = () => undefined
  const isReady = new Promise<void>((resolve) => {
    ready = resolve
  })
  const down = httpRequest(address, { method: 'GET', headers }, (res) => {
    let buffer = ''
    res.setEncoding('utf8')
    res.on('data', (text: string) => {
      buffer += text
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        const frame = line === '' ? null : decodeFrame(line)
        if (!frame) continue
        if (frame.t === 'ready') ready()
        else if (frame.t === 'ping') send(encodeFrame({ t: 'pong', at: frame.at }))
        else if (frame.t === 'open') opens.set(frame.id, { path: frame.path, headers: frame.headers })
        else if (frame.t === 'body' && frame.done === true) {
          const opened = opens.get(frame.id)
          opens.delete(frame.id)
          if (!opened) continue
          send(encodeFrame({ t: 'head', id: frame.id, status: 200, headers: { 'content-type': 'application/json' } }))
          send(encodeFrame({ t: 'chunk', id: frame.id, data: Buffer.from(JSON.stringify(opened)).toString('base64') }))
          send(encodeFrame({ t: 'end', id: frame.id }))
        }
      }
    })
  })
  down.on('error', () => undefined)
  up.on('error', () => undefined)
  down.end()
  links.push(() => {
    up.destroy()
    down.destroy()
  })
  await isReady
}

const readRoom = (who: Signed, deviceId: string): Promise<Response> =>
  fetch(`${world.origin}/api/m/${deviceId}/api/room`, { headers: { [RELAY_SESSION_HEADER]: who.token } })

describe('a member who joined by a link is a member like any other', () => {
  it('mints a guest pass and reads the room’s API through the relay, as the guest they are', async () => {
    const { owner, vm, room } = await roomOf()
    await link(vm)
    const ana = await world.host('ana')
    expect((await askPass(ana, owner.username, vm.deviceId)).status).toBe(403)
    expect((await readRoom(ana, vm.deviceId)).status).toBe(404)
    const invite = await mint(owner, room.id)
    expect((await accept(ana, invite.token)).status).toBe(200)
    const pass = await askPass(ana, owner.username, vm.deviceId)
    expect(pass.status).toBe(201)
    expect(await bodyOf(pass)).toMatchObject({ pass: expect.any(String), exp: expect.any(Number) })
    const read = await readRoom(ana, vm.deviceId)
    expect(read.status).toBe(200)
    const seen = await bodyOf<{ path: string; headers: Record<string, string> }>(read)
    expect(seen.path).toBe('/api/room')
    expect(seen.headers[GUEST_HEADER]).toBe(ana.username)
  })

  it('stays a member after the link is revoked: revoking a link is not removing anyone', async () => {
    const { owner, vm, room } = await roomOf()
    await link(vm)
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    const invite = await mint(owner, room.id)
    expect((await accept(ana, invite.token)).status).toBe(200)
    expect((await revoke(owner, room.id, invite.token)).status).toBe(204)
    expect((await listOf(ana)).find((r) => r.id === room.id)?.members.map((m) => m.username)).toContain(ana.username)
    expect((await askPass(ana, owner.username, vm.deviceId)).status).toBe(201)
    expect((await readRoom(ana, vm.deviceId)).status).toBe(200)
    // Only new joins stop.
    expect((await accept(bo, invite.token)).status).toBe(404)
    expect((await askPass(bo, owner.username, vm.deviceId)).status).toBe(403)
    // And the owner taking the member out is what removes them.
    expect((await world.call('PUT', `/v2/rooms/${room.id}/members`, { usernames: [] }, bearer(owner.token))).status).toBe(200)
    expect((await askPass(ana, owner.username, vm.deviceId)).status).toBe(403)
  })
})

describe('what ends a link', () => {
  it('a room that ends: its links answer room_ended, and nobody joins', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    for (const res of [await peek(ana, invite.token), await accept(ana, invite.token)]) {
      expect(res.status).toBe(409)
      expect(await errorOf(res)).toBe('room_ended')
    }
    expect((await listOf(ana)).some((r) => r.id === room.id)).toBe(false)
  })

  it('the owner it was handed to, deleted: their links are revoked, the room goes back to its account', async () => {
    const { owner, room } = await roomOf()
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    expect((await accept(ana, (await mint(owner, room.id)).token)).status).toBe(200)
    expect((await world.call('PUT', `/v2/rooms/${room.id}/owner`, { username: ana.username }, bearer(owner.token))).status).toBe(200)
    const theirs = await mint(ana, room.id)
    expect((await peek(bo, theirs.token)).status).toBe(200)
    expect((await deleteAccount(ana)).status).toBe(204)
    const gone = await peek(bo, theirs.token)
    expect(gone.status).toBe(404)
    expect((await accept(bo, theirs.token)).status).toBe(404)
    expect((await listOf(owner)).find((r) => r.id === room.id)?.owner).toBe(owner.username)
    // The account it went back to makes links again.
    expect((await accept(bo, (await mint(owner, room.id)).token)).status).toBe(200)
  })

  it('the sandbox’s account deleted: its room is forgotten, and so are its links', async () => {
    const { owner, room } = await roomOf()
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    expect((await deleteAccount(owner)).status).toBe(204)
    expect((await peek(ana, invite.token)).status).toBe(404)
    expect((await accept(ana, invite.token)).status).toBe(404)
  })

  it('a member who is not the owner, deleted: the owner’s links still open', async () => {
    const { owner, room } = await roomOf()
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    const invite = await mint(owner, room.id)
    expect((await accept(ana, invite.token)).status).toBe(200)
    expect((await deleteAccount(ana)).status).toBe(204)
    expect((await accept(bo, invite.token)).status).toBe(200)
  })
})

describe('an account under “Not me” lets nobody in, and enters nothing new', () => {
  it('the owner’s links read as unknown while it lasts, and open again after', async () => {
    const { owner, room } = await roomOf()
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    const taken = await mint(owner, room.id)
    world.v2.factors.store.setMustChangePassword(owner.username, true)
    try {
      expect((await peek(ana, invite.token)).status).toBe(404)
      expect((await accept(ana, invite.token)).status).toBe(404)
      const minting = await world.call('POST', `/v2/rooms/${room.id}/invites`, undefined, bearer(owner.token))
      expect(minting.status).toBe(403)
      expect(await errorOf(minting)).toBe('password_change_required')
      // Taking a link back is still the owner's to do.
      expect((await revoke(owner, room.id, taken.token)).status).toBe(204)
    } finally {
      world.v2.factors.store.setMustChangePassword(owner.username, false)
    }
    expect((await peek(ana, taken.token)).status).toBe(404)
    expect((await accept(ana, invite.token)).status).toBe(200)
  })

  it('a joiner under “Not me” is refused, and joins once it is over', async () => {
    const { owner, room } = await roomOf()
    const ana = await world.host('ana')
    const invite = await mint(owner, room.id)
    world.v2.factors.store.setMustChangePassword(ana.username, true)
    try {
      const res = await accept(ana, invite.token)
      expect(res.status).toBe(403)
      expect(await errorOf(res)).toBe('password_change_required')
    } finally {
      world.v2.factors.store.setMustChangePassword(ana.username, false)
    }
    expect((await accept(ana, invite.token)).status).toBe(200)
  })
})
