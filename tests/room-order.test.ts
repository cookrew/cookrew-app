import { describe, expect, it } from 'vitest'
import { createRoomOrders, nameFitsACommand, offerFor } from '../src/main/room-order'
import type { CloudSandboxes } from '../src/main/cloud/sandboxes'
import type { ProviderOffer, SandboxOrder } from '../src/shared/cloud'
import type { CliRequest } from '../src/shared/model'

const offer = (over: Partial<ProviderOffer> = {}): ProviderOffer => ({
  account: 'cloud', deviceId: 'd-official', name: 'Cookrew Cloud', official: true, online: true,
  sandboxes: { capacity: 4, free: 2, lifetimeMs: 24 * 3_600_000 }, models: null, ...over,
})
const order = (over: Partial<SandboxOrder> = {}): SandboxOrder => ({
  id: 'o1', user: 'ann', provider: { account: 'cloud', deviceId: 'd-official' }, name: 'Sandbox 1', firstTask: null,
  state: 'starting', deviceId: null, error: null, createdAt: 0, endsAt: 24 * 3_600_000, ...over,
})
const ask = (args: string[], flags: Record<string, string | boolean> = {}): CliRequest => ({ id: 'r', terminalId: 't1', cmd: 'room', args, flags })

function world(start: { orders?: SandboxOrder[]; offers?: ProviderOffer[]; inSandbox?: boolean; refuse?: string } = {}) {
  const orders = [...(start.orders ?? [])]
  const asked: unknown[] = []
  let clock = 1_000
  const sandboxes: CloudSandboxes = {
    providers: async () => ({ ok: true, value: start.offers ?? [offer()] }),
    orders: async () => ({ ok: true, value: orders }),
    order: async (input) => {
      asked.push(input)
      if (start.refuse) return { ok: false, why: start.refuse }
      const made = order({ id: `o${orders.length + 1}`, name: `Sandbox ${orders.length + 1}`, firstTask: (input as { firstTask?: string }).firstTask ?? null })
      orders.push(made)
      return { ok: true, value: made }
    },
    end: async () => ({ ok: true, value: null }),
  }
  const rooms = createRoomOrders({ sandboxes, inSandbox: () => start.inSandbox === true, now: () => clock })
  return { rooms, asked, orders, tick: (ms: number) => { clock += ms } }
}

describe('an agent starts a shared room for its person', () => {
  it('orders one free sandbox with the task its agent starts on, and invites nobody', async () => {
    const { rooms, asked } = world()
    const said = await rooms.cmd(ask(['new'], { prompt: 'host a dice table' }), { cardId: 'a1' })
    expect(asked).toEqual([{ provider: 'd-official', firstTask: 'host a dice table' }])
    expect(said).toContain('Started Sandbox 1')
    expect(said).toContain('You cannot add anybody')
  })

  it('starts no second room while one is up, whoever asks', async () => {
    const { rooms, asked } = world({ orders: [order({ state: 'ready' })] })
    const said = await rooms.cmd(ask(['new'], { prompt: 'again' }), { cardId: 'a2' })
    expect(asked).toEqual([])
    expect(said).toContain('A room is already up: Sandbox 1 (ready)')
  })

  it('takes one try on the machine in ten minutes, whoever asks, even after its room ended', async () => {
    const { rooms, orders, asked, tick } = world()
    await rooms.cmd(ask(['new']), { cardId: 'a1' })
    orders[0] = { ...orders[0], state: 'ended' }
    await expect(rooms.cmd(ask(['new']), { cardId: 'a2' })).rejects.toThrow('a few minutes ago')
    await expect(rooms.cmd(ask(['new']), { cardId: null })).rejects.toThrow('a few minutes ago')
    tick(10 * 60_000)
    await rooms.cmd(ask(['new']), { cardId: 'a1' })
    expect(asked).toHaveLength(2)
  })

  it('counts a try the registry refused, and asks for nothing while a room is closing', async () => {
    const closing = world({ orders: [order({ state: 'ending' })] })
    await expect(closing.rooms.cmd(ask(['new']), { cardId: 'a1' })).rejects.toThrow('is closing')
    expect(closing.asked).toEqual([])
    const refused = world({ refuse: 'one sandbox at a time' })
    await expect(refused.rooms.cmd(ask(['new']), { cardId: 'a1' })).rejects.toThrow('one sandbox at a time')
    await expect(refused.rooms.cmd(ask(['new']), { cardId: 'a2' })).rejects.toThrow('a few minutes ago')
    expect(refused.asked).toHaveLength(1)
  })

  it('takes no name or task a command line cannot carry, and puts no such name in one', async () => {
    for (const name of ['x$(id)', 'a"b', '`id`', 'here', 'Auto']) {
      const { rooms, asked } = world()
      await expect(rooms.cmd(ask(['new', name]), { cardId: 'a1' })).rejects.toThrow('name is letters')
      expect(asked).toEqual([])
    }
    await expect(world().rooms.cmd(ask(['new'], { prompt: '' }), { cardId: 'a1' })).rejects.toThrow('usage')
    await expect(world().rooms.cmd(ask(['new'], { prompt: 'x'.repeat(2001) }), { cardId: 'a1' })).rejects.toThrow('over 2000')
    const said = await world({ orders: [order({ state: 'ready', name: 'x$(id)' })] }).rooms.cmd(ask(['new']), { cardId: 'a1' })
    expect(said).not.toContain('--on')
    expect(nameFitsACommand('牌桌 1')).toBe(true)
  })

  it('is refused in a sandbox, and when nothing free is offered', async () => {
    await expect(world({ inSandbox: true }).rooms.cmd(ask(['new']), { cardId: 'a1' })).rejects.toThrow('shared room already')
    const none = world({ offers: [offer({ sandboxes: { capacity: 4, free: 0, lifetimeMs: 1 } }), offer({ online: false })] })
    await expect(none.rooms.cmd(ask(['new']), { cardId: 'a1' })).rejects.toThrow('No free cloud sandbox')
    expect(none.asked).toEqual([])
  })

  it('lists the room that is up, and prefers the official offer', async () => {
    expect(await world({ orders: [order({ state: 'ready' }), order({ id: 'o0', state: 'ended' })] }).rooms.cmd(ask([]), { cardId: null })).toMatch(/^Sandbox 1: ready, removed in 24 h$/)
    expect(await world().rooms.cmd(ask(['list']), { cardId: null })).toContain('No shared room is up')
    expect(offerFor([offer({ official: false, deviceId: 'other' }), offer()])?.deviceId).toBe('d-official')
    await expect(world().rooms.cmd(ask(['invite', 'bob']), { cardId: 'a1' })).rejects.toThrow('usage')
  })
})
