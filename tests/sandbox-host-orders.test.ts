import { describe, expect, it } from 'vitest'
import { createSandboxHost, SANDBOX_CAP, SANDBOX_WORDS, type SandboxRegistry } from '../src/main/sandbox-host/host'
import { memoryLedger } from '../src/main/sandbox-host/ledger'
import type { SandboxHandle, SandboxListing, SandboxSdk } from '../src/main/sandbox-host/sdk'
import { SANDBOX_CAPACITY } from '../src/shared/cloud'

/**
 * A HOST'S MICROVMS FOR COOKREW CLOUD ORDERS (sandbox-host/host.ts · orders):
 * the same boot as an own sandbox, with the join code from the order's source
 * (the registry mints it for the ORDERING user's account) and a boot file that
 * names the order. Order VMs share the cap with own sandboxes, and never show
 * in the owner's own list or take an own Remove.
 */

interface Box { id: string; metadata: Record<string, string>; files: Map<string, string>; killed: boolean; timeoutMs: number }

function fakeSdk(options: { failCreate?: boolean } = {}) {
  const boxes: Box[] = []
  const handle = (box: Box): SandboxHandle => ({
    sandboxId: box.id,
    writeFile: async (file, data) => void box.files.set(file, data),
    readSmall: async (file, maxBytes) => {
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
    create: async (_template, opts) => {
      if (options.failCreate) throw new Error('no room')
      const box: Box = { id: `isb-${boxes.length + 1}`, metadata: opts.metadata, files: new Map(), killed: false, timeoutMs: opts.timeoutMs }
      boxes.push(box)
      return handle(box)
    },
    connect: async (id) => {
      const box = boxes.find((one) => one.id === id && !one.killed)
      if (!box) throw new Error('gone')
      return handle(box)
    },
    list: async (metadata): Promise<SandboxListing[]> =>
      boxes.filter((b) => !b.killed && Object.entries(metadata).every(([k, v]) => b.metadata[k] === v)).map((b) => ({ sandboxId: b.id, metadata: b.metadata, startedAt: 1, endAt: 2 }))
  }
  return { sdk, boxes }
}

const registry: SandboxRegistry = {
  mintSandboxJoinCode: async () => ({ ok: true, value: { code: 'OWN-CODE' } }),
  removeSandboxDevice: async () => ({ ok: true, value: undefined }),
  devices: async () => []
}

function hostOver(sdk: SandboxSdk) {
  return createSandboxHost({
    ledger: memoryLedger(),
    readTimeoutMs: 50,
    connection: () => ({ apiKey: 'e2b_test' }),
    sdk: async () => sdk,
    registry,
    self: () => ({ deviceId: 'provider-device', name: 'Solis-Core' }),
    routeDefault: () => 'claude/claude-sonnet-5-5'
  })
}

const ORDER = { orderId: 'ord-1', user: 'ann', name: 'Ann’s box', firstTask: 'Fix the tests', account: 'cookrew-cloud', registry: 'https://api.cookrew.dev', timeoutMs: 3_600_000 }
const TAGS = { registry: 'https://api.cookrew.dev', provider: 'provider-device', orderId: 'ord-1' }

describe('host.orders · launch', () => {
  it('boots a microVM for the order, the code from the order’s source, the boot file naming the order', async () => {
    const { sdk, boxes } = fakeSdk()
    const host = hostOver(sdk)
    const codes: string[] = []
    const made = await host.orders.launch(ORDER, async () => {
      codes.push('asked')
      return { ok: true, code: 'ORDER-CODE' }
    })
    expect(made).toEqual({ ok: true, value: { sandboxId: 'isb-1', name: 'Ann’s box' } })
    expect(codes).toEqual(['asked'])
    const box = boxes[0]
    expect(box.metadata).toEqual({ cookrew: 'device', name: 'Ann’s box', order: 'ord-1', user: 'ann', registry: 'https://api.cookrew.dev', provider: 'provider-device' })
    expect(box.timeoutMs).toBe(3_600_000)
    expect(box.files.get('/home/user/.cookrew-boot/join-code')).toBe('ORDER-CODE\n')
    expect(JSON.parse(box.files.get('/home/user/.cookrew-boot/boot.json') ?? '')).toEqual({
      name: 'Ann’s box',
      host: { deviceId: 'provider-device', name: 'Solis-Core' },
      workspace: { name: 'main', dir: '/home/user/work/main' },
      agent: { preset: 'Claude Code', name: 'Claude', firstTask: 'Fix the tests' },
      cloud: { orderId: 'ord-1', account: 'cookrew-cloud' }
    })
  })

  it('a refused code kills the microVM, and says the source’s words', async () => {
    const { sdk, boxes } = fakeSdk()
    const made = await hostOver(sdk).orders.launch(ORDER, async () => ({ ok: false, why: 'already minted' }))
    expect(made).toEqual({ ok: false, why: SANDBOX_WORDS.noCode('already minted') })
    expect(boxes[0].killed).toBe(true)
  })

  it('shares the cap with own sandboxes', async () => {
    expect(SANDBOX_CAP).toBe(SANDBOX_CAPACITY)
    const { sdk } = fakeSdk()
    const host = hostOver(sdk)
    for (let i = 0; i < SANDBOX_CAP - 1; i += 1) expect((await host.create({})).ok).toBe(true)
    expect(await host.orders.capacityLeft()).toBe(1)
    expect((await host.orders.launch(ORDER, async () => ({ ok: true, code: 'C' }))).ok).toBe(true)
    expect(await host.orders.capacityLeft()).toBe(0)
    expect(await host.orders.launch({ ...ORDER, orderId: 'ord-2' }, async () => ({ ok: true, code: 'C' }))).toEqual({ ok: false, why: SANDBOX_WORDS.cap(SANDBOX_CAP) })
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.cap(SANDBOX_CAP) })
  })
})

