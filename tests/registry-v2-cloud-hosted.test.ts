import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { readRelayNodes } from '../registry/src/v2-relay-pass'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { OFFICIAL_PROVIDER_ACCOUNT, type SandboxOrder } from '../src/shared/cloud'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * A HOSTED SANDBOX READS ONLY ITSELF (Cookrew Cloud). The VM runs on a
 * provider's machine, so its session must not be a window onto the user's
 * account: every read that lists the account answers as if the VM were the
 * account's only device, and nothing is written but what its own boot needs.
 * A sandbox of the user's own host is unchanged.
 */

let world: CloudWorld
let provider: Signed
let user: Signed
let vm: Signed
let own: Signed
let order: SandboxOrder
let deskId: string
let guest: Signed

const relayNodes = readRelayNodes('hkg-1')
if (!relayNodes.ok || relayNodes.nodes === null) throw new Error('the relay node list did not read')
const nodes = relayNodes.nodes

beforeAll(async () => {
  world = await cloudWorld({ v2: { relay: { nodes } } })
  provider = await world.provider()
  expect((await world.offer(provider, fullOffer(8))).status).toBe(200)
  user = await world.host()
  guest = await world.host('guest')
  // The user's own Mac files its record, and a phone joins, so there is something to leak.
  expect((await world.call('PUT', `/v2/me/desktops/${user.deviceId}`, { name: 'Secret Mac', workspaces: [{ id: 'w1', name: 'Private Work' }] }, bearer(user.token))).status).toBe(204)
  const phoneCode = await world.codeFor(user.token, { current: PASSWORD })
  await world.joined(user, phoneCode, device('phone', 'Secret Phone'))
  own = await world.sandboxOf(user)
  const placed = await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))
  order = await bodyOf<SandboxOrder>(placed)
  expect((await world.call('POST', `/v2/provider/orders/${order.id}/state`, { state: 'starting' }, bearer(provider.token))).status).toBe(200)
  const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${order.id}/join-code`, {}, bearer(provider.token)))
  vm = await world.joined(user, code.code, device('desktop', 'Hosted VM'))
  expect((await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Hosted VM', workspaces: [] }, bearer(vm.token))).status).toBe(204)
  // The room on the VM needs its own guest list: the user's machine lets someone in.
  expect((await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [guest.username] }, bearer(user.token))).status).toBe(200)
  deskId = user.deviceId
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const get = async <T>(p: string, who: Signed): Promise<T> => {
  const res = await world.call('GET', p, undefined, bearer(who.token))
  expect(res.status, p).toBe(200)
  return bodyOf<T>(res)
}

describe('reads answer as if the VM were the account’s only device', () => {
  it('/v2/me: its own row (guests and all), its own desktop, the user’s name and face, and nothing else', async () => {
    const me = await get<Record<string, unknown> & { devices: { id: string; sandbox?: Record<string, unknown> }[]; desktops: { deviceId: string }[] }>('/v2/me', vm)
    expect(me.devices.map((d) => d.id)).toEqual([vm.deviceId])
    expect(me.devices[0].sandbox).toMatchObject({ by: provider.deviceId, guests: [guest.username], hostedBy: { account: OFFICIAL_PROVIDER_ACCOUNT, orderId: order.id } })
    expect(me.desktops.map((d) => d.deviceId)).toEqual([vm.deviceId])
    expect(me.username).toBe(user.username)
    expect(me).toMatchObject({ factors: { passkeys: [], totp: false, mustChangePassword: false }, links: [], email: null, recoveryCodesLeft: 0 })
    const text = JSON.stringify(me)
    for (const secret of [deskId, own.deviceId, 'Secret Mac', 'Secret Phone', 'Private Work']) expect(text, secret).not.toContain(secret)
  })

  it('/v2/me/devices, /v2/me/desktops and /v2/me/presence list itself alone', async () => {
    const devices = await get<{ devices: { id: string }[] }>('/v2/me/devices', vm)
    expect(devices.devices.map((d) => d.id)).toEqual([vm.deviceId])
    const desktops = await get<{ deviceId: string; reach?: unknown }[]>('/v2/me/desktops', vm)
    expect(desktops.map((d) => d.deviceId)).toEqual([vm.deviceId])
    const presence = await get<{ desktops: { id: string }[] }>('/v2/me/presence', vm)
    expect(presence.desktops.map((d) => d.id)).toEqual([vm.deviceId])
  })

  it('every other read is refused: 403 sandbox_device', async () => {
    const reads = [
      '/v2/me/factors',
      '/v2/me/seats',
      '/v2/me/requests',
      '/v2/me/events',
      '/v2/me/guest-of',
      '/v2/me/phones/pending',
      '/v2/me/step-up/revoke-device',
      '/v2/me/push/subscriptions',
      '/v2/me/push/subscriptions/mine',
      `/v2/me/desktops/${deskId}/relay-status`,
      `/v2/me/desktops/${vm.deviceId}/cert`,
      '/v2/me/cloud-sandboxes',
      '/v2/me/totp',
      '/v2/me/passkeys',
      '/v1/presets'
    ]
    for (const p of reads) {
      const res = await world.call('GET', p, undefined, bearer(vm.token))
      expect(res.status, p).toBe(403)
      expect(await errorOf(res), p).toBe('sandbox_device')
    }
  })
})

describe('no writes beyond its own boot', () => {
  it('every other write is refused: 403 sandbox_device, and nothing changes', async () => {
    const writes: [string, string, unknown][] = [
      ['PATCH', '/v2/me', { displayName: 'Taken over' }],
      ['DELETE', '/v2/me', { current: PASSWORD, confirm: user.username }],
      ['DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }],
      ['DELETE', `/v2/me/devices/${deskId}`, { current: PASSWORD }],
      ['PUT', `/v2/me/desktops/${deskId}`, { name: 'Moved', workspaces: [] }],
      ['PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [] }],
      ['DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined],
      ['POST', '/v2/me/join-codes', { purpose: 'sandbox' }],
      ['POST', '/v2/me/device-grant', { password: PASSWORD }],
      ['POST', '/v2/me/device-grant/machine', { password: PASSWORD }],
      ['POST', '/v2/me/password', { current: PASSWORD, next: 'another long enough password' }],
      ['POST', '/v2/me/recovery-codes', { current: PASSWORD }],
      ['POST', '/v2/me/push/send', {}],
      ['POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }],
      ['DELETE', `/v2/me/cloud-sandboxes/${order.id}`, undefined],
      ['POST', '/v2/guest-pass', { owner: user.username, deviceId: vm.deviceId }],
      ['POST', '/v2/verify-hello', { deviceId: deskId }],
      ['POST', `/v2/me/approvals/${'0'.repeat(8)}-0000-4000-8000-000000000000`, { decision: 'approve' }],
      ['POST', `/v2/me/desktops/${vm.deviceId}/cert`, {}],
      ['PUT', '/v2/provider/offer', fullOffer()]
    ]
    for (const [method, p, body] of writes) {
      const res = await world.call(method, p, body, bearer(vm.token))
      expect(res.status, `${method} ${p}`).toBe(403)
      expect(await errorOf(res), `${method} ${p}`).toBe('sandbox_device')
    }
    const account = world.v2.accounts.get(user.username)
    expect(account?.displayName).not.toBe('Taken over')
    expect(account?.devices.some((d) => d.id === vm.deviceId)).toBe(true)
    expect(account?.desktops.find((d) => d.deviceId === deskId)?.name).toBe('Secret Mac')
    expect(account?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests).toEqual([guest.username])
  })

  it('what its boot needs still answers: its model pass, its own desktop record, offers, keys', async () => {
    expect((await world.call('POST', '/v2/me/official-models', {}, bearer(vm.token))).status).toBe(201)
    expect((await world.call('GET', '/v2/me/official-models', undefined, bearer(vm.token))).status).toBe(200)
    expect((await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Hosted VM', workspaces: [{ id: 'w', name: 'Room' }] }, bearer(vm.token))).status).toBe(204)
    expect((await world.call('GET', '/v2/providers', undefined, bearer(vm.token))).status).toBe(200)
    expect((await world.call('GET', '/v2/keys', undefined, bearer(vm.token))).status).toBe(200)
    expect((await world.call('GET', '/v2/me/relay-nodes', undefined, bearer(vm.token))).status).toBe(200)
    // Push for itself is let through to its own rules (off on this registry), never refused as a sandbox.
    expect((await world.call('GET', '/v2/me/push/key', undefined, bearer(vm.token))).status).not.toBe(403)
    expect((await world.call('DELETE', '/v2/me/official-models', undefined, bearer(vm.token))).status).toBe(204)
  })
})

describe('the relay reaches nothing of the user’s', () => {
  const relayed = (who: Signed, deviceId: string): Promise<Response> =>
    fetch(`${world.origin}/api/m/${deviceId}/api/health`, { headers: { [RELAY_SESSION_HEADER]: who.token } })

  it('its relay passes name itself alone, as a line and as a caller', async () => {
    for (const role of ['line', 'caller']) {
      const res = await world.call('POST', '/v2/me/relay-pass', { node: 'hkg-1', role }, bearer(vm.token))
      expect(res.status, role).toBe(201)
      const { pass } = await bodyOf<{ pass: string }>(res)
      const claims = JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8')) as { mach: string[]; sub: string; dev: string }
      expect(claims).toMatchObject({ sub: user.username, dev: vm.deviceId, mach: [vm.deviceId] })
    }
  })

  it('its canvas calls find none of the user’s machines, where the user’s own find them', async () => {
    // The user's own Mac is theirs, offline: 503 no_link. The VM is told it is not there at all.
    expect((await relayed(user, deskId)).status).toBe(503)
    expect((await relayed(vm, deskId)).status).toBe(404)
    expect((await relayed(vm, own.deviceId)).status).toBe(404)
    // Its own id is its own.
    expect((await relayed(vm, vm.deviceId)).status).toBe(503)
  })
})

describe('a sandbox of the user’s own host is unchanged', () => {
  it('still lists the owner’s devices and desktops, which its boot reads to find the host', async () => {
    const me = await get<{ devices: { id: string }[]; desktops: { deviceId: string }[] }>('/v2/me', own)
    expect(me.devices.map((d) => d.id)).toEqual(expect.arrayContaining([deskId, vm.deviceId, own.deviceId]))
    const desktops = await get<{ deviceId: string }[]>('/v2/me/desktops', own)
    expect(desktops.map((d) => d.deviceId)).toContain(deskId)
    expect((await world.call('GET', '/v2/me/factors', undefined, bearer(own.token))).status).toBe(200)
    expect((await world.call('GET', '/v2/me/guest-of', undefined, bearer(own.token))).status).toBe(200)
  })

  it('and the VM signs itself out like any device', async () => {
    expect((await world.call('POST', '/v2/sessions/current', undefined, bearer(vm.token))).status).toBe(204)
    expect((await world.call('GET', '/v2/me', undefined, bearer(vm.token))).status).toBe(401)
  })
})
