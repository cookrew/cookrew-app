import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { CLOUD_ORDERS_FILE, CloudOrders, ENDED_KEEP_MS, ENDING_GRACE_MS, QUEUED_WAIT_MS, SETUP_LATE, SETUP_LATE_MS } from '../registry/src/v2-cloud-orders'
import { OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_LIFETIME_MS, type SandboxOrder } from '../src/shared/cloud'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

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

describe('capacity, and a queue that does not wait for ever', () => {
  it('a queued order no provider takes within ten minutes fails, and says why', async () => {
    const { world, provider } = await up()
    const user = await world.host()
    const placed = await bodyOf<SandboxOrder>(await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token)))
    world.clock.now = placed.createdAt + QUEUED_WAIT_MS - 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('queued')
    world.clock.now = placed.createdAt + QUEUED_WAIT_MS
    world.v2.cloud.sweep()
    expect(world.v2.cloud.orders.get(placed.id)).toMatchObject({ state: 'failed', error: 'No sandbox slot came free; try again later.' })
  })

  it('an order the provider took is not failed by the queue’s clock', async () => {
    const { world, provider } = await up()
    const { placed } = await readyIn(world, provider)
    world.clock.now = placed.createdAt + QUEUED_WAIT_MS + 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ready')
  })

  it('queued orders count against capacity: no more wait than the provider has room for', async () => {
    const { world, provider } = await up()
    expect((await world.offer(provider, fullOffer(2))).status).toBe(200)
    for (let i = 0; i < 2; i++) {
      const user = await world.host()
      expect((await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))).status).toBe(201)
    }
    expect(world.v2.cloud.orders.liveOf(provider.deviceId).every((o) => o.state === 'queued')).toBe(true)
    const late = await world.host()
    const res = await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(late.token))
    expect(res.status).toBe(503)
    expect(await errorOf(res)).toBe('full')
  })
})

