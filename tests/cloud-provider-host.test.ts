import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProviderHost, PROVIDER_WORDS, SETUP_FOR_MS, SILENT_FOR_MS, WATCH_FAST_FOR_MS } from '../src/main/cloud/provider-host'
import { fileOrderLedger, memoryOrderLedger, type OrderLedger } from '../src/main/cloud/order-ledger'
import type { RegistryAnswer } from '../src/main/cloud/registry-call'
import { createSandboxHost } from '../src/main/sandbox-host/host'
import { memoryLedger } from '../src/main/sandbox-host/ledger'
import type { SandboxHandle, SandboxListing, SandboxSdk } from '../src/main/sandbox-host/sdk'
import { MODELS_ORIGIN, OFFICIAL_MODELS, SANDBOX_CAPACITY, SANDBOX_LIFETIME_MS, type OrderState, type SandboxOrder } from '../src/shared/cloud'

/**
 * PROVIDER HOST MODE (main/cloud/provider-host.ts): the official server's loop
 * over the registry's provider routes, against a fake registry that keeps the
 * orders and allows only the contract's moves, and a real sandbox host over a
 * fake E2B. queued → starting → join code → microVM; joined + ready state →
 * ready; ending → killed → ended; a restart reconciles from the microVMs.
 */

interface Box { id: string; metadata: Record<string, string>; files: Map<string, string>; killed: boolean
  /** Crashed: still listed, connects, reads out nothing. */
  dead?: boolean
  timeoutMs?: number
}

function fakeSdk() {
  const boxes: Box[] = []
  const handle = (box: Box): SandboxHandle => ({
    sandboxId: box.id,
    writeFile: async (file, data) => void box.files.set(file, data),
    readSmall: async (file, maxBytes) => {
      if (box.dead) return null
      if (file === '/opt/cookrew-boot/version') return '2\n'
      const text = box.files.get(file) ?? null
      return text !== null && Buffer.byteLength(text) <= maxBytes ? text : null
    },
    run: async () => undefined,
    kill: async () => {
      box.killed = true
    }
  })
  const sdk: SandboxSdk = {
    create: async (_t, opts) => {
      const box: Box = { id: `isb-${boxes.length + 1}`, metadata: opts.metadata, files: new Map(), killed: false, timeoutMs: opts.timeoutMs }
      boxes.push(box)
      return handle(box)
    },
    connect: async (id) => {
      const box = boxes.find((b) => b.id === id && !b.killed)
      if (!box) throw new Error('gone')
      return handle(box)
    },
    list: async (metadata): Promise<SandboxListing[]> =>
      boxes.filter((b) => !b.killed && Object.entries(metadata).every(([k, v]) => b.metadata[k] === v)).map((b) => ({ sandboxId: b.id, metadata: b.metadata, startedAt: 1, endAt: 2 }))
  }
  const setState = (id: string, state: unknown): void => void boxes.find((b) => b.id === id)?.files.set('/home/user/.cookrew-boot/state.json', JSON.stringify(state))
  return { sdk, boxes, setState }
}

const MOVES: Record<string, readonly OrderState[]> = { starting: ['queued'], ready: ['joined'], failed: ['queued', 'starting', 'joined', 'ready', 'ending'], ended: ['ending'] }

function fakeRegistry(clock: { at: number }, options: { refuse?: number } = {}) {
  const orders = new Map<string, SandboxOrder>()
  const calls: string[] = []
  const codes = new Set<string>()
  const add = (id: string, over: Partial<SandboxOrder> = {}): void =>
    void orders.set(id, { id, user: 'ann', provider: { account: 'cookrew-cloud', deviceId: 'provider-device' }, name: `Box ${id}`, firstTask: 'Say hello', state: 'queued', deviceId: null, error: null, createdAt: clock.at, endsAt: clock.at + SANDBOX_LIFETIME_MS, ...over })
  const set = (id: string, over: Partial<SandboxOrder>): void => {
    const held = orders.get(id)
    if (held) orders.set(id, { ...held, ...over })
  }
  const registry = async (pathname: string, init: { method?: string; body?: unknown } = {}): Promise<RegistryAnswer> => {
    const method = init.method ?? 'GET'
    calls.push(`${method} ${pathname}${init.body !== undefined && method !== 'PUT' ? ` ${JSON.stringify(init.body)}` : ''}`)
    if (options.refuse) return { ok: true, status: options.refuse, body: { error: 'not_provider' } }
    if (method === 'PUT' && pathname === '/v2/provider/offer') return { ok: true, status: 200, body: init.body }
    if (method === 'GET' && pathname.startsWith('/v2/provider/orders')) return { ok: true, status: 200, body: { orders: [...orders.values()].filter((o) => o.state !== 'ended' && o.state !== 'failed') } }
    const state = pathname.match(/^\/v2\/provider\/orders\/([^/]+)\/state$/)
    if (state) {
      const order = orders.get(state[1])
      const next = (init.body as { state: OrderState; error?: string }).state
      if (!order || !MOVES[next]?.includes(order.state)) return { ok: true, status: 409, body: { error: 'bad_move' } }
      set(order.id, { state: next, error: (init.body as { error?: string }).error ?? null })
      return { ok: true, status: 200, body: orders.get(order.id) }
    }
    const code = pathname.match(/^\/v2\/provider\/orders\/([^/]+)\/join-code$/)
    if (code) {
      const order = orders.get(code[1])
      if (!order || order.state !== 'starting') return { ok: true, status: 409, body: { error: 'bad_state' } }
      if (codes.has(order.id)) return { ok: true, status: 409, body: { error: 'already' } }
      codes.add(order.id)
      return { ok: true, status: 201, body: { code: `CODE-FOR-${order.user}`, expiresAt: 9 } }
    }
    return { ok: true, status: 404, body: { error: 'not_found' } }
  }
  return { registry, orders, calls, add, set }
}

