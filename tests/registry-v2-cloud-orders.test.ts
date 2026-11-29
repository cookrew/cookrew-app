import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { sessionGate } from '../registry/src/v2-canvas-relay'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_LIFETIME_MS, parseSandboxOrder, type SandboxOrder } from '../src/shared/cloud'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * SANDBOX ORDERS (Cookrew Cloud), end to end on a real registry: a user
 * orders, the official provider takes it, has a join code minted for the
 * USER's account, the VM joins as the user's own hosted sandbox, and the
 * order ends in its device being revoked. The provider moves the order and
 * nothing else of the user's.
 */

let world: CloudWorld
let provider: Signed
beforeAll(async () => {
  world = await cloudWorld()
  provider = await world.provider()
  // Room for every order the suites below leave live.
  expect((await world.offer(provider, fullOffer(64))).status).toBe(200)
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const order = (who: Signed, body: Record<string, unknown> = { provider: provider.deviceId }): Promise<Response> =>
  world.call('POST', '/v2/me/cloud-sandboxes', body, bearer(who.token))
const ordered = async (who: Signed, body?: Record<string, unknown>): Promise<SandboxOrder> => {
  const res = await order(who, body)
  expect(res.status).toBe(201)
  return bodyOf<SandboxOrder>(res)
}
const move = (id: string, state: string, by: Signed = provider, error?: string): Promise<Response> =>
  world.call('POST', `/v2/provider/orders/${id}/state`, { state, ...(error === undefined ? {} : { error }) }, bearer(by.token))
const codeOf = async (id: string, by: Signed = provider): Promise<string> => {
  const res = await world.call('POST', `/v2/provider/orders/${id}/join-code`, {}, bearer(by.token))
  expect(res.status).toBe(201)
  return (await bodyOf<{ code: string }>(res)).code
}
const feed = async (by: Signed = provider): Promise<SandboxOrder[]> =>
  (await bodyOf<{ orders: SandboxOrder[] }>(await world.call('GET', '/v2/provider/orders', undefined, bearer(by.token)))).orders
const mine = async (who: Signed): Promise<SandboxOrder[]> =>
  (await bodyOf<{ orders: SandboxOrder[] }>(await world.call('GET', '/v2/me/cloud-sandboxes', undefined, bearer(who.token)))).orders
const userDevice = (who: Signed, id: string) => world.v2.accounts.get(who.username)?.devices.find((d) => d.id === id)

/** An order taken, its VM joined and ready: the user, the order and the VM's session. */
async function readySandbox(): Promise<{ user: Signed; placed: SandboxOrder; vm: Signed }> {
  const user = await world.host()
  const placed = await ordered(user)
  expect((await move(placed.id, 'starting')).status).toBe(200)
  const vm = await world.joined(user, await codeOf(placed.id))
  expect((await move(placed.id, 'ready')).status).toBe(200)
  return { user, placed, vm }
}

describe('an order, end to end', () => {
  it('queued → starting → join code → joined → ready → user ends → ending → ended → device revoked', async () => {
    const user = await world.host()
    const placed = await ordered(user, { provider: provider.deviceId, firstTask: 'Build the thing' })
    expect(parseSandboxOrder(placed)).toEqual(placed)
    expect(placed).toMatchObject({
      user: user.username,
      provider: { account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: provider.deviceId },
      name: 'Sandbox 1',
      firstTask: 'Build the thing',
      state: 'queued',
      deviceId: null,
      error: null,
      createdAt: world.clock.now,
      endsAt: world.clock.now + SANDBOX_LIFETIME_MS
    })
    expect(placed.id).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect((await feed()).map((o) => o.id)).toContain(placed.id)

    const starting = await move(placed.id, 'starting')
    expect(starting.status).toBe(200)
    expect((await bodyOf<SandboxOrder>(starting)).state).toBe('starting')

    const codeRes = await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token))
    expect(codeRes.status).toBe(201)
    const minted = await bodyOf<{ code: string; expiresAt: number }>(codeRes)
    expect(minted.expiresAt).toBeGreaterThan(world.clock.now)
    const again = await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token))
    expect(again.status).toBe(409)
    expect(await errorOf(again)).toBe('already')

    const vm = await world.joined(user, minted.code)
    expect(vm.username).toBe(user.username)
    expect(userDevice(user, vm.deviceId)?.sandbox).toMatchObject({ by: provider.deviceId, hostedBy: { account: OFFICIAL_PROVIDER_ACCOUNT, orderId: placed.id } })
    expect(world.v2.accounts.get(OFFICIAL_PROVIDER_ACCOUNT)?.devices.some((d) => d.id === vm.deviceId)).toBe(false)
    const joinedOrder = (await mine(user)).find((o) => o.id === placed.id)
    expect(joinedOrder).toMatchObject({ state: 'joined', deviceId: vm.deviceId })

    expect((await bodyOf<SandboxOrder>(await move(placed.id, 'ready'))).state).toBe('ready')

    const ending = await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))
    expect(ending.status).toBe(202)
    expect((await bodyOf<SandboxOrder>(ending)).state).toBe('ending')
    expect((await feed()).find((o) => o.id === placed.id)?.state).toBe('ending')

    expect((await bodyOf<SandboxOrder>(await move(placed.id, 'ended'))).state).toBe('ended')
    expect(userDevice(user, vm.deviceId)).toBeUndefined()
    expect(world.v2.accounts.revokedFor(user.username)).toContain(vm.deviceId)
    expect((await world.call('GET', '/v2/me', undefined, bearer(vm.token))).status).toBe(401)
    expect((await feed()).some((o) => o.id === placed.id)).toBe(false)
    expect((await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))).status).toBe(204)
    expect((await mine(user))[0]).toMatchObject({ id: placed.id, state: 'ended' })
  })

  it('a hosted sandbox shows `hostedBy` on /v2/me, /v2/me/devices and /v2/me/desktops', async () => {
    const { user, placed, vm } = await readySandbox()
    const hostedBy = { account: OFFICIAL_PROVIDER_ACCOUNT, orderId: placed.id }
    const me = await bodyOf<{ devices: { id: string; sandbox?: Record<string, unknown> }[] }>(await world.call('GET', '/v2/me', undefined, bearer(user.token)))
    expect(me.devices.find((d) => d.id === vm.deviceId)?.sandbox).toMatchObject({ by: provider.deviceId, hostedBy })
    const devices = await bodyOf<{ devices: { id: string; sandbox?: Record<string, unknown> }[] }>(await world.call('GET', '/v2/me/devices', undefined, bearer(user.token)))
    expect(devices.devices.find((d) => d.id === vm.deviceId)?.sandbox).toMatchObject({ hostedBy })
    expect((await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox 1', workspaces: [] }, bearer(vm.token))).status).toBe(204)
    const desktops = await bodyOf<{ deviceId: string; sandbox?: Record<string, unknown> }[]>(await world.call('GET', '/v2/me/desktops', undefined, bearer(user.token)))
    expect(desktops.find((d) => d.deviceId === vm.deviceId)?.sandbox).toMatchObject({ hostedBy })
    // A sandbox of the user's own host carries no such mark.
    const own = await world.sandboxOf(user)
    const after = await bodyOf<{ devices: { id: string; sandbox?: Record<string, unknown> }[] }>(await world.call('GET', '/v2/me', undefined, bearer(user.token)))
    expect(after.devices.find((d) => d.id === own.deviceId)?.sandbox?.hostedBy).toBeUndefined()
  })

  it('names default to "Sandbox <n>"; a name is cleaned, and a newest-first list holds at most 20', async () => {
    const user = await world.host()
    const named = await ordered(user, { provider: provider.deviceId, name: '  Lab\u0007 one  ' })
    expect(named.name).toBe('Lab  one')
    for (let i = 0; i < 21; i++) {
      const res = await world.call('DELETE', `/v2/me/cloud-sandboxes/${(await mine(user))[0].id}`, undefined, bearer(user.token))
      expect([202, 204]).toContain(res.status)
      const live = (await mine(user))[0]
      if (live.state === 'ending') expect((await move(live.id, 'ended')).status).toBe(200)
      // Seven minutes apart: never ten orders inside one hour.
      world.clock.now += 7 * 60 * 1000
      expect((await order(user)).status).toBe(201)
    }
    const list = await mine(user)
    expect(list).toHaveLength(20)
    expect(list[0].createdAt).toBeGreaterThanOrEqual(list[1].createdAt)
    expect(list[0].name).toBe('Sandbox 1')
  })
})

