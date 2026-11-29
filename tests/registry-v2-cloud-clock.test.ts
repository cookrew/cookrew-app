import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { CloudOrders, ENDED_KEEP_MS, ENDING_GRACE_MS } from '../registry/src/v2-cloud-orders'
import { OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_LIFETIME_MS, type SandboxOrder } from '../src/shared/cloud'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * THE REGISTRY'S OWN CLOCK FOR ORDERS (Cookrew Cloud): past endsAt an order
 * is ending, and an ending order the provider never closed is ended five
 * minutes later, its device revoked — on an interval, and on any read. The
 * provider's feed long-polls. Orders and offers outlive a restart.
 */

const worlds: CloudWorld[] = []
afterEach(async () => {
  await Promise.all(worlds.splice(0).map((w) => w.close()))
  forgetGrantRests()
})

async function up(cloud: Parameters<typeof cloudWorld>[0] = {}): Promise<{ world: CloudWorld; provider: Signed }> {
  const world = await cloudWorld(cloud)
  worlds.push(world)
  const provider = await world.provider()
  expect((await world.offer(provider, fullOffer(4))).status).toBe(200)
  return { world, provider }
}

async function readyIn(world: CloudWorld, provider: Signed): Promise<{ user: Signed; placed: SandboxOrder; vm: Signed }> {
  const user = await world.host()
  const res = await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))
  expect(res.status).toBe(201)
  const placed = await bodyOf<SandboxOrder>(res)
  const move = (state: string) => world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state }, bearer(provider.token))
  expect((await move('starting')).status).toBe(200)
  const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
  const vm = await world.joined(user, code.code)
  expect((await move('ready')).status).toBe(200)
  return { user, placed, vm }
}

const stateOf = (world: CloudWorld, id: string): string | undefined => world.v2.cloud.orders.get(id)?.state
const hasDevice = (world: CloudWorld, user: Signed, id: string): boolean =>
  world.v2.accounts.get(user.username)?.devices.some((d) => d.id === id) ?? false

describe('the lifetime, and the five-minute fallback', () => {
  it('past endsAt an order is ending; five minutes on with no word from the provider it is ended and its device revoked', async () => {
    const { world, provider } = await up()
    const { user, placed, vm } = await readyIn(world, provider)
    world.clock.now = placed.endsAt - 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ready')
    world.clock.now = placed.endsAt
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ending')
    expect(hasDevice(world, user, vm.deviceId)).toBe(true)
    world.clock.now += ENDING_GRACE_MS - 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ending')
    world.clock.now += 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ended')
    expect(hasDevice(world, user, vm.deviceId)).toBe(false)
    expect(world.v2.accounts.revokedFor(user.username)).toContain(vm.deviceId)
  })

  it('the user’s ending gets the same five minutes', async () => {
    const { world, provider } = await up()
    const { user, placed, vm } = await readyIn(world, provider)
    expect((await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))).status).toBe(202)
    world.clock.now += ENDING_GRACE_MS
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ended')
    expect(hasDevice(world, user, vm.deviceId)).toBe(false)
  })

  it('a read sees the clock without waiting for the interval', async () => {
    const { world, provider } = await up()
    const { user, placed } = await readyIn(world, provider)
    world.clock.now = placed.endsAt + 1
    const orders = await bodyOf<{ orders: SandboxOrder[] }>(await world.call('GET', '/v2/me/cloud-sandboxes', undefined, bearer(user.token)))
    expect(orders.orders[0].state).toBe('ending')
  })

  it('the registry’s interval moves orders with nobody asking', async () => {
    const { world, provider } = await up({ cloud: { sweepEveryMs: 20 } })
    const { placed } = await readyIn(world, provider)
    world.clock.now = placed.endsAt + 1
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(stateOf(world, placed.id)).toBe('ending')
  })

  it('a provider machine that is revoked fails its orders, and their devices go', async () => {
    const { world, provider } = await up()
    const { user, placed, vm } = await readyIn(world, provider)
    const code = await world.codeFor(provider.token, { current: PASSWORD })
    const spare = await world.joined(provider, code, device('desktop', 'Spare'))
    expect((await world.call('DELETE', `/v2/me/devices/${provider.deviceId}`, { current: PASSWORD }, bearer(spare.token))).status).toBe(204)
    expect(stateOf(world, placed.id)).toBe('failed')
    expect(world.v2.cloud.orders.get(placed.id)?.error).toBeTruthy()
    expect(hasDevice(world, user, vm.deviceId)).toBe(false)
  })
})