function provider(options: { ledger?: OrderLedger; refuse?: number; sdk?: ReturnType<typeof fakeSdk>; reg?: ReturnType<typeof fakeRegistry>; clock?: { at: number } } = {}) {
  const clock = options.clock ?? { at: 1_000_000 }
  const box = options.sdk ?? fakeSdk()
  const reg = options.reg ?? fakeRegistry(clock, { refuse: options.refuse })
  const host = createSandboxHost({ ledger: memoryLedger(), readTimeoutMs: 50, connection: () => ({ apiKey: 'e2b_k' }), sdk: async () => box.sdk, registry: { mintSandboxJoinCode: async () => ({ ok: true, value: { code: 'OWN' } }), removeSandboxDevice: async () => ({ ok: true, value: undefined }), devices: async () => [] }, self: () => ({ deviceId: 'provider-device', name: 'Solis-Core' }), routeDefault: () => null })
  const ledger = options.ledger ?? memoryOrderLedger()
  const p = createProviderHost({ registry: reg.registry, eligible: () => true, vms: host.orders, ledger, account: () => 'cookrew-cloud', origin: () => 'https://api.cookrew.dev', device: () => 'provider-device', now: () => clock.at, sleep: async () => undefined })
  return { p, host, box, reg, ledger, clock }
}

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('offer', () => {
  it('puts the official offer: sandboxes at capacity for a day, and the official models', async () => {
    const { p, reg } = provider()
    const bodies: unknown[] = []
    const seen = reg.registry
    const spy = createProviderHost({ registry: async (pathname, init) => {
      bodies.push(init?.body)
      return seen(pathname, init)
    }, eligible: () => true, vms: provider().host.orders, ledger: memoryOrderLedger(), account: () => 'cookrew-cloud', origin: () => 'https://api.cookrew.dev', device: () => 'provider-device', now: () => 1, sleep: async () => undefined })
    expect(await spy.offer()).toBe('offered')
    expect(bodies[0]).toEqual({ sandboxes: { capacity: SANDBOX_CAPACITY, lifetimeMs: SANDBOX_LIFETIME_MS }, models: { origin: MODELS_ORIGIN, models: OFFICIAL_MODELS } })
    expect(await p.offer()).toBe('offered')
  })

  it('a registry that names this machine no provider is refused, not retried as a failure', async () => {
    expect(await provider({ refuse: 403 }).p.offer()).toBe('refused')
    expect(await provider({ refuse: 403 }).p.round()).toBe('refused')
  })
})