describe('refusals when ordering', () => {
  it('404 not_found for no such offering provider', async () => {
    const user = await world.host()
    for (const id of [user.deviceId, '00000000-0000-4000-8000-000000000000']) {
      const res = await order(user, { provider: id })
      expect(res.status).toBe(404)
      expect(await errorOf(res)).toBe('not_found')
    }
  })

  it('409 limit past one live order per user', async () => {
    const user = await world.host()
    await ordered(user)
    const res = await order(user)
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('limit')
  })

  it('503 full when the provider has no free capacity', async () => {
    const other = await cloudWorld()
    try {
      const official = await other.provider()
      expect((await other.offer(official, fullOffer(1))).status).toBe(200)
      const first = await other.host()
      const second = await other.host()
      expect((await other.call('POST', '/v2/me/cloud-sandboxes', { provider: official.deviceId }, bearer(first.token))).status).toBe(201)
      const res = await other.call('POST', '/v2/me/cloud-sandboxes', { provider: official.deviceId }, bearer(second.token))
      expect(res.status).toBe(503)
      expect(await errorOf(res)).toBe('full')
    } finally {
      await other.close()
    }
  })

  it('403 sandbox_device for a sandbox, hosted or not', async () => {
    const user = await world.host()
    const own = await world.sandboxOf(user)
    const res = await order(own)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('sandbox_device')
    const { vm } = await readySandbox()
    expect(await errorOf(await order(vm))).toBe('sandbox_device')
  })

  it('400 bad_order for a long name, a long first task, or no provider', async () => {
    const user = await world.host()
    for (const body of [{ provider: provider.deviceId, name: 'x'.repeat(81) }, { provider: provider.deviceId, firstTask: 'y'.repeat(2001) }, {}, { provider: 7 }]) {
      const res = await order(user, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await errorOf(res)).toBe('bad_order')
    }
  })

  it('ten orders an hour per user, then 429', async () => {
    const user = await world.host()
    for (let i = 0; i < 10; i++) await order(user, { provider: user.deviceId })
    const res = await order(user, { provider: user.deviceId })
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toBe('rate_limited')
  })
})

