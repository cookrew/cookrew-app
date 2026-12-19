import { describe, expect, it, vi } from 'vitest'
import { CableSignalBus } from '../src/main/cable-signal'
import { browserVerbKind, isCableSignal, noteVerbKind, type CableSignal } from '../src/shared/cable-signal'

/**
 * SIGNALS ON THE CABLES, AS ARITHMETIC.
 *
 * When agent A asks agent B the cable between them carries a pulse from A to
 * B; when B answers, from B to A. What a signal is, which verbs make one, and
 * the bus in main that hands them on are pure and checked here without a DOM.
 */

const NOW = 1_790_000_000_000
const sig = (from: string, to: string, kind: CableSignal['kind'] = 'ask', at = NOW): CableSignal => ({ from, to, kind, at })

describe('what a signal is', () => {
  it('is a sender, a receiver, a kind and a stamp — and nothing else is one', () => {
    expect(isCableSignal(sig('a', 'b'))).toBe(true)
    expect(isCableSignal(sig('a', 'b', 'answer'))).toBe(true)
    expect(isCableSignal({ ...sig('a', 'b'), kind: 'token' })).toBe(false)
    expect(isCableSignal({ ...sig('a', 'b'), at: 'now' })).toBe(false)
    expect(isCableSignal(sig('', 'b'))).toBe(false)
    expect(isCableSignal(null)).toBe(false)
  })

  it('refuses a card asking itself', () => {
    // There is no cable from a card to itself; a self-signal would light nothing and log.
    expect(isCableSignal(sig('a', 'a'))).toBe(false)
  })
})

describe('the bus in main', () => {
  it('stamps the moment and hands every listener the same frame', () => {
    const bus = new CableSignalBus(() => NOW)
    const seen: CableSignal[] = []
    bus.on((s) => seen.push(s))
    bus.on((s) => seen.push(s))
    expect(bus.emit({ from: 'orch', to: 'forge', kind: 'ask' })).toBe(true)
    expect(seen).toEqual([sig('orch', 'forge'), sig('orch', 'forge')])
  })

  it('drops a malformed moment rather than lighting nothing', () => {
    const bus = new CableSignalBus(() => NOW)
    const seen: CableSignal[] = []
    bus.on((s) => seen.push(s))
    expect(bus.emit({ from: 'orch', to: 'orch', kind: 'ask' })).toBe(false)
    expect(bus.emit({ from: '', to: 'forge', kind: 'ask' })).toBe(false)
    expect(seen).toEqual([])
  })

  it('is fire-and-forget: a throwing listener reaches neither the producer nor the next listener', () => {
    const bus = new CableSignalBus(() => NOW)
    const seen: string[] = []
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    bus.on(() => {
      throw new Error('bridge gone')
    })
    bus.on((s) => seen.push(s.to))
    expect(() => bus.emit({ from: 'a', to: 'b', kind: 'answer' })).not.toThrow()
    expect(seen).toEqual(['b'])
    quiet.mockRestore()
  })

  it('lets a listener leave', () => {
    const bus = new CableSignalBus(() => NOW)
    const off = bus.on(() => undefined)
    expect(bus.size).toBe(1)
    off()
    expect(bus.size).toBe(0)
  })
})

describe('round two: four kinds, and the direction is the pair', () => {
  it('admits a write and a read as signals', () => {
    expect(isCableSignal(sig('orch', 'spec', 'write'))).toBe(true)
    expect(isCableSignal(sig('spec', 'orch', 'read'))).toBe(true)
    expect(isCableSignal({ ...sig('a', 'b'), kind: 'drive' })).toBe(false)
  })

  it('maps every note verb: write and edit go in, read comes out, create and delete light nothing', () => {
    expect(noteVerbKind('write')).toBe('write')
    expect(noteVerbKind('edit')).toBe('write')
    expect(noteVerbKind('read')).toBe('read')
    expect(noteVerbKind('create')).toBeNull()
    expect(noteVerbKind('delete')).toBeNull()
  })

  it('maps every browser verb: driving the page goes in, taking its words or picture comes out', () => {
    for (const v of ['navigate', 'click', 'fill', 'type', 'key', 'scroll', 'evaluate']) expect(browserVerbKind(v), v).toBe('write')
    for (const v of ['text', 'html', 'snapshot', 'info']) expect(browserVerbKind(v), v).toBe('read')
    for (const v of ['tap', 'swipe']) expect(browserVerbKind(v)).toBe('write')
    expect(browserVerbKind('screenshot')).toBe('read')
    expect(browserVerbKind('status')).toBeNull()
    expect(browserVerbKind('create')).toBeNull()
    expect(browserVerbKind('tab-new')).toBeNull()
  })
})
