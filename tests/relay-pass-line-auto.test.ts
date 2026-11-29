import { describe, expect, it } from 'vitest'
import { AUTO_LIST_EVERY_MS, AUTO_RETRY_MIN_MS, createAutoRelayPassLine } from '../src/main/relay-pass-line-auto'
import type { NodeListAnswer, RelayNodeEntry } from '../src/main/relay-pass-line-nodes'
import type { RelayPassLine, RelayPassLineStatus } from '../src/main/relay-pass-line'
import { manualTime, settle } from './support/relay-pass-line-kit'

/**
 * THE SECOND LINE WITH NO SETTING FILE: AT THE FIRST NODE THE REGISTRY LISTS.
 *
 * The node list is asked at start, on every refresh(), and every half hour;
 * the line is held at the first node by id; a node gone from the list ends its
 * line, and a registry that lists none (404) holds none. A failed ask keeps
 * what is held and asks again sooner. Each line is the ordinary single-node
 * line (relay-pass-line.ts), whose address still comes only with its passes.
 */

const HKG = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const TYO = { id: 'tyo-1', origin: 'https://relay-tyo.cookrew.dev' }
const ABC = { id: 'abc-1', origin: 'https://relay-abc.cookrew.dev' }

class FakeNodeLine implements RelayPassLine {
  starts = 0
  stops = 0
  refreshes = 0
  heldNow = false
  private listeners = new Set<() => void>()
  constructor(readonly node: string) {}
  start = (): void => void (this.starts += 1)
  stop = (): void => void (this.stops += 1)
  refresh = (): void => void (this.refreshes += 1)
  held = (): boolean => this.heldNow
  nodes = (): { id: string; origin: string }[] => (this.heldNow ? [{ id: this.node, origin: `https://${this.node}.example` }] : [])
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  status = (): RelayPassLineStatus => ({
    on: true,
    held: this.heldNow,
    node: this.node,
    name: null,
    origin: null,
    rotations: 0,
    renewals: 0,
    renewal: null,
    pass: { held: null, blockedForMs: 0, lastRefusal: null, asks: 0 }
  })
  /** The relay sent `ready`, or ended the line. */
  set(held: boolean): void {
    this.heldNow = held
    this.listeners.forEach((l) => l())
  }
}

const rig = (first: NodeListAnswer = { kind: 'nodes', nodes: [TYO, HKG] }) => {
  const time = manualTime(Date.parse('2026-11-29T10:00:00Z'))
  let next: NodeListAnswer = first
  let enabled = true
  let asks = 0
  let hold: ((answer: NodeListAnswer) => void) | null = null
  let held = false
  const lines: FakeNodeLine[] = []
  const logs: string[] = []
  const auto = createAutoRelayPassLine({
    list: () => {
      asks += 1
      if (held) return new Promise((resolve) => (hold = resolve))
      return Promise.resolve(next)
    },
    lineFor: (node) => {
      const line = new FakeNodeLine(node)
      lines.push(line)
      return line
    },
    enabled: () => enabled,
    now: time.now,
    schedule: time.schedule,
    log: (m) => logs.push(m)
  })
  return {
    auto,
    time,
    lines,
    logs,
    asks: () => asks,
    answer: (value: NodeListAnswer) => void (next = value),
    listing: (nodes: RelayNodeEntry[]) => void (next = { kind: 'nodes', nodes }),
    setEnabled: (on: boolean) => void (enabled = on),
    /** The next ask waits until release() answers it. */
    holdNext: () => void (held = true),
    release: (value: NodeListAnswer) => {
      held = false
      hold?.(value)
    },
    /** Move the clock and let the answers land. */
    run: async (ms: number) => {
      time.advance(ms)
      await settle()
    }
  }
}