describe('an ended order’s device is revoked even across a crash', () => {
  const placeIn = (orders: CloudOrders): string => {
    orders.putOffer({ account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: 'p', sandboxes: { capacity: 4, lifetimeMs: SANDBOX_LIFETIME_MS }, models: null })
    const out = orders.create({ user: 'u', provider: { account: OFFICIAL_PROVIDER_ACCOUNT, deviceId: 'p' }, name: null, firstTask: null })
    if (!out.ok) throw new Error(out.reason)
    orders.move(out.order.id, 'starting', 'provider')
    orders.attach(out.order.id, 'vm-device')
    return out.order.id
  }

  it('a revocation that failed is kept as a pending record and retried by the next store', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'v2-cloud-pending-'))
    try {
      const failing = new CloudOrders(dir, () => 1_000, {
        settled: () => {
          throw new Error('disk gone')
        }
      })
      const id = placeIn(failing)
      expect(failing.move(id, 'failed', 'provider').ok).toBe(true)
      expect(failing.pendingRevocations().map((p) => p.orderId)).toEqual([id])
      const settled: string[] = []
      const again = new CloudOrders(dir, () => 2_000, { settled: (order) => settled.push(`${order.id}:${order.deviceId}`) })
      again.retryPending()
      expect(settled).toEqual([`${id}:vm-device`])
      expect(again.pendingRevocations()).toEqual([])
      expect(again.get(id)?.state).toBe('failed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the record is on disk before the order is: a crash between them ends the order on the next start', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'v2-cloud-pending-'))
    try {
      let onDisk: { orders: { id: string; state: string }[]; pending: { orderId: string }[] } | null = null
      const file = path.join(dir, CLOUD_ORDERS_FILE)
      const crashing = new CloudOrders(dir, () => 1_000, {
        // What the file holds at the moment the device is being revoked: the crash point.
        settled: () => {
          onDisk = JSON.parse(readFileSync(file, 'utf8'))
          throw new Error('the process died here')
        }
      })
      const id = placeIn(crashing)
      expect(crashing.move(id, 'ending', 'user').ok).toBe(true)
      expect(crashing.move(id, 'ended', 'provider').ok).toBe(true)
      expect(onDisk).not.toBeNull()
      const seen = onDisk as unknown as { orders: { id: string; state: string }[]; pending: { orderId: string }[] }
      expect(seen.pending.map((p) => p.orderId)).toEqual([id])
      expect(seen.orders.find((o) => o.id === id)?.state).toBe('ending')
      // The process is gone: only that file is left, and the next start finishes the job.
      writeFileSync(file, JSON.stringify(seen))
      const settled: string[] = []
      const next = new CloudOrders(dir, () => 2_000, { settled: (order) => settled.push(order.id) })
      next.retryPending()
      expect(settled).toEqual([id])
      expect(next.get(id)?.state).toBe('ended')
      expect(next.pendingRevocations()).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a registry starting over a pending record revokes the hosted device', async () => {
    const { world, provider } = await up()
    const { user, placed, vm } = await readyIn(world, provider)
    const file = path.join(world.dir, CLOUD_ORDERS_FILE)
    const held = JSON.parse(readFileSync(file, 'utf8')) as { pending?: unknown[] }
    writeFileSync(file, JSON.stringify({ ...held, pending: [{ orderId: placed.id, user: user.username, deviceId: vm.deviceId, to: 'failed', error: null, at: world.clock.now }] }))
    const again = world.reload()
    expect(again.accounts.get(user.username)?.devices.some((d) => d.id === vm.deviceId)).toBe(false)
    expect(again.cloud.orders.get(placed.id)?.state).toBe('failed')
    expect(again.cloud.orders.pendingRevocations()).toEqual([])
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

describe('a taken order its provider never settles (2026-12-20, order UJbDmbRE)', () => {
  async function joinedIn(world: CloudWorld, provider: Signed): Promise<{ user: Signed; placed: SandboxOrder; vm: Signed }> {
    const user = await world.host()
    const placed = await bodyOf<SandboxOrder>(await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token)))
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'starting' }, bearer(provider.token))).status).toBe(200)
    const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
    const vm = await world.joined(user, code.code)
    return { user, placed, vm }
  }

  it('is failed by the registry once its provider’s deadline and the margin are past, its device revoked and its user free to order', async () => {
    const { world, provider } = await up()
    const { user, placed, vm } = await joinedIn(world, provider)
    const taken = world.v2.cloud.orders.get(placed.id)?.startedAt ?? 0
    expect(world.v2.cloud.orders.get(placed.id)?.joinedAt).toBeGreaterThanOrEqual(taken)
    world.clock.now = taken + SETUP_LATE_MS - 1
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('joined')
    world.clock.now = taken + SETUP_LATE_MS
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('failed')
    expect(world.v2.cloud.orders.get(placed.id)?.error).toBe(SETUP_LATE)
    expect(hasDevice(world, user, vm.deviceId)).toBe(false)
    expect((await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))).status).toBe(201)
  })

  it('a ready order keeps when it was taken, joined and ready, and its boot’s step times, checked', async () => {
    const { world, provider } = await up()
    const { placed } = await joinedIn(world, provider)
    world.clock.now += 6_500
    const boot = { start: 900, join: 2_400, models: 1_800, workspace: 40, agent: 300, extra: 5, bad: -1 }
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'ready', boot: { ...boot, agent: 'x', workspace: 1e12 } }, bearer(provider.token))).status).toBe(200)
    const held = world.v2.cloud.orders.get(placed.id)
    expect(held?.readyAt).toBe(world.clock.now)
    expect((held?.readyAt ?? 0) - (held?.startedAt ?? 0)).toBeGreaterThanOrEqual(6_500)
    expect(held?.boot).toEqual({ start: 900, join: 2_400, models: 1_800 })
    // A ready order is the provider's to settle: the setup deadline no longer applies.
    world.clock.now += SETUP_LATE_MS
    world.v2.cloud.sweep()
    expect(stateOf(world, placed.id)).toBe('ready')
  })
})
