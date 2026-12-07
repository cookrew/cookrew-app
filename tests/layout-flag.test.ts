// The layout stream is the phone's default face for a web card; `cookrew.replica = '0'` and `?replica=0` turn it
// off (the picture), and the order of layout updates (path/layout-flag.ts, layout/layout-face.ts).
import { afterEach, describe, expect, it } from 'vitest'
import { applyReplicaParam, forgetPageLayoutChoice, layoutEnabled, LAYOUT_FLAG } from '../src/renderer/src/path/layout-flag'
import { layoutFaceFor } from '../src/renderer/src/layout/layout-face'
import { createLayoutSequence, deltaAppliesOn, type WholeUpdate } from '../src/renderer/src/layout/layout-sequence'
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

  it('?replica=0 / =1 is written and taken off the address; storage that throws keeps it for the page', () => {
    const s = storage(null)
    expect(applyReplicaParam('?a=1&replica=0', s)).toBe('?a=1')
    expect(s.saved[LAYOUT_FLAG]).toBe('0')
    expect(applyReplicaParam('?b=2', s)).toBeNull()
    expect(applyReplicaParam('?replica=0', null)).toBe('')
    expect(layoutEnabled(storage('1'))).toBe(false)
  })
})

describe('which face', () => {
  it('the layout stream for a remote web card with the switch on, the picture otherwise', () => {
    expect(layoutFaceFor({ client: 'remote', vphone: false, enabled: true })).toBe('layout')
    expect(layoutFaceFor({ client: 'remote', vphone: false, enabled: false })).toBe('picture')
    expect(layoutFaceFor({ client: 'remote', vphone: true, enabled: true })).toBe('picture')
    expect(layoutFaceFor({ client: 'desktop', vphone: false, enabled: true })).toBe('picture')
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
    expect(s.take(part('list', 1, 9)).kind).toBe('draw')
    s.mounted(1, 9)
    expect(s.take(part('delta', 1, 11))).toEqual({ kind: 'unsteady' })
  })

  it('does not accept a stale list or rewind the cursor while a newer list opens', () => {
    const s = createLayoutSequence(() => 0)
    expect(s.take(part('list', 1, 1)).kind).toBe('draw')
    s.mounted(1, 1)
    expect(s.take(part('list', 2, 4)).kind).toBe('draw')
    expect(s.take(part('list', 1, 10)).kind).toBe('none')
    expect(s.take(part('list', 2, 3)).kind).toBe('none')
    expect(s.take(part('list', 2, 4)).kind).toBe('none')
    expect(s.take(part('delta', 2, 5)).kind).toBe('draw')
  })

  it('an old generation finishing cannot advance the new generation cursor', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 19))
    s.mounted(1, 19)
    expect(s.take(part('delta', 1, 20)).kind).toBe('draw')
    expect(s.take(part('list', 2, 1)).kind).toBe('draw')
    s.applied(20)
    expect(s.take(part('delta', 2, 2)).kind).toBe('draw')
  })

  it('an older list finishing cannot cancel a newer gap', () => {
    const s = createLayoutSequence(() => 0)
    expect(s.take(part('list', 1, 1)).kind).toBe('draw')
    expect(s.take(part('delta', 1, 3)).kind).toBe('resync')
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 2)).kind).toBe('none')
  })

  it('an old draw cannot clear a failure before the replacement list lands', () => {
    const s = createLayoutSequence(() => 0)
    expect(s.take(part('list', 1, 1)).kind).toBe('draw')
    expect(s.take(part('delta', 1, 3)).kind).toBe('resync')
    const replacement = s.take(part('list', 1, 4))
    if (replacement.kind !== 'draw') throw new Error('replacement not accepted')
    s.mounted(1, 1)
    expect(s.failed(replacement.update).kind).toBe('unsteady')
  })

  it('a failed update superseded by a newer same-generation list does not resync', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    const old = s.take(part('delta', 1, 2))
    if (old.kind !== 'draw') throw new Error('delta not accepted')
    expect(s.take(part('list', 1, 3)).kind).toBe('draw')
    expect(s.failed(old.update).kind).toBe('none')
  })

  it('a newer gen list replaces the old one; an older gen is ignored', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 2, 1))
    s.mounted(2, 1)
    expect(s.take(part('list', 1, 5)).kind).toBe('none')
    expect(s.take(part('list', 3, 1)).kind).toBe('draw')
  })

  it('judges a delta by the last one accepted, not the last one drawn (an update still opening)', () => {
    // Deltas are opened and applied on an async chain (gzip over DecompressionStream), so the next update can
    // arrive before the previous one has been drawn. It is still the next in order and must not read as a gap:
    // under a busy page that false gap repeated, and three of them in ten seconds made the card the picture.
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 2)).kind).toBe('draw')
    // Delta 2 has not been applied yet.
    expect(s.take(part('delta', 1, 3)).kind).toBe('draw')
    s.applied(2)
    s.applied(3)
    expect(s.take(part('delta', 1, 4)).kind).toBe('draw')
  })

  it('a repeat of an accepted update is dropped, and a real hole after it still asks again', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 2)).kind).toBe('draw')
    // Still opening: a repeat of it is a duplicate, not the next one.
    expect(s.take(part('delta', 1, 2)).kind).toBe('none')
    // 3 never arrived: this is a real gap.
    expect(s.take(part('delta', 1, 4))).toEqual({ kind: 'resync', gen: 1 })
  })

  it('a whole list already being drawn takes the order at once; deltas after it follow', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    // A resize makes the Mac send a whole list; it is still opening when the next delta arrives.
    expect(s.take(part('list', 1, 5)).kind).toBe('draw')
    expect(s.take(part('delta', 1, 6)).kind).toBe('draw')
    s.mounted(1, 5)
    s.applied(6)
  })

  it('deltas after a resync list keep their place while that list is still opening', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    // A real gap: 4 arrived, 2 and 3 never did.
    expect(s.take(part('delta', 1, 4))).toEqual({ kind: 'resync', gen: 1 })
    // The Mac answers with a whole list (seq 5), which is still opening when delta 6 arrives. Dropping 6 and
    // then reading the next one as a gap would ask for a list on every slow list, and three of those in ten
    // seconds is "Lost sync".
    expect(s.take(part('list', 1, 5)).kind).toBe('draw')
    expect(s.take(part('delta', 1, 6)).kind).toBe('draw')
    s.mounted(1, 5)
    s.applied(6)
    expect(s.take(part('delta', 1, 7)).kind).toBe('draw')
  })

  it('mounting a list after the deltas that follow it were accepted does not move the order back', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 4))).toEqual({ kind: 'resync', gen: 1 })
    expect(s.take(part('list', 1, 5)).kind).toBe('draw')
    // Delta 6 is accepted and queued behind the list, which is still opening.
    expect(s.take(part('delta', 1, 6)).kind).toBe('draw')
    // The list draws first; delta 6 is still opening when delta 7 arrives.
    s.mounted(1, 5)
    expect(s.take(part('delta', 1, 7)).kind).toBe('draw')
    s.applied(6)
    s.applied(7)
  })

  it('deltas queued behind a list that failed do not each add a gap while its resync is already coming', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    const list = s.take(part('list', 1, 5))
    const delta6 = s.take(part('delta', 1, 6))
    if (list.kind !== 'draw' || delta6.kind !== 'draw') throw new Error('the list and its delta should have been accepted')
    // The list did not open: one gap, and a whole list is asked for.
    expect(s.failed(list.update).kind).toBe('resync')
    // Delta 6 was relative to that list, so it cannot apply to the old one; the resync is already on its way.
    expect(s.failed(delta6.update)).toEqual({ kind: 'none' })
    expect(s.take(part('list', 1, 7)).kind).toBe('draw')
    s.mounted(1, 7)
    expect(s.take(part('delta', 1, 8)).kind).toBe('draw')
  })

  it('says which update actually landed: a delta applies only on the one before it', () => {
    const s = createLayoutSequence(() => 0)
    const update = (kind: 'list' | 'delta', gen: number, seq: number): WholeUpdate => ({
      kind,
      gen,
      seq,
      echo: 0,
      parts: ['x']
    })
    expect(s.drawn()).toBeNull()
    expect(deltaAppliesOn(s.drawn(), update('delta', 1, 2))).toBe(false)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    expect(s.drawn()).toEqual({ gen: 1, seq: 1 })
    expect(deltaAppliesOn(s.drawn(), update('delta', 1, 2))).toBe(true)
    // A list accepted after this one that never opened leaves the base where it was: its deltas do not apply.
    s.take(part('list', 1, 5))
    expect(s.drawn()).toEqual({ gen: 1, seq: 1 })
    expect(deltaAppliesOn(s.drawn(), update('delta', 1, 6))).toBe(false)
    s.applied(2)
    expect(s.drawn()).toEqual({ gen: 1, seq: 2 })
    expect(deltaAppliesOn(s.drawn(), update('delta', 1, 3))).toBe(true)
  })

  it('a list of a newer gen takes the order at once; a delta of the old gen is ignored', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    expect(s.take(part('delta', 1, 2)).kind).toBe('draw')
    // The page navigated: the new gen's list is being drawn while an old-gen delta arrives.
    expect(s.take(part('list', 2, 1)).kind).toBe('draw')
    expect(s.take(part('delta', 1, 3)).kind).toBe('none')
    s.mounted(2, 1)
    expect(s.take(part('delta', 2, 2)).kind).toBe('draw')
  })

  it('an old-gen update that fails while opening does not ask the new gen to resync', () => {
    const s = createLayoutSequence(() => 0)
    s.take(part('list', 1, 1))
    s.mounted(1, 1)
    const stale = s.take(part('delta', 1, 2))
    if (stale.kind !== 'draw') throw new Error('the old-gen delta should have been accepted')
    expect(s.take(part('list', 2, 1)).kind).toBe('draw')
    // The delta of gen 1 could not be opened after gen 2's list was accepted: nobody's now.
    expect(s.failed(stale.update)).toEqual({ kind: 'none' })
    s.mounted(2, 1)
  })
})
