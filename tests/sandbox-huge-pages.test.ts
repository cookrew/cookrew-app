import { describe, expect, it } from 'vitest'
import { memoryOrderLedger } from '../src/main/cloud/order-ledger'
import { createProviderHost } from '../src/main/cloud/provider-host'
import { createSandboxHost } from '../src/main/sandbox-host/host'
import { parseHugePages, vmsFree, vmsHeld, type HugePages } from '../src/main/sandbox-host/huge-pages'
import { memoryLedger } from '../src/main/sandbox-host/ledger'
import type { SandboxListing, SandboxSdk } from '../src/main/sandbox-host/sdk'

/**
 * THE HOST SELLS NO SLOT ITS HUGE PAGES CANNOT HOLD (sandbox-host/huge-pages.ts).
 * Found on the official host 2026-12-20: a pool of 4096 pages held three
 * microVMs, capacity said four, and the fourth died seconds after it started.
 */

const meminfo = (total: number, free: number, reserved = 0): string =>
  `MemTotal:       32309400 kB\nHugePages_Total:    ${total}\nHugePages_Free:     ${free}\nHugePages_Rsvd:       ${reserved}\nHugePages_Surp:        0\nHugepagesize:       2048 kB\n`

const pool = (total: number, free: number): HugePages => parseHugePages(meminfo(total, free)) as HugePages

function hostWith(running: number, pages: HugePages | null | undefined) {
  const list = async (): Promise<SandboxListing[]> => Array.from({ length: running }, (_, i) => ({ sandboxId: `isb-${i}`, metadata: { cookrew: 'device', order: `ord-${i}` }, startedAt: 1, endAt: 2 }))
  const sdk = { list, create: async () => { throw new Error('unused') }, connect: async () => { throw new Error('unused') } } as unknown as SandboxSdk
  return createSandboxHost({ ledger: memoryLedger(), connection: () => ({ apiKey: 'k' }), sdk: async () => sdk, registry: { mintSandboxJoinCode: async () => ({ ok: true, value: { code: 'C' } }), removeSandboxDevice: async () => ({ ok: true, value: undefined }), devices: async () => [] }, self: () => ({ deviceId: 'd', name: 'Host' }), routeDefault: () => null, ...(pages === undefined ? {} : { hugePages: async () => pages }) })
}

describe('the pool', () => {
  it('is read from meminfo in megabytes, what is promised taken off the free', () => {
    expect(parseHugePages(meminfo(6144, 4137, 41))).toEqual({ totalMb: 12288, freeMb: 8192 })
  })

  it('a machine with no pool says nothing', () => {
    expect(parseHugePages(meminfo(0, 0))).toBeNull()
    expect(parseHugePages('MemTotal: 1 kB\n')).toBeNull()
  })

  it('holds its microVMs beside one template build', () => {
    expect(vmsHeld(pool(4096, 4096))).toBe(2)
    expect(vmsHeld(pool(6144, 6144))).toBe(4)
    expect(vmsFree(pool(4096, 1086))).toBe(0)
    expect(vmsFree(pool(6144, 4137))).toBe(3)
  })
})

describe('a host with a pool', () => {
  it('offers what the pool holds, never more than the cap', async () => {
    expect(await hostWith(0, pool(4096, 4096)).orders.capacity()).toBe(2)
    expect(await hostWith(2, pool(6144, 4137)).orders.capacity()).toBe(4)
    expect(await hostWith(0, pool(16384, 16384)).orders.capacity()).toBe(4)
  })

  it('offers no more than what runs plus what is free: pages held by something else are not sold', async () => {
    expect(await hostWith(1, pool(6144, 1200)).orders.capacity()).toBe(2)
  })

  it('takes no order its free pages cannot hold, though the cap has room', async () => {
    expect(await hostWith(3, pool(4096, 1086)).orders.capacityLeft()).toBe(0)
    expect(await hostWith(2, pool(6144, 4137)).orders.capacityLeft()).toBe(2)
  })

  it('with no pool the cap stands alone', async () => {
    expect(await hostWith(1, null).orders.capacity()).toBe(4)
    expect(await hostWith(1, undefined).orders.capacityLeft()).toBe(3)
  })

  it('puts that capacity in its offer', async () => {
    const bodies: unknown[] = []
    const p = createProviderHost({ registry: async (_pathname, init) => {
      bodies.push(init?.body)
      return { ok: true, status: 200, body: init?.body }
    }, eligible: () => true, vms: hostWith(0, pool(4096, 4096)).orders, ledger: memoryOrderLedger(), account: () => 'cookrew-cloud', origin: () => 'https://api.cookrew.dev', device: () => 'provider-device', now: () => 1, sleep: async () => undefined })
    expect(await p.offer()).toBe('offered')
    expect(bodies[0]).toMatchObject({ sandboxes: { capacity: 2 } })
  })
})