describe('refusals when moving an order', () => {
  it('only the allowed moves: 409 bad_move otherwise, 400 for a state no provider says', async () => {
    const user = await world.host()
    const placed = await ordered(user)
    for (const state of ['ready', 'ended']) {
      const res = await move(placed.id, state)
      expect(res.status, state).toBe(409)
      expect(await errorOf(res)).toBe('bad_move')
    }
    for (const state of ['joined', 'ending', 'queued', 'nope']) expect((await move(placed.id, state)).status, state).toBe(400)
    expect((await move(placed.id, 'starting')).status).toBe(200)
    expect(await errorOf(await move(placed.id, 'starting'))).toBe('bad_move')
    expect(await errorOf(await move(placed.id, 'ready'))).toBe('bad_move')
  })

  it('a join code only in starting: 409 bad_move before', async () => {
    const user = await world.host()
    const placed = await ordered(user)
    const res = await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token))
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('bad_move')
  })

  it('failed, from any live state, carries a cleaned sentence and revokes the joined device', async () => {
    const { user, placed, vm } = await readySandbox()
    const res = await move(placed.id, 'failed', provider, `disk full\u0000${'!'.repeat(300)}`)
    expect(res.status).toBe(200)
    const failed = await bodyOf<SandboxOrder>(res)
    expect(failed.state).toBe('failed')
    expect(failed.error?.startsWith('disk full !')).toBe(true)
    expect(failed.error?.length).toBe(200)
    expect(userDevice(user, vm.deviceId)).toBeUndefined()
    expect(await errorOf(await move(placed.id, 'failed'))).toBe('bad_move')
  })

  it('a code redeemed after its order moved on joins nothing', async () => {
    const user = await world.host()
    const placed = await ordered(user)
    expect((await move(placed.id, 'starting')).status).toBe(200)
    const code = await codeOf(placed.id)
    expect((await move(placed.id, 'failed')).status).toBe(200)
    const joining = device('desktop', 'Late VM')
    const res = await world.call('POST', '/v2/join', { code, device: joining })
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('bad_move')
    expect(userDevice(user, joining.id)).toBeUndefined()
  })

  it('a hosted code joins only a new device: never the user’s own, never the provider’s', async () => {
    const user = await world.host()
    for (const [label, joining] of [
      ['the user’s machine', { ...device(), id: user.deviceId }],
      ['the provider’s machine', { ...device(), id: provider.deviceId }]
    ] as const) {
      const placed = await ordered(user)
      expect((await move(placed.id, 'starting')).status).toBe(200)
      const res = await world.call('POST', '/v2/join', { code: await codeOf(placed.id), device: joining })
      expect(res.status, label).toBe(400)
      expect(userDevice(user, joining.id)?.sandbox, label).toBeUndefined()
      expect((await move(placed.id, 'failed')).status).toBe(200)
    }
  })

  it('another machine of the provider account is not this order’s provider: 404', async () => {
    const user = await world.host()
    const placed = await ordered(user)
    const code = await world.codeFor(provider.token, { current: PASSWORD })
    const second = await world.joined(provider, code, device('desktop', 'Second'))
    world.v2.accounts.trustMachine(OFFICIAL_PROVIDER_ACCOUNT, second.deviceId)
    expect(await errorOf(await move(placed.id, 'starting', second))).toBe('not_found')
    expect((await feed(second)).some((o) => o.id === placed.id)).toBe(false)
    expect((await move(placed.id, 'starting')).status).toBe(200)
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(second.token))).status).toBe(404)
  })

  it('a user cannot end somebody else’s order', async () => {
    const user = await world.host()
    const placed = await ordered(user)
    const stranger = await world.host()
    expect((await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(stranger.token))).status).toBe(404)
    expect((await mine(user))[0].state).toBe('queued')
  })
})

