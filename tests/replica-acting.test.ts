// IS THE MAC DOING WHAT THE FINGER ASKS? (replica/replica-acting.ts)
//
// Today's wire does not say whether the Mac acts on intents (it may not have
// acting on, or an agent may hold the card), so the face learns it from the
// copy: a typed value comes back as that field's change, a tap on a control
// changes something. An intent nothing answered within REPLICA_ACK_MS makes the
// copy read-only and says so in a small hint; while read-only, a tap says it at
// once instead of doing nothing silently. An answer makes it acting again.
import { describe, expect, it } from 'vitest'
import {
  REPLICA_ACK_MS,
  REPLICA_HINT_MS,
  REPLICA_HINT_TEXT,
  createActingWatch,
  type ReplicaHint
} from '../src/renderer/src/replica/replica-acting'
import { fakeClock } from './support/replica-fake-doc'

function rig(): { clock: ReturnType<typeof fakeClock>; hints: (ReplicaHint | null)[]; watch: ReturnType<typeof createActingWatch>; shown(): ReplicaHint | null } {
  const clock = fakeClock()
  const hints: (ReplicaHint | null)[] = []
  const watch = createActingWatch({ ...clock.timing, onHint: (hint) => void hints.push(hint) })
  return { clock, hints, watch, shown: () => hints.at(-1) ?? null }
}

it('waits 1.5 s for an answer and shows a hint for 2.5 s', () => {
  expect(REPLICA_ACK_MS).toBe(1500)
  expect(REPLICA_HINT_MS).toBe(2500)
  expect(REPLICA_HINT_TEXT.readonly).toMatch(/只读/)
})

describe('an input', () => {
  it('nothing answers it: read-only, said in the hint, which goes after a while', () => {
    const r = rig()
    expect(r.watch.state()).toBe('unknown')
    r.watch.expect('input', 7)
    r.clock.advance(REPLICA_ACK_MS - 1)
    expect(r.hints).toEqual([])
    r.clock.advance(1)
    expect(r.watch.state()).toBe('off')
    expect(r.shown()).toBe('readonly')
    r.clock.advance(REPLICA_HINT_MS)
    expect(r.shown()).toBeNull()
  })

  it('its field comes back changed: acting, and no hint', () => {
    const r = rig()
    r.watch.expect('input', 7)
    r.clock.advance(300)
    r.watch.changed(new Set([7]))
    r.clock.advance(5000)
    expect(r.watch.state()).toBe('on')
    expect(r.hints).toEqual([])
  })

  it('another field changing is not its answer', () => {
    const r = rig()
    r.watch.expect('input', 7)
    r.watch.changed(new Set([8]))
    r.clock.advance(REPLICA_ACK_MS)
    expect(r.watch.state()).toBe('off')
  })
})

describe('a tap on a control', () => {
  it('any change to the copy answers it', () => {
    const r = rig()
    r.watch.expect('tap', 12)
    r.watch.changed(new Set())
    r.clock.advance(5000)
    expect(r.watch.state()).toBe('on')
    expect(r.hints).toEqual([])
  })

  it('a new document answers it (a link the Mac followed)', () => {
    const r = rig()
    r.watch.expect('tap', 12)
    r.watch.newDocument()
    r.clock.advance(5000)
    expect(r.watch.state()).toBe('on')
  })

  it('while read-only, says so at the tap, not 1.5 s later', () => {
    const r = rig()
    r.watch.expect('input', 1)
    r.clock.advance(REPLICA_ACK_MS + REPLICA_HINT_MS)
    expect(r.shown()).toBeNull()
    r.watch.expect('tap', 12)
    expect(r.shown()).toBe('readonly')
  })

  it('an answer while read-only makes it acting again and takes the hint away at once', () => {
    const r = rig()
    r.watch.expect('input', 1)
    r.clock.advance(REPLICA_ACK_MS)
    expect(r.shown()).toBe('readonly')
    r.watch.changed(new Set([1]))
    expect(r.watch.state()).toBe('on')
    expect(r.shown()).toBeNull()
  })
})

describe('other hints', () => {
  it('a hint said directly shows for 2.5 s, and the newest hint replaces the last', () => {
    const r = rig()
    r.watch.say('long')
    expect(r.shown()).toBe('long')
    expect(REPLICA_HINT_TEXT.long.length).toBeGreaterThan(0)
    r.clock.advance(1000)
    r.watch.say('long')
    r.clock.advance(REPLICA_HINT_MS - 1)
    expect(r.shown()).toBe('long')
    r.clock.advance(1)
    expect(r.shown()).toBeNull()
  })
})

describe('dispose', () => {
  it('takes a shown hint away and says nothing after', () => {
    const r = rig()
    r.watch.say('long')
    r.watch.expect('input', 3)
    r.watch.dispose()
    expect(r.shown()).toBeNull()
    const said = r.hints.length
    r.clock.advance(10_000)
    expect(r.hints).toHaveLength(said)
    expect(r.clock.pending()).toBe(0)
  })
})