describe('createAutoRelayPassLine', () => {
  it('asks once at start and holds a line at the first node by id', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    expect(r.asks()).toBe(1)
    expect(r.lines.map((l) => l.node)).toEqual(['hkg-1'])
    expect(r.lines[0].starts).toBe(1)
    expect(r.auto.status().node).toBe('hkg-1')
  })

  it('asks nothing and builds nothing before start, or while the account cannot hold a line', async () => {
    const r = rig()
    r.setEnabled(false)
    await settle()
    expect(r.asks()).toBe(0)
    r.auto.start()
    await r.run(60_000)
    expect(r.asks()).toBe(0)
    expect(r.lines).toHaveLength(0)
    // Signed in again: the next tick asks.
    r.setEnabled(true)
    await r.run(10_000)
    expect(r.asks()).toBe(1)
    expect(r.lines).toHaveLength(1)
  })

  it('asks again every half hour, not sooner', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    await r.run(AUTO_LIST_EVERY_MS - 10_000)
    expect(r.asks()).toBe(1)
    await r.run(20_000)
    expect(r.asks()).toBe(2)
    // The same first node: the line it holds is left alone.
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0].stops).toBe(0)
  })

  it('asks again on refresh(), and passes the refresh to its line', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    r.auto.refresh()
    await settle()
    expect(r.asks()).toBe(2)
    expect(r.lines[0].refreshes).toBe(1)
  })

  it('ends the line of a node gone from the list, and tells the card', async () => {
    const r = rig()
    let changes = 0
    r.auto.onChange(() => void (changes += 1))
    r.auto.start()
    await settle()
    r.lines[0].set(true)
    expect(changes).toBe(1)
    expect(r.auto.nodes()).toEqual([{ id: 'hkg-1', origin: 'https://hkg-1.example' }])
    r.listing([TYO])
    r.auto.refresh()
    await settle()
    expect(r.lines[0].stops).toBe(1)
    expect(r.lines.map((l) => l.node)).toEqual(['hkg-1', 'tyo-1'])
    expect(r.lines[1].starts).toBe(1)
    expect(changes).toBe(2)
    expect(r.auto.nodes()).toEqual([])
    // The ended line's own news is not passed on any more.
    r.lines[0].set(false)
    expect(changes).toBe(2)
    r.lines[1].set(true)
    expect(changes).toBe(3)
    expect(r.auto.nodes()).toEqual([{ id: 'tyo-1', origin: 'https://tyo-1.example' }])
  })

  it('moves to a node that now sorts first', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    r.listing([HKG, ABC])
    r.auto.refresh()
    await settle()
    expect(r.lines.map((l) => l.node)).toEqual(['hkg-1', 'abc-1'])
    expect(r.lines[0].stops).toBe(1)
  })

  it.each([
    ['an empty list', { kind: 'nodes', nodes: [] } as NodeListAnswer],
    ['a registry that lists none (404)', { kind: 'off' } as NodeListAnswer]
  ])('holds no line for %s, and asks again only after half an hour', async (_why, value) => {
    const r = rig(value)
    r.auto.start()
    await settle()
    expect(r.lines).toHaveLength(0)
    expect(r.auto.held()).toBe(false)
    expect(r.auto.nodes()).toEqual([])
    expect(r.auto.status()).toMatchObject({ on: false, held: false, node: null, origin: null })
    await r.run(AUTO_LIST_EVERY_MS - 10_000)
    expect(r.asks()).toBe(1)
    r.listing([HKG])
    await r.run(20_000)
    expect(r.asks()).toBe(2)
    expect(r.lines.map((l) => l.node)).toEqual(['hkg-1'])
  })

  it('ends a held line when the registry stops listing relays (404)', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    r.answer({ kind: 'off' })
    r.auto.refresh()
    await settle()
    expect(r.lines[0].stops).toBe(1)
    expect(r.auto.status().node).toBeNull()
  })

  it('keeps the line it holds when an ask fails, and asks again sooner, backing off', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    r.answer({ kind: 'failed', reason: 'TypeError' })
    r.auto.refresh()
    await settle()
    expect(r.lines[0].stops).toBe(0)
    expect(r.asks()).toBe(2)
    await r.run(AUTO_RETRY_MIN_MS + 5_000)
    expect(r.asks()).toBe(3)
    // Twice as long before the next.
    await r.run(AUTO_RETRY_MIN_MS + 5_000)
    expect(r.asks()).toBe(3)
    await r.run(AUTO_RETRY_MIN_MS)
    expect(r.asks()).toBe(4)
    r.listing([HKG])
    await r.run(4 * AUTO_RETRY_MIN_MS + 5_000)
    expect(r.asks()).toBe(5)
    // Back to the half-hour clock.
    await r.run(10 * AUTO_RETRY_MIN_MS)
    expect(r.asks()).toBe(5)
    expect(r.lines).toHaveLength(1)
  })

  it('asks once however many refreshes wait on the answer', async () => {
    const r = rig()
    r.holdNext()
    r.auto.start()
    r.auto.refresh()
    r.auto.refresh()
    await settle()
    expect(r.asks()).toBe(1)
    r.release({ kind: 'nodes', nodes: [HKG] })
    await settle()
    expect(r.lines).toHaveLength(1)
  })

  it('builds nothing from an answer that lands after stop(), and asks nothing more', async () => {
    const r = rig()
    r.holdNext()
    r.auto.start()
    await settle()
    r.auto.stop()
    r.release({ kind: 'nodes', nodes: [HKG] })
    await settle()
    expect(r.lines).toHaveLength(0)
    await r.run(2 * AUTO_LIST_EVERY_MS)
    expect(r.asks()).toBe(1)
    expect(r.time.pending()).toBe(0)
  })

  it('stops its line on stop(), and starts it again on start()', async () => {
    const r = rig()
    r.auto.start()
    await settle()
    r.auto.stop()
    expect(r.lines[0].stops).toBe(1)
    r.auto.start()
    await settle()
    expect(r.lines[0].starts).toBe(2)
  })
})
