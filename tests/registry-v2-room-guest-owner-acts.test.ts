import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import type { SandboxOrder } from '../src/shared/cloud'
import { parseRoomViews, type RoomView } from '../src/shared/rooms'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * A ROOM'S MEMBER ACTS ON NOTHING OF THE OWNER'S SANDBOX (guest @pseudoyu in
 * @anvztor's Room, 2026-12-04, was shown a Remove under the shared sandbox).
 * Whatever a page draws, the registry is the lock: a member's remove, end,
 * revoke, rename or guest list on another account's sandbox is refused, and
 * the sandbox, its order and its room stand as they were.
 */

let world: CloudWorld
let provider: Signed
beforeAll(async () => {
  world = await cloudWorld({ cloud: { officialCapacity: 16 } })
  provider = await world.provider()
  expect((await world.offer(provider, fullOffer(16))).status).toBe(200)
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const roomsOf = async (who: Signed): Promise<RoomView[]> => {
  const res = await world.call('GET', '/v2/me/rooms', undefined, bearer(who.token))
  expect(res.status).toBe(200)
  return parseRoomViews(await res.json()) ?? []
}

/** An owner's Cookrew Cloud sandbox, joined, with a workspace shared in and one member in its room. */
async function sharedSandbox(): Promise<{ owner: Signed; member: Signed; placed: SandboxOrder; vm: Signed; room: RoomView }> {
  const owner = await world.host('own')
  const placed = await bodyOf<SandboxOrder>(await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(owner.token)))
  expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'starting' }, bearer(provider.token))).status).toBe(200)
  const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
  const vm = await world.joined(owner, code.code, device('desktop', 'Sandbox 1'))
  expect((await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox 1', workspaces: [{ id: 'w-main', name: 'main' }] }, bearer(vm.token))).status).toBe(204)
  const room = (await roomsOf(owner)).find((one) => one.deviceId === vm.deviceId)
  expect(room).toBeDefined()
  const member = await world.host('mem')
  expect((await world.call('PUT', `/v2/rooms/${room?.id}/members`, { usernames: [member.username] }, bearer(owner.token))).status).toBe(200)
  return { owner, member, placed, vm, room: room as RoomView }
}

/** The owner's sandbox, order and room, unchanged, and the member still in the room. */
async function stands(owner: Signed, member: Signed, placed: SandboxOrder, vm: Signed, room: RoomView): Promise<void> {
  expect(world.v2.accounts.get(owner.username)?.devices.some((d) => d.id === vm.deviceId)).toBe(true)
  expect(world.v2.cloud.orders.get(placed.id)?.state).toBe(placed.state === 'queued' ? 'joined' : placed.state)
  const theirs = (await roomsOf(member)).find((one) => one.deviceId === vm.deviceId)
  expect(theirs).toMatchObject({ id: room.id, state: 'open', account: owner.username })
  expect(world.v2.accounts.get(member.username)?.devices.some((d) => d.id === vm.deviceId)).toBe(false)
}

describe('a member’s owner-only acts on the owner’s sandbox are refused', () => {
  it('Remove (the order ended): 404, the order is not the member’s', async () => {
    const { owner, member, placed, vm, room } = await sharedSandbox()
    const res = await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(member.token))
    expect(res.status).toBe(404)
    await stands(owner, member, placed, vm, room)
  })

  it('Revoke in Devices, with the member’s own password: not the member’s device', async () => {
    const { owner, member, placed, vm, room } = await sharedSandbox()
    const res = await world.call('DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }, bearer(member.token))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).not.toBe(429)
    await stands(owner, member, placed, vm, room)
  })

  it('Tear down as its host: the member’s machine hosts nothing', async () => {
    const { owner, member, placed, vm, room } = await sharedSandbox()
    const res = await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(member.token))
    expect([403, 404]).toContain(res.status)
    await stands(owner, member, placed, vm, room)
  })

  it('Rename, or change who may come in: not the member’s to do', async () => {
    const { owner, member, placed, vm, room } = await sharedSandbox()
    const rename = await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Mine now', workspaces: [] }, bearer(member.token))
    expect(rename.status).toBeGreaterThanOrEqual(400)
    expect(world.v2.accounts.get(owner.username)?.desktops.find((d) => d.deviceId === vm.deviceId)?.name).toBe('Sandbox 1')
    const guests = await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [] }, bearer(member.token))
    expect(guests.status).toBeGreaterThanOrEqual(400)
    const members = await world.call('PUT', `/v2/rooms/${room.id}/members`, { usernames: [] }, bearer(member.token))
    expect(members.status).toBe(403)
    await stands(owner, member, placed, vm, room)
  })
})
