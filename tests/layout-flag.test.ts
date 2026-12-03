// The layout stream is the phone's default face for a web card; `?layout=0` and storage turn it off; an explicit
// replica opt-in keeps the old DOM replica (path/replica-flag.ts, replica/replica-face.ts), and its order of sequences.
import { afterEach, describe, expect, it } from 'vitest'
import { applyLayoutParam, forgetPageLayoutChoice, layoutEnabled, LAYOUT_FLAG } from '../src/renderer/src/path/replica-flag'
import { replicaFaceFor } from '../src/renderer/src/replica/replica-face'
import { createLayoutSequence } from '../src/renderer/src/layout/layout-sequence'
import type { LayoutUpdate } from '../src/shared/layout-wire'

const storage = (value: string | null): Pick<Storage, 'getItem' | 'setItem'> & { saved: Record<string, string> } => {
  const saved: Record<string, string> = value === null ? {} : { [LAYOUT_FLAG]: value }
  return { saved, getItem: (k) => saved[k] ?? null, setItem: (k, v) => void (saved[k] = v) }
}

afterEach(() => forgetPageLayoutChoice())

describe('the flag', () => {
  it('is on by default and when storage cannot be read; only "0" turns it off', () => {
    expect(layoutEnabled(storage(null))).toBe(true)
    expect(layoutEnabled(null)).toBe(true)
    expect(layoutEnabled(storage('1'))).toBe(true)
    expect(layoutEnabled(storage('0'))).toBe(false)
    expect(layoutEnabled({ getItem: () => { throw new Error('denied') } })).toBe(true)
  })

  it('?layout=0 / =1 is written and taken off the address; storage that throws keeps it for the page', () => {
    const s = storage(null)
    expect(applyLayoutParam('?a=1&layout=0', s)).toBe('?a=1')
    expect(s.saved[LAYOUT_FLAG]).toBe('0')
    expect(applyLayoutParam('?b=2', s)).toBeNull()
    expect(applyLayoutParam('?layout=0', null)).toBe('')
    expect(layoutEnabled(storage('1'))).toBe(false)
  })
})

describe('which face', () => {
  it('the layout stream for a remote web card, the replica only when opted in, the picture otherwise', () => {
    expect(replicaFaceFor({ client: 'remote', vphone: false, enabled: false, layout: true })).toBe('layout')
    expect(replicaFaceFor({ client: 'remote', vphone: false, enabled: true, layout: true })).toBe('replica')
    expect(replicaFaceFor({ client: 'remote', vphone: false, enabled: false, layout: false })).toBe('picture')
    expect(replicaFaceFor({ client: 'remote', vphone: true, enabled: false, layout: true })).toBe('picture')
    expect(replicaFaceFor({ client: 'desktop', vphone: false, enabled: false, layout: true })).toBe('picture')
  })
})

describe('the order of updates', () => {
  const part = (kind: 'list' | 'delta', gen: number, seq: number, p = 0, parts = 1): LayoutUpdate => ({ t: 'lupd', kind, gen, seq, echo: 0, part: p, parts, data: `x${p}` })

  it('puts parts together, draws a list, then deltas in order; a gap asks again; a second gap gives up', () => {
    const s = createLayoutSequence(() => 0)
    expect(s.take(part('list', 1, 1, 0, 2)).kind).toBe('none')
    const whole = s.take(part('list', 1, 1, 1, 2))
    expect(whole.kind === 'draw' && whole.update.parts).toEqual(['x0', 'x1'])
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 2)).kind).toBe('draw')
    s.applied(2)
    expect(s.take(part('delta', 1, 2)).kind).toBe('none')
    expect(s.take(part('delta', 1, 4))).toEqual({ kind: 'resync', gen: 1 })
    expect(s.take(part('delta', 1, 5)).kind).toBe('none')
    expect(s.take(part('list', 1, 6)).kind).toBe('draw')
    s.mounted(1, 6)
    expect(s.take(part('delta', 1, 8))).toEqual({ kind: 'resync', gen: 1 })
    s.mounted(1, 9)
    expect(s.take(part('delta', 1, 11))).toEqual({ kind: 'unsteady' })
  })

  it('a newer gen list replaces the old one; an older gen is ignored', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 2, 1))
    s.mounted(2, 1)
    expect(s.take(part('list', 1, 5)).kind).toBe('none')
    expect(s.take(part('list', 3, 1)).kind).toBe('draw')
  })
})
