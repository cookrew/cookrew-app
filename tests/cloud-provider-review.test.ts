import { describe, expect, it } from 'vitest'
import { createProviderHost, FEED_MAX_BYTES, FEED_MAX_ORDERS, PROVIDER_WORDS } from '../src/main/cloud/provider-host'
import { memoryOrderLedger, type OrderLedger } from '../src/main/cloud/order-ledger'
import type { RegistryAnswer, RegistryInit } from '../src/main/cloud/registry-call'
import { createSandboxHost, SANDBOX_WORDS } from '../src/main/sandbox-host/host'
import { memoryLedger } from '../src/main/sandbox-host/ledger'
import type { SandboxHandle, SandboxListing, SandboxSdk } from '../src/main/sandbox-host/sdk'
import { CLOUD_BOOT_TEMPLATE_VERSION, TEMPLATE_VERSION_FILE } from '../src/shared/sandbox'
import { SANDBOX_LIFETIME_MS, type SandboxOrder } from '../src/shared/cloud'

/**
 * PROVIDER HOST MODE, REVIEWED (security review H1, M6, M7, M8): only this
 * registry's and this device's order microVMs are ever read or killed; a feed
 * it cannot read in full kills nothing; provisioning phases survive a restart;
 * a template too old for cloud boot runs no order.
 */

const REGISTRY = 'https://api.cookrew.dev'
const DEVICE = 'provider-device'

interface Box { id: string; metadata: Record<string, string>; files: Map<string, string>; killed: boolean }

