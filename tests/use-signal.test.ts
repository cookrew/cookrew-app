// WHAT A USE LOOKS LIKE WHILE IT HAPPENS (shared/use-signal.ts): the signal's
// shape, where a point sits, and which tool calls are uses at all.
import { describe, expect, it } from 'vitest'
import { isUseSignal } from '../src/shared/use-signal'

const good = { agent: 't1', card: 'b1', use: 'phone', verb: 'tap', point: { x: 100, y: 200 }, viewport: { width: 400, height: 800 }, at: 1 }

describe('isUseSignal', () => {
  it('admits the shape the engine mints, with or without a point', () => {
    expect(isUseSignal(good)).toBe(true)
    expect(isUseSignal({ ...good, point: null, viewport: null })).toBe(true)
  })
  it('carries the element a DOM action landed on, when the daemon knows it', () => {
    const box = { x: 10, y: 20, width: 120, height: 28 }
    expect(isUseSignal({ ...good, box, label: 'input#act-L3 "Name: claim"' })).toBe(true)
    expect(isUseSignal({ ...good, box: null, label: null })).toBe(true)
    expect(isUseSignal({ ...good, box: { ...box, width: -1 } })).toBe(false)
    expect(isUseSignal({ ...good, box: { x: 1, y: 2 } })).toBe(false)
    expect(isUseSignal({ ...good, label: 'x'.repeat(61) })).toBe(false)
    expect(isUseSignal({ ...good, label: 7 })).toBe(false)
  })
  it('refuses a stranger', () => {
    expect(isUseSignal({ ...good, use: 'teleport' })).toBe(false)
    expect(isUseSignal({ ...good, verb: 'Drop Table' })).toBe(false)
    expect(isUseSignal({ ...good, agent: '' })).toBe(false)
    expect(isUseSignal({ ...good, point: { x: Number.NaN, y: 1 } })).toBe(false)
    expect(isUseSignal({ ...good, viewport: { width: 0, height: 10 } })).toBe(false)
    expect(isUseSignal(null)).toBe(false)
  })
})