describe('a queued order', () => {
  it('starting, then a microVM for the ordering user with the order’s own code, then ready once it says so', async () => {
    const { p, reg, box } = provider()
    reg.add('ord-1')
    expect(await p.round()).toBe('ok')
    expect(reg.calls).toEqual(['GET /v2/provider/orders?wait=25', 'POST /v2/provider/orders/ord-1/state {"state":"starting"}', 'POST /v2/provider/orders/ord-1/join-code {}'])
    expect(box.boxes).toHaveLength(1)
    expect(box.boxes[0].metadata).toMatchObject({ order: 'ord-1', user: 'ann' })
    expect(box.boxes[0].files.get('/home/user/.cookrew-boot/join-code')).toBe('CODE-FOR-ann\n')
    expect(JSON.parse(box.boxes[0].files.get('/home/user/.cookrew-boot/boot.json') ?? '').cloud).toEqual({ orderId: 'ord-1', account: 'cookrew-cloud' })
    // The registry saw the code redeemed: joined, with the user's device.
    reg.set('ord-1', { state: 'joined', deviceId: 'dev-ann' })
    reg.calls.length = 0
    expect(await p.round()).toBe('ok')
    expect(reg.calls).toEqual(['GET /v2/provider/orders?wait=1'])
    // Its boot's step times go with the ready, for the registry to count.
    box.setState('isb-1', { step: 'ready', deviceId: 'dev-ann', at: 5, took: { join: 2400, models: 1800 } })
    reg.calls.length = 0
    await p.round()
    expect(reg.calls).toEqual(['GET /v2/provider/orders?wait=1', 'POST /v2/provider/orders/ord-1/state {"state":"ready","boot":{"join":2400,"models":1800}}'])
    expect(reg.orders.get('ord-1')?.state).toBe('ready')
  })

  it('watches an order fast for its first minute only: one that never gets ready cannot spend the hour’s calls', async () => {
    const { p, reg, clock } = provider()
    reg.add('ord-1')
    await p.round()
    reg.set('ord-1', { state: 'joined', deviceId: 'dev-ann' })
    reg.calls.length = 0
    await p.round()
    expect(reg.calls).toEqual(['GET /v2/provider/orders?wait=1'])
    clock.at += WATCH_FAST_FOR_MS
    // This round still asks at the pace the last one set; it sees the order is past its first minute.
    await p.round()
    reg.calls.length = 0
    await p.round()
    expect(reg.calls).toEqual(['GET /v2/provider/orders?wait=5'])
  })

  it('a sandbox that crashed as it started is failed once it has answered nothing for a while, and killed', async () => {
    const { p, reg, box, clock } = provider()
    reg.add('ord-1')
    await p.round()
    box.boxes[0].dead = true
    await p.round()
    clock.at += SILENT_FOR_MS
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'starting' })
    clock.at += 1
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'failed', error: PROVIDER_WORDS.silent })
    expect(box.boxes[0].killed).toBe(true)
  })

  it('a sandbox that answers again is watched on: its silence starts over', async () => {
    const { p, reg, box, clock } = provider()
    reg.add('ord-1')
    await p.round()
    // Two silences that together pass SILENT_FOR_MS, still inside the setup deadline (50 s).
    const half = (SILENT_FOR_MS + SETUP_FOR_MS) / 4
    box.boxes[0].dead = true
    await p.round()
    clock.at += half
    box.boxes[0].dead = false
    await p.round()
    box.boxes[0].dead = true
    clock.at += half
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'starting' })
    expect(box.boxes[0].killed).toBe(false)
  })

  it('a sandbox whose boot failed: failed with its own words, and killed', async () => {
    const { p, reg, box } = provider()
    reg.add('ord-1')
    await p.round()
    box.setState('isb-1', { step: 'failed', error: 'The sandbox could not join your account: code spent.', at: 5 })
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'failed', error: 'The sandbox could not join your account: code spent.' })
    expect(box.boxes[0].killed).toBe(true)
  })

  it('one that never finishes setting up fails after a while, and is killed', async () => {
    const { p, reg, box, clock } = provider()
    reg.add('ord-1')
    await p.round()
    clock.at += SETUP_FOR_MS + 1
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'failed', error: PROVIDER_WORDS.slow })
    expect(box.boxes[0].killed).toBe(true)
  })

  // Found end to end 2026-11-29: E2B refuses a timeout over 24 hours ("Timeout cannot be greater than 24 hours"),
  // and the lifetime plus the end grace asked for 24 h 10 min, so every order failed at once.
  it('never asks E2B for more than the sandbox lifetime, grace included', async () => {
    const { p, reg, box, clock } = provider()
    reg.add('ord-1', { endsAt: clock.at + SANDBOX_LIFETIME_MS })
    await p.round()
    expect(box.boxes).toHaveLength(1)
    expect(box.boxes[0].timeoutMs).toBeLessThanOrEqual(SANDBOX_LIFETIME_MS)
    expect(box.boxes[0].timeoutMs).toBeGreaterThanOrEqual(SANDBOX_LIFETIME_MS - 60_000)
  })

  it('waits, queued, while the host is full, and never moves it to starting', async () => {
    const { p, reg, host } = provider()
    for (let i = 0; i < SANDBOX_CAPACITY; i += 1) expect((await host.create({})).ok).toBe(true)
    reg.add('ord-1')
    await p.round()
    expect(reg.orders.get('ord-1')?.state).toBe('queued')
    expect(reg.calls.filter((c) => c.includes('/state'))).toEqual([])
  })

  it('takes queued orders only while there is room', async () => {
    const { p, reg, box, host } = provider()
    for (let i = 0; i < SANDBOX_CAPACITY - 1; i += 1) await host.create({})
    reg.add('ord-1')
    reg.add('ord-2')
    await p.round()
    expect(box.boxes.filter((b) => b.metadata.order)).toHaveLength(1)
    expect([reg.orders.get('ord-1')?.state, reg.orders.get('ord-2')?.state]).toEqual(['starting', 'queued'])
  })
})