describe('host.orders · list, state, kill', () => {
  it('lists order microVMs only, and the own list leaves them out', async () => {
    const { sdk, boxes } = fakeSdk()
    const host = hostOver(sdk)
    await host.create({ name: 'Mine' })
    await host.orders.launch(ORDER, async () => ({ ok: true, code: 'C' }))
    expect(await host.orders.list()).toEqual([{ sandboxId: 'isb-2', orderId: 'ord-1', user: 'ann', registry: 'https://api.cookrew.dev', provider: 'provider-device' }])
    const own = await host.list()
    expect(own.ok && own.value.map((row) => row.sandboxId)).toEqual(['isb-1'])
    expect(await host.destroy('isb-2')).toEqual({ ok: false, why: SANDBOX_WORDS.notOurs })
    expect(boxes[1].killed).toBe(false)
  })

  it('reads an order microVM’s state through the hardened read', async () => {
    const { sdk, boxes } = fakeSdk()
    const host = hostOver(sdk)
    await host.orders.launch(ORDER, async () => ({ ok: true, code: 'C' }))
    expect(await host.orders.state('isb-1')).toBeNull()
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', JSON.stringify({ step: 'ready', deviceId: 'dev-ann', at: 5 }))
    expect(await host.orders.state('isb-1')).toEqual({ step: 'ready', deviceId: 'dev-ann', at: 5 })
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', 'x'.repeat(5000))
    expect(await host.orders.state('isb-1')).toBeNull()
  })

  it('kills an order microVM, and no microVM that is not an order’s', async () => {
    const { sdk, boxes } = fakeSdk()
    const host = hostOver(sdk)
    await host.create({ name: 'Mine' })
    await host.orders.launch(ORDER, async () => ({ ok: true, code: 'C' }))
    expect(await host.orders.kill('isb-1', TAGS)).toBe(false)
    expect(boxes[0].killed).toBe(false)
    expect(await host.orders.kill('isb-2', TAGS)).toBe(true)
    expect(boxes[1].killed).toBe(true)
    expect(await host.orders.kill('../x', TAGS)).toBe(false)
  })

  it('is no host without E2B', async () => {
    const host = createSandboxHost({ ledger: memoryLedger(), connection: () => null, sdk: async () => fakeSdk().sdk, registry, self: () => null, routeDefault: () => null })
    expect(await host.orders.list()).toBeNull()
    expect(await host.orders.capacityLeft()).toBeNull()
    expect(await host.orders.launch(ORDER, async () => ({ ok: true, code: 'C' }))).toEqual({ ok: false, why: SANDBOX_WORDS.notHost })
  })
})