describe('the provider reaches nothing of the user’s', () => {
  it('cannot tear the hosted sandbox down, list its guests, or reach it over the relay', async () => {
    const { user, vm } = await readySandbox()
    const teardown = await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(provider.token))
    expect(teardown.status).toBe(404)
    const guests = await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [] }, bearer(provider.token))
    expect(guests.status).toBe(404)
    expect(userDevice(user, vm.deviceId)).toBeDefined()
    const gate = sessionGate(world.v2)
    const asCaller = (token: string) => gate.caller({ headers: { [RELAY_SESSION_HEADER]: token } } as unknown as IncomingMessage)
    const providerCaller = asCaller(provider.token)
    expect(providerCaller?.account).toBe(OFFICIAL_PROVIDER_ACCOUNT)
    expect(providerCaller?.machines).not.toContain(vm.deviceId)
    expect(providerCaller?.machines).not.toContain(user.deviceId)
    // And the hosted sandbox reaches itself alone: its `by` names no device of the user's account.
    const vmCaller = asCaller(vm.token)
    expect(vmCaller?.machines).toEqual([vm.deviceId])
    expect(vmCaller?.sealedOnlyTo).toEqual([])
  })

  it('the user’s own machine may still tear it down, and the order then ends', async () => {
    const { user, placed, vm } = await readySandbox()
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(user.token))).status).toBe(204)
    expect((await mine(user)).find((o) => o.id === placed.id)?.state).toBe('ending')
  })

  it('revoking the hosted device in Devices ends its order', async () => {
    const { user, placed, vm } = await readySandbox()
    expect((await world.call('DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }, bearer(user.token))).status).toBe(204)
    expect((await mine(user)).find((o) => o.id === placed.id)?.state).toBe('ending')
  })

  it('a hosted sandbox is held to every sandbox rule: no machine pass, no join code, no revoking the user’s devices', async () => {
    const { user, vm } = await readySandbox()
    for (const [p, body] of [
      ['/v2/me/device-grant/machine', { password: PASSWORD }],
      ['/v2/me/device-grant', { password: PASSWORD }],
      ['/v2/me/join-codes', { purpose: 'sandbox' }]
    ] as const) {
      const res = await world.call('POST', p, body, bearer(vm.token))
      expect(res.status, p).toBe(403)
      expect(await errorOf(res), p).toBe('sandbox_device')
    }
    expect((await world.call('DELETE', `/v2/me/devices/${user.deviceId}`, { current: PASSWORD }, bearer(vm.token))).status).toBe(403)
    expect(userDevice(user, vm.deviceId)?.machine).toBeUndefined()
  })

  it('when the VM is the account’s last device, its order’s end still ends every sitting it held', async () => {
    const { user, placed, vm } = await readySandbox()
    // The user takes their own machine off, leaving only the provider's VM.
    expect((await world.call('DELETE', `/v2/me/devices/${user.deviceId}`, { current: PASSWORD }, bearer(user.token))).status).toBe(204)
    expect((await world.call('GET', '/v2/me', undefined, bearer(vm.token))).status).toBe(200)
    expect((await move(placed.id, 'failed')).status).toBe(200)
    expect((await world.call('GET', '/v2/me', undefined, bearer(vm.token))).status).toBe(401)
    expect(world.v2.accounts.revokedFor(user.username)).toContain(vm.deviceId)
  })

  it('deleting the user’s account ends its live orders for the provider', async () => {
    const { user, placed } = await readySandbox()
    expect((await world.call('DELETE', '/v2/me', { current: PASSWORD, confirm: user.username }, bearer(user.token))).status).toBe(204)
    expect((await feed()).find((o) => o.id === placed.id)?.state).toBe('ending')
  })
})