describe('the provider’s long-poll', () => {
  const poll = (world: CloudWorld, provider: Signed, wait: number) =>
    world.call('GET', `/v2/provider/orders?wait=${wait}`, undefined, bearer(provider.token)).then((r) => bodyOf<{ orders: SandboxOrder[] }>(r))

  it('answers as soon as an order of its device changes', async () => {
    const { world, provider } = await up()
    const user = await world.host()
    const started = Date.now()
    const waiting = poll(world, provider, 20)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect((await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))).status).toBe(201)
    const { orders } = await waiting
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(orders.map((o) => o.user)).toContain(user.username)
  })

  it('without a change it answers when the wait is over', async () => {
    const { world, provider } = await up()
    const started = Date.now()
    const { orders } = await poll(world, provider, 1)
    expect(Date.now() - started).toBeGreaterThanOrEqual(900)
    expect(orders).toEqual([])
  })

  it('at most four wait at once per device: a fifth answers the oldest now', async () => {
    const { world, provider } = await up()
    const started = Date.now()
    const first = poll(world, provider, 20)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const rest = [poll(world, provider, 20), poll(world, provider, 20), poll(world, provider, 20)]
    await new Promise((resolve) => setTimeout(resolve, 50))
    const fifth = poll(world, provider, 1)
    await first
    expect(Date.now() - started).toBeLessThan(5_000)
    await fifth
    // The rest are released by a change rather than left to time out.
    const user = await world.host()
    await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))
    await Promise.all(rest)
  })

  it('a malformed wait is no wait', async () => {
    const { world, provider } = await up()
    const started = Date.now()
    expect((await world.call('GET', '/v2/provider/orders?wait=abc', undefined, bearer(provider.token))).status).toBe(200)
    expect(Date.now() - started).toBeLessThan(900)
  })
})

describe('kept across a restart, and bounded', () => {
  it('orders and offers are read back by a new registry over the same data', async () => {
    const { world, provider } = await up()
    const { placed, vm } = await readyIn(world, provider)
    const again = world.reload()
    expect(again.cloud.orders.get(placed.id)).toMatchObject({ state: 'ready', deviceId: vm.deviceId, user: placed.user })
    expect(again.cloud.orders.offer(provider.deviceId)?.sandboxes?.capacity).toBe(4)
    expect(again.cloud.orders.liveOf(provider.deviceId).map((o) => o.id)).toContain(placed.id)
  })

  it('ended orders older than seven days go', async () => {
    const { world, provider } = await up()
    const { user, placed } = await readyIn(world, provider)
    expect((await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))).status).toBe(202)
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'ended' }, bearer(provider.token))).status).toBe(200)
    world.clock.now += ENDED_KEEP_MS - 1
    world.v2.cloud.sweep()
    expect(world.v2.cloud.orders.get(placed.id)).not.toBeNull()
    world.clock.now += 2
    world.v2.cloud.sweep()
    expect(world.v2.cloud.orders.get(placed.id)).toBeNull()
  })

  it('the store holds at most its bound, dropping the oldest ended first', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'v2-cloud-orders-'))
    try {
      let now = 1_000_000
      const orders = new CloudOrders(dir, () => now, { max: 3 })
      orders.putOffer({ account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: 'p', sandboxes: { capacity: 10, lifetimeMs: SANDBOX_LIFETIME_MS }, models: null })
      const place = (user: string) => {
        now += 1
        const out = orders.create({ user, provider: { account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: 'p' }, name: null, firstTask: null })
        if (!out.ok) throw new Error(out.reason)
        return out.order
      }
      const a = place('a')
      orders.move(a.id, 'failed', 'provider')
      const b = place('b')
      const c = place('c')
      const d = place('d')
      expect(orders.get(a.id)).toBeNull()
      for (const kept of [b, c, d]) expect(orders.get(kept.id)).not.toBeNull()
      // Every one live: no room is made by dropping a live order.
      const e = orders.create({ user: 'e', provider: { account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: 'p' }, name: null, firstTask: null })
      expect(e).toEqual({ ok: false, reason: 'full' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
