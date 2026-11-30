// TYPING ON THE PHONE'S COPY, COALESCED PER FIELD (replica/replica-typing.ts).
//
// Each field's whole value goes to the Mac at most once per 150 ms: the first
// keystroke at once, the rest held and the newest sent when the gap ends, and
// whatever is held sent at once when the field is left (flush). A value both
// ends already hold (the Mac's own change, or what was sent last) is not sent.
import { describe, expect, it } from 'vitest'
import { REPLICA_TYPING_GAP_MS, createTypingPump } from '../src/renderer/src/replica/replica-typing'
import { fakeClock } from './support/replica-fake-doc'

function rig(accept: (value: string) => boolean = () => true): {
  clock: ReturnType<typeof fakeClock>
  sent: { id: number; value: string; at: number }[]
  pump: ReturnType<typeof createTypingPump>
} {
  const clock = fakeClock()
  const sent: { id: number; value: string; at: number }[] = []
  const pump = createTypingPump({
    ...clock.timing,
    send: (id, value) => {
      if (!accept(value)) return false
      sent.push({ id, value, at: clock.now })
      return true
    }
  })
  return { clock, sent, pump }
}

describe('coalescing', () => {
  it('is at most one per 150 ms per field', () => {
    expect(REPLICA_TYPING_GAP_MS).toBe(150)
  })

  it('sends the first keystroke at once, holds the next and sends the newest when the gap ends', () => {
    const r = rig()
    r.pump.typed(7, 'h')
    expect(r.sent).toEqual([{ id: 7, value: 'h', at: 1000 }])
    r.clock.advance(40)
    r.pump.typed(7, 'he')
    r.clock.advance(40)
    r.pump.typed(7, 'hel')
    expect(r.sent).toHaveLength(1)
    r.clock.advance(70)
    expect(r.sent).toEqual([
      { id: 7, value: 'h', at: 1000 },
      { id: 7, value: 'hel', at: 1150 }
    ])
  })

  it('a burst of keystrokes is never two sends inside 150 ms, and ends on the final value', () => {
    const r = rig()
    const word = 'replica intents'
    for (let n = 1; n <= word.length; n += 1) {
      r.pump.typed(3, word.slice(0, n))
      r.clock.advance(30)
    }
    r.clock.advance(500)
    const gaps = r.sent.slice(1).map((one, index) => one.at - r.sent[index].at)
    expect(gaps.every((gap) => gap >= REPLICA_TYPING_GAP_MS)).toBe(true)
    expect(r.sent.at(-1)?.value).toBe(word)
    expect(r.sent.length).toBeLessThanOrEqual(Math.ceil((word.length * 30) / REPLICA_TYPING_GAP_MS) + 1)
  })

  it('two fields keep their own gaps', () => {
    const r = rig()
    r.pump.typed(1, 'a')
    r.pump.typed(2, 'b')
    expect(r.sent.map((one) => [one.id, one.value])).toEqual([
      [1, 'a'],
      [2, 'b']
    ])
  })
})

describe('flush', () => {
  it('sends what one field holds at once, and nothing when it holds nothing', () => {
    const r = rig()
    r.pump.typed(7, 'a')
    r.pump.typed(7, 'ab')
    r.pump.flush(7)
    expect(r.sent.map((one) => one.value)).toEqual(['a', 'ab'])
    r.pump.flush(7)
    r.clock.advance(1000)
    expect(r.sent).toHaveLength(2)
  })

  it('with no field named, sends what every field holds', () => {
    const r = rig()
    r.pump.typed(1, 'a')
    r.pump.typed(1, 'ab')
    r.pump.typed(2, 'x')
    r.pump.typed(2, 'xy')
    r.pump.flush()
    expect(r.sent.map((one) => [one.id, one.value])).toEqual([
      [1, 'a'],
      [2, 'x'],
      [1, 'ab'],
      [2, 'xy']
    ])
    r.clock.advance(1000)
    expect(r.sent).toHaveLength(4)
  })
})

describe('what both ends already hold', () => {
  it('a value the Mac put in the field is not sent back', () => {
    const r = rig()
    r.pump.agree(5, 'from the mac')
    r.pump.typed(5, 'from the mac')
    r.pump.flush(5)
    expect(r.sent).toEqual([])
    expect(r.pump.known(5)).toBe('from the mac')
  })

  it('typing that ends where it was sent last sends nothing more', () => {
    const r = rig()
    r.pump.typed(5, 'ab')
    r.pump.typed(5, 'abc')
    r.pump.typed(5, 'ab')
    r.clock.advance(1000)
    expect(r.sent.map((one) => one.value)).toEqual(['ab'])
  })

  it('remembers the recent values it sent for a field, so their echo is known', () => {
    const r = rig()
    for (const value of ['a', 'ab', 'abc']) {
      r.pump.typed(9, value)
      r.clock.advance(200)
    }
    expect(r.pump.sentBefore(9, 'ab')).toBe(true)
    expect(r.pump.sentBefore(9, 'abc')).toBe(true)
    expect(r.pump.sentBefore(9, 'abcd')).toBe(false)
    expect(r.pump.sentBefore(8, 'ab')).toBe(false)
  })

  it('a value the line refused is not taken as held by the Mac', () => {
    const r = rig((value) => value.length < 3)
    r.pump.typed(4, 'ab')
    r.clock.advance(200)
    r.pump.typed(4, 'abcd')
    r.clock.advance(200)
    expect(r.pump.known(4)).toBe('ab')
    expect(r.pump.sentBefore(4, 'abcd')).toBe(false)
  })
})

describe('dispose', () => {
  it('drops what is held: nothing is sent after it', () => {
    const r = rig()
    r.pump.typed(7, 'a')
    r.pump.typed(7, 'ab')
    r.pump.dispose()
    r.clock.advance(1000)
    r.pump.typed(7, 'abc')
    r.pump.flush()
    expect(r.sent.map((one) => one.value)).toEqual(['a'])
    expect(r.clock.pending()).toBe(0)
  })
})