describe('ending', () => {
  it('an ending order’s microVM is killed, then the order is ended', async () => {
    const { p, reg, box } = provider()
    reg.add('ord-1')
    await p.round()
    reg.set('ord-1', { state: 'ending', deviceId: 'dev-ann' })
    await p.round()
    expect(box.boxes[0].killed).toBe(true)
    expect(reg.orders.get('ord-1')?.state).toBe('ended')
  })

  it('a ready order past its end is killed at once, and ended once the registry says ending', async () => {
    const { p, reg, box, clock } = provider()
    reg.add('ord-1')
    await p.round()
    reg.set('ord-1', { state: 'ready', deviceId: 'dev-ann' })
    clock.at = (reg.orders.get('ord-1')?.endsAt ?? 0) + 1
    await p.round()
    expect(box.boxes[0].killed).toBe(true)
    reg.set('ord-1', { state: 'ending' })
    await p.round()
    expect(reg.orders.get('ord-1')?.state).toBe('ended')
  })

  it('a ready order whose microVM is gone is failed with a sentence', async () => {
    const { p, reg, box } = provider()
    reg.add('ord-1')
    await p.round()
    reg.set('ord-1', { state: 'ready', deviceId: 'dev-ann' })
    box.boxes[0].killed = true
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'failed', error: PROVIDER_WORDS.stopped })
  })
})

describe('after a restart', () => {
  it('a microVM with no live order is killed; one whose order lives is watched on from its metadata', async () => {
    const clock = { at: 1_000_000 }
    const sdk = fakeSdk()
    const reg = fakeRegistry(clock)
    const first = provider({ sdk, reg, clock })
    reg.add('ord-1')
    reg.add('ord-2')
    await first.p.round()
    expect(sdk.boxes.map((b) => b.metadata.order)).toEqual(['ord-1', 'ord-2'])
    // The app restarts with no memory of either; ord-2 ended while it was down.
    reg.set('ord-1', { state: 'joined', deviceId: 'dev-ann' })
    reg.set('ord-2', { state: 'ended' })
    sdk.setState('isb-1', { step: 'ready', deviceId: 'dev-ann', at: 5 })
    const second = provider({ sdk, reg, clock })
    await second.p.round()
    expect(sdk.boxes.map((b) => b.killed)).toEqual([false, true])
    expect(reg.orders.get('ord-1')?.state).toBe('ready')
    expect(second.ledger.get('ord-1')).toMatchObject({ sandboxId: 'isb-1', deviceId: 'dev-ann' })
  })

  it('an order left starting with no microVM is failed: its one code is spent', async () => {
    const { p, reg } = provider()
    reg.add('ord-1', { state: 'starting' })
    await p.round()
    expect(reg.orders.get('ord-1')).toMatchObject({ state: 'failed', error: PROVIDER_WORDS.restarted })
  })

  it('E2B not answering: nothing is failed or killed on its account', async () => {
    const clock = { at: 1 }
    const reg = fakeRegistry(clock)
    reg.add('ord-1', { state: 'ready', deviceId: 'd' })
    const p = createProviderHost({ registry: reg.registry, eligible: () => true, vms: { capacityLeft: async () => null, capacity: async () => 4, list: async () => null, launch: async () => ({ ok: false, why: 'x' }), state: async () => null, kill: async () => false }, ledger: memoryOrderLedger(), account: () => 'cookrew-cloud', origin: () => 'https://api.cookrew.dev', device: () => 'provider-device', now: () => clock.at, sleep: async () => undefined })
    expect(await p.round()).toBe('failed')
    expect(reg.orders.get('ord-1')?.state).toBe('ready')
  })
})

describe('fileOrderLedger', () => {
  it('keeps sandbox and device per order on disk, private, across a restart', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cloud-orders-'))
    const file = path.join(dir, 'cloud-orders.json')
    const one = fileOrderLedger(file)
    one.put('ord-1', { sandboxId: 'isb-1', deviceId: null, at: 5, registry: 'r', provider: 'p', phase: 'booted' })
    one.put('ord-1', { sandboxId: 'isb-1', deviceId: 'dev-ann', at: 5, registry: 'r', provider: 'p', phase: 'booted' })
    one.put('ord-2', { sandboxId: null, deviceId: null, at: 6, registry: 'r', provider: 'p', phase: 'creating' })
    one.forget('ord-2')
    expect(fileOrderLedger(file).all()).toEqual({ 'ord-1': { sandboxId: 'isb-1', deviceId: 'dev-ann', at: 5, registry: 'r', provider: 'p', phase: 'booted' } })
    // Windows has no POSIX modes: the private-mode claim is POSIX's to keep (0.7.x CI).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8')).not.toContain('CODE')
  })
})