function fakeSdk(options: { version?: string | null } = {}) {
  const boxes: Box[] = []
  const handle = (box: Box): SandboxHandle => ({
    sandboxId: box.id,
    writeFile: async (file, data) => void box.files.set(file, data),
    readSmall: async (file, maxBytes) => {
      if (file === TEMPLATE_VERSION_FILE) return options.version === undefined ? `${CLOUD_BOOT_TEMPLATE_VERSION}\n` : options.version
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
      const box: Box = { id: `isb-${boxes.length + 1}`, metadata: opts.metadata, files: new Map(), killed: false }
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
  const plant = (metadata: Record<string, string>): Box => {
    const box: Box = { id: `planted-${boxes.length + 1}`, metadata: { cookrew: 'device', name: 'x', ...metadata }, files: new Map(), killed: false }
    boxes.push(box)
    return box
  }
  return { sdk, boxes, plant }
}

const order = (id: string, over: Partial<SandboxOrder> = {}): SandboxOrder => ({ id, user: 'ann', provider: { account: 'cookrew-cloud', deviceId: DEVICE }, name: `Box ${id}`, firstTask: null, state: 'queued', deviceId: null, error: null, createdAt: 1, endsAt: 1 + SANDBOX_LIFETIME_MS, ...over })

function world(options: { feed: () => unknown[]; ledger?: OrderLedger; version?: string | null; sdk?: ReturnType<typeof fakeSdk> } ) {
  const box = options.sdk ?? fakeSdk({ version: options.version })
  const posts: string[] = []
  const inits: { path: string; init: RegistryInit }[] = []
  const registry = async (pathname: string, init: RegistryInit = {}): Promise<RegistryAnswer> => {
    inits.push({ path: pathname, init })
    if (pathname.startsWith('/v2/provider/orders?')) return { ok: true, status: 200, body: { orders: options.feed() } }
    posts.push(`${pathname} ${JSON.stringify(init.body ?? null)}`)
    if (pathname.endsWith('/join-code')) return { ok: true, status: 201, body: { code: 'CODE' } }
    return { ok: true, status: 200, body: {} }
  }
  const host = createSandboxHost({ ledger: memoryLedger(), readTimeoutMs: 50, connection: () => ({ apiKey: 'k' }), sdk: async () => box.sdk, registry: { mintSandboxJoinCode: async () => ({ ok: true, value: { code: 'OWN' } }), removeSandboxDevice: async () => ({ ok: true, value: undefined }), devices: async () => [] }, self: () => ({ deviceId: DEVICE, name: 'Solis-Core' }), routeDefault: () => null })
  const ledger = options.ledger ?? memoryOrderLedger()
  const p = createProviderHost({ registry, eligible: async () => true, vms: host.orders, ledger, account: () => 'cookrew-cloud', origin: () => REGISTRY, device: () => DEVICE, now: () => 10, sleep: async () => undefined })
  return { p, box, posts, inits, ledger, host }
}

describe('only this registry’s and this device’s microVMs (H1)', () => {
  it('tags each order microVM, and keeps the same in the ledger', async () => {
    const w = world({ feed: () => [order('ord-1')] })
    await w.p.round()
    expect(w.box.boxes[0].metadata).toMatchObject({ order: 'ord-1', registry: REGISTRY, provider: DEVICE })
    expect(w.ledger.get('ord-1')).toMatchObject({ sandboxId: 'isb-1', registry: REGISTRY, provider: DEVICE })
  })

  it('reconcile kills no microVM tagged for another registry or another device', async () => {
    const sdk = fakeSdk()
    const elsewhere = sdk.plant({ order: 'ord-x', registry: 'https://other.example', provider: DEVICE })
    const otherDevice = sdk.plant({ order: 'ord-y', registry: REGISTRY, provider: 'another-device' })
    const untagged = sdk.plant({ order: 'ord-z' })
    const ours = sdk.plant({ order: 'ord-gone', registry: REGISTRY, provider: DEVICE })
    const w = world({ feed: () => [], sdk })
    expect(await w.p.round()).toBe('ok')
    expect([elsewhere.killed, otherDevice.killed, untagged.killed, ours.killed]).toEqual([false, false, false, true])
  })

  it('an order of another provider device in the feed is never read, posted or killed', async () => {
    const sdk = fakeSdk()
    const theirs = sdk.plant({ order: 'ord-9', registry: REGISTRY, provider: 'another-device' })
    const w = world({ feed: () => [order('ord-9', { state: 'ending', provider: { account: 'cookrew-cloud', deviceId: 'another-device' } })], sdk })
    await w.p.round()
    expect(theirs.killed).toBe(false)
    expect(w.posts).toEqual([])
  })

  it('kill refuses a microVM whose tags do not match', async () => {
    const sdk = fakeSdk()
    const elsewhere = sdk.plant({ order: 'ord-x', registry: 'https://other.example', provider: DEVICE })
    const w = world({ feed: () => [], sdk })
    expect(await w.host.orders.kill(elsewhere.id, { registry: REGISTRY, provider: DEVICE, orderId: 'ord-x' })).toBe(false)
    expect(elsewhere.killed).toBe(false)
  })
})

describe('a feed it cannot read in full (H1, M8)', () => {
  it('one row that does not parse aborts the round: nothing is killed or started', async () => {
    const sdk = fakeSdk()
    const ours = sdk.plant({ order: 'ord-gone', registry: REGISTRY, provider: DEVICE })
    const w = world({ feed: () => [order('ord-1'), { id: 'broken' }], sdk })
    expect(await w.p.round()).toBe('failed')
    expect(ours.killed).toBe(false)
    expect(w.posts).toEqual([])
  })

  it('more orders than a provider ever has aborts the round', async () => {
    const w = world({ feed: () => Array.from({ length: FEED_MAX_ORDERS + 1 }, (_, i) => order(`ord-${i}`)) })
    expect(await w.p.round()).toBe('failed')
    expect(w.posts).toEqual([])
  })

  it('the feed is asked with a byte cap and a deadline of its wait and ten seconds', async () => {
    const w = world({ feed: () => [] })
    await w.p.round()
    const feed = w.inits.find((one) => one.path.startsWith('/v2/provider/orders?'))
    expect(feed?.path).toBe('/v2/provider/orders?wait=25')
    expect(feed?.init).toMatchObject({ maxBytes: FEED_MAX_BYTES, timeoutMs: 35_000 })
    expect(FEED_MAX_BYTES).toBe(1024 * 1024)
    expect(FEED_MAX_ORDERS).toBe(100)
  })
})

describe('provisioning that was interrupted (M6)', () => {
  it('each phase is kept as it is reached, ending booted', async () => {
    const phases: string[] = []
    const ledger = memoryOrderLedger()
    const watched: OrderLedger = { ...ledger, put: (id, rec) => {
      phases.push(rec.phase)
      ledger.put(id, rec)
    } }
    const w = world({ feed: () => [order('ord-1')], ledger: watched })
    await w.p.round()
    expect(phases).toEqual(['creating', 'created', 'code-written', 'booting', 'booted'])
  })

  it('after a restart, a microVM left at code-written or booting is killed and its order failed', async () => {
    for (const phase of ['code-written', 'booting', 'created'] as const) {
      const sdk = fakeSdk()
      const left = sdk.plant({ order: 'ord-1', registry: REGISTRY, provider: DEVICE })
      const ledger = memoryOrderLedger()
      ledger.put('ord-1', { sandboxId: left.id, deviceId: null, at: 1, registry: REGISTRY, provider: DEVICE, phase })
      const w = world({ feed: () => [order('ord-1', { state: 'starting' })], ledger, sdk })
      await w.p.round()
      expect(left.killed, phase).toBe(true)
      expect(w.posts, phase).toEqual([`/v2/provider/orders/ord-1/state ${JSON.stringify({ state: 'failed', error: PROVIDER_WORDS.restarted })}`])
    }
    expect(PROVIDER_WORDS.restarted).toBe('The server restarted while your sandbox was starting; order again.')
  })

  it('a create whose result is unknown is found by its order id and killed, or the order is failed and its slot free', async () => {
    const sdk = fakeSdk()
    const found = sdk.plant({ order: 'ord-1', registry: REGISTRY, provider: DEVICE })
    const ledger = memoryOrderLedger()
    ledger.put('ord-1', { sandboxId: null, deviceId: null, at: 1, registry: REGISTRY, provider: DEVICE, phase: 'creating' })
    ledger.put('ord-2', { sandboxId: null, deviceId: null, at: 1, registry: REGISTRY, provider: DEVICE, phase: 'creating' })
    const w = world({ feed: () => [order('ord-1', { state: 'starting' }), order('ord-2', { state: 'starting' })], ledger, sdk })
    await w.p.round()
    expect(found.killed).toBe(true)
    expect(w.posts.filter((post) => post.includes('"failed"'))).toHaveLength(2)
    expect(await w.host.orders.capacityLeft()).toBe(4)
  })
})

describe('the template (M7)', () => {
  it('a template too old for cloud boot runs no order: its microVM goes, no code is minted, the order fails', async () => {
    for (const version of [null, '1\n', 'junk']) {
      const w = world({ feed: () => [order('ord-1')], version })
      await w.p.round()
      expect(w.box.boxes[0].killed, String(version)).toBe(true)
      expect(w.posts.some((post) => post.includes('join-code')), String(version)).toBe(false)
      expect(w.posts.at(-1), String(version)).toBe(`/v2/provider/orders/ord-1/state ${JSON.stringify({ state: 'failed', error: SANDBOX_WORDS.templateOld })}`)
    }
  })
})
