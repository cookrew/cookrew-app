// WHAT THE FINGER DID ON THE PHONE'S COPY, AS rintent FOR THE MAC (replica/replica-capture.ts).
//
// The copy runs no script, so the console listens on its document from
// outside. A tap, a focus, a typed value, a chosen option and a few named keys
// become intents naming the recorded node (rrweb's id, from the replay
// mirror), never a point. Typing is coalesced per field (replica-typing.ts);
// what the Mac sends back about a field is not sent again; a field being
// typed in keeps the finger's value over its own echo.
import { beforeEach, describe, expect, it } from 'vitest'
import { REPLICA_VALUE_MAX, type ReplicaIntent } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { REPLICA_ACK_MS, type ReplicaHint } from '../src/renderer/src/replica/replica-acting'
import { createIntentCapture } from '../src/renderer/src/replica/replica-capture'
import { FakeDocument, FakeElement, FakeMirror, fakeClock } from './support/replica-fake-doc'

const el = (tag: string, attrs: Record<string, string> = {}): FakeElement => new FakeElement(tag, attrs)

interface Page {
  readonly doc: FakeDocument
  readonly mirror: FakeMirror
  readonly body: FakeElement
  readonly field: FakeElement
  readonly area: FakeElement
  readonly choice: FakeElement
  readonly box: FakeElement
  readonly secret: FakeElement
  readonly link: FakeElement
  readonly linkText: FakeElement
  readonly button: FakeElement
  readonly unknownInButton: FakeElement
  readonly label: FakeElement
  readonly range: FakeElement
}

/** A small recorded page: every node rrweb built has its recorded id in the mirror. */
function page(): Page {
  const doc = new FakeDocument()
  const mirror = new FakeMirror()
  const at = (node: FakeElement, id: number): FakeElement => mirror.add(node, id)
  const body = at(el('body'), 5)
  const field = at(el('input', { type: 'text' }), 20)
  const area = at(el('textarea'), 21)
  const choice = at(el('select'), 22)
  const box = at(el('input', { type: 'checkbox' }), 23)
  const secret = at(el('input', { type: 'password' }), 24)
  const range = at(el('input', { type: 'range' }), 25)
  const link = at(el('a', { href: 'https://example.test/next' }), 30)
  const linkText = at(el('span'), 31)
  const button = at(el('button', { type: 'button' }), 40)
  const unknownInButton = el('b')
  const label = at(el('label', { for: 'box' }), 50)
  link.append(linkText)
  button.append(unknownInButton)
  body.append(field, area, choice, box, secret, range, link, button, label)
  return { doc, mirror, body, field, area, choice, box, secret, link, linkText, button, unknownInButton, label, range }
}

function rig(): {
  p: Page
  clock: ReturnType<typeof fakeClock>
  sent: ReplicaIntent[]
  hints: (ReplicaHint | null)[]
  gen: { value: number | null }
  capture: ReturnType<typeof createIntentCapture>
  said(): string[]
  tap(target: FakeElement): boolean
  type(target: FakeElement, value: string): void
  key(target: FakeElement, key: string, extra?: Record<string, unknown>): boolean
} {
  const p = page()
  const clock = fakeClock()
  const sent: ReplicaIntent[] = []
  const hints: (ReplicaHint | null)[] = []
  const gen = { value: 1 as number | null }
  const capture = createIntentCapture({
    gen: () => gen.value,
    send: (intent) => void sent.push(intent),
    timing: clock.timing,
    onHint: (hint) => void hints.push(hint)
  })
  capture.attach(p.doc as unknown as Document, p.mirror)
  return {
    p,
    clock,
    sent,
    hints,
    gen,
    capture,
    said: () => sent.map((one) => `${one.kind} ${one.id}${one.value === undefined ? '' : ` ${one.value}`}`),
    tap: (target) => {
      p.doc.fire('pointerdown', target)
      p.doc.fire('pointerup', target)
      return p.doc.fire('click', target)
    },
    type: (target, value) => {
      target.value = value
      p.doc.fire('input', target)
    },
    key: (target, key, extra = {}) => p.doc.fire('keydown', target, { key, ...extra })
  }
}

const inputEvent = (id: number, text: string): RecordedEvent => ({ type: 3, timestamp: 1, data: { source: 5, id, text, isChecked: false } })
const otherEvent = (): RecordedEvent => ({ type: 3, timestamp: 1, data: { source: 0, texts: [], attributes: [], removes: [], adds: [] } })

let r: ReturnType<typeof rig>
beforeEach(() => {
  r = rig()
})

describe('a tap', () => {
  it('names the smallest node the recording knows, at once, and the copy does not follow a link', () => {
    const prevented = r.tap(r.p.linkText)
    expect(r.sent).toEqual([{ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 31 }])
    expect(prevented).toBe(true)
  })

  it('on a node the recording never saw goes to its nearest recorded parent', () => {
    r.tap(r.p.unknownInButton)
    expect(r.said()).toEqual(['tap 40'])
  })

  it('on a checkbox is sent and the copy still toggles natively (its default is kept)', () => {
    expect(r.tap(r.p.box)).toBe(false)
    expect(r.said()).toEqual(['tap 23'])
  })

  it('is one per finger: a click with no press first (a key, a label passing its click on) is not a tap', () => {
    r.p.doc.fire('pointerdown', r.p.label)
    r.p.doc.fire('pointerup', r.p.label)
    r.p.doc.fire('click', r.p.label)
    r.p.doc.fire('click', r.p.box)
    r.p.doc.fire('click', r.p.button)
    expect(r.said()).toEqual(['tap 50'])
  })

  it('a press the browser took for a scroll is no tap', () => {
    r.p.doc.fire('pointerdown', r.p.button)
    r.p.doc.fire('pointercancel', r.p.button)
    r.p.doc.fire('click', r.p.button)
    expect(r.sent).toEqual([])
  })

  it("on a select or a range is not sent: the phone's own picker sets the value", () => {
    r.tap(r.p.choice)
    r.tap(r.p.range)
    expect(r.sent).toEqual([])
  })
})

describe('focus', () => {
  it('a field taking the focus is a focus intent for it', () => {
    r.p.doc.fire('focusin', r.p.field)
    expect(r.sent).toEqual([{ t: 'rintent', gen: 1, aid: 1, kind: 'focus', id: 20 }])
  })
})

describe('typing', () => {
  it('sends the whole value, the first keystroke at once and then at most one per 150 ms', () => {
    r.type(r.p.field, 'h')
    r.clock.advance(40)
    r.type(r.p.field, 'he')
    r.clock.advance(40)
    r.type(r.p.field, 'hel')
    expect(r.said()).toEqual(['input 20 h'])
    r.clock.advance(70)
    expect(r.said()).toEqual(['input 20 h', 'input 20 hel'])
  })

  it('leaving the field sends its final value at once', () => {
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    r.p.doc.fire('focusout', r.p.field)
    expect(r.said()).toEqual(['input 20 a', 'input 20 ab'])
  })

  it('a tap after typing goes after the final value', () => {
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    r.tap(r.p.button)
    expect(r.said()).toEqual(['input 20 a', 'input 20 ab', 'tap 40'])
  })

  it('Enter after typing goes after the final value, and the copy itself submits nothing', () => {
    r.type(r.p.field, 'q')
    r.type(r.p.field, 'query')
    expect(r.key(r.p.field, 'Enter')).toBe(true)
    expect(r.said()).toEqual(['input 20 q', 'input 20 query', 'key 20 Enter'])
  })

  it('a textarea is a field too', () => {
    r.type(r.p.area, 'two\nlines')
    expect(r.said()).toEqual(['input 21 two\nlines'])
  })

  it("a checkbox's input is its tap's business, not a typed value", () => {
    r.p.doc.fire('input', r.p.box)
    r.p.doc.fire('change', r.p.box)
    expect(r.sent).toEqual([])
  })

  it('a field added after the snapshot types under its own recorded id', () => {
    const late = el('input', { type: 'search' })
    r.p.body.append(late)
    r.p.mirror.add(late, 900)
    r.p.doc.fire('focusin', late)
    r.type(late, 'late')
    expect(r.said()).toEqual(['focus 900', 'input 900 late'])
  })

  it('a field the recording does not know sends nothing, never its parent', () => {
    const stray = el('input')
    r.p.button.append(stray)
    r.type(stray, 'x')
    expect(r.sent).toEqual([])
  })

  it('an input method composing a word sends nothing until the word is done', () => {
    r.p.field.value = 'ni'
    r.p.doc.fire('input', r.p.field, { isComposing: true })
    r.p.field.value = '你好'
    r.p.doc.fire('input', r.p.field, { isComposing: true })
    expect(r.sent).toEqual([])
    r.p.doc.fire('compositionend', r.p.field)
    expect(r.said()).toEqual(['input 20 你好'])
  })

  it('a value longer than the wire takes is not sent, and the hint says why', () => {
    r.type(r.p.field, 'x'.repeat(REPLICA_VALUE_MAX + 1))
    expect(r.sent).toEqual([])
    expect(r.hints.at(-1)).toBe('long')
  })
})

describe('a chosen option', () => {
  it('is a select intent with the option value', () => {
    r.p.choice.value = 'b'
    r.p.doc.fire('change', r.p.choice)
    expect(r.sent).toEqual([{ t: 'rintent', gen: 1, aid: 1, kind: 'select', id: 22, value: 'b' }])
  })
})

describe('keys', () => {
  it("inside a text field, the keys that only edit the phone's own text are not sent", () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown']) r.key(r.p.field, key)
    expect(r.sent).toEqual([])
  })

  it('inside a text field, Tab and Escape are sent', () => {
    r.key(r.p.field, 'Tab')
    r.key(r.p.field, 'Escape')
    expect(r.said()).toEqual(['key 20 Tab', 'key 20 Escape'])
  })

  it('Enter in a textarea is a new line, already in its value: not sent', () => {
    expect(r.key(r.p.area, 'Enter')).toBe(false)
    expect(r.sent).toEqual([])
  })

  it('outside any field, the allowed keys are sent to the node that has them', () => {
    r.key(r.p.body, 'ArrowDown')
    r.key(r.p.button, 'Enter')
    r.key(r.p.body, 'PageDown')
    r.key(r.p.body, 'Backspace')
    expect(r.said()).toEqual(['key 5 ArrowDown', 'key 40 Enter', 'key 5 PageDown', 'key 5 Backspace'])
  })

  it('a field that cannot be edited is not editing: its arrows are sent', () => {
    r.p.field.readOnly = true
    r.key(r.p.field, 'ArrowDown')
    expect(r.said()).toEqual(['key 20 ArrowDown'])
  })

  it('arrows on a select change its choice on the phone, which goes as the choice: not sent', () => {
    r.key(r.p.choice, 'ArrowDown')
    r.key(r.p.choice, 'Home')
    expect(r.sent).toEqual([])
  })

  it('a shortcut, a key not on the list, or a key mid-composition is not sent', () => {
    r.key(r.p.body, 'ArrowDown', { metaKey: true })
    r.key(r.p.body, 'Backspace', { ctrlKey: true })
    r.key(r.p.body, 'Tab', { altKey: true })
    r.key(r.p.body, 'a')
    r.key(r.p.body, 'F5')
    r.key(r.p.body, 'Enter', { isComposing: true })
    r.key(r.p.body, 'Enter', { keyCode: 229 })
    expect(r.sent).toEqual([])
  })
})

describe('action ids', () => {
  it('rise by one for every intent sent, across documents, and carry the gen on screen', () => {
    r.tap(r.p.button)
    r.p.doc.fire('focusin', r.p.field)
    r.type(r.p.field, 'a')
    const next = page()
    r.gen.value = 2
    r.capture.attach(next.doc as unknown as Document, next.mirror)
    next.doc.fire('pointerdown', next.button)
    next.doc.fire('click', next.button)
    expect(r.sent.map((one) => [one.gen, one.aid])).toEqual([
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 4]
    ])
  })

  it('nothing is sent, and no id spent, while no copy is on screen', () => {
    r.gen.value = null
    r.tap(r.p.button)
    r.gen.value = 1
    r.tap(r.p.button)
    expect(r.sent.map((one) => one.aid)).toEqual([1])
  })
})

describe('no echo', () => {
  it("a value the Mac put in a field is not sent back when the field is left", () => {
    r.capture.remote([inputEvent(20, 'from the mac')])
    r.p.field.value = 'from the mac'
    r.p.doc.fire('focusin', r.p.field)
    r.p.doc.fire('focusout', r.p.field)
    r.type(r.p.field, 'from the mac')
    r.p.doc.fire('focusout', r.p.field)
    expect(r.said()).toEqual(['focus 20'])
  })

  it('an option the Mac chose is not chosen again', () => {
    r.capture.remote([inputEvent(22, 'b')])
    r.p.choice.value = 'b'
    r.p.doc.fire('change', r.p.choice)
    expect(r.sent).toEqual([])
  })

  it("while a field is typed in, its own echoes are dropped before they are drawn; the Mac's other values are drawn", () => {
    r.p.doc.fire('focusin', r.p.field)
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    const other = otherEvent()
    const kept = r.capture.remote([inputEvent(20, 'a'), other, inputEvent(21, 'elsewhere'), inputEvent(20, 'A-B')])
    expect(kept).toEqual([other, inputEvent(21, 'elsewhere'), inputEvent(20, 'A-B')])
  })

  it('once the field is left, what the Mac says it holds is drawn', () => {
    r.p.doc.fire('focusin', r.p.field)
    r.type(r.p.field, 'a')
    r.p.doc.fire('focusout', r.p.field)
    expect(r.capture.remote([inputEvent(20, 'a')])).toEqual([inputEvent(20, 'a')])
  })
})

describe('a secret field', () => {
  it("takes the whole typed value, never the copy's mask, and is the phone's while typed in", () => {
    r.p.secret.value = '••••••••'
    r.p.doc.fire('focusin', r.p.secret)
    expect(r.p.secret.value).toBe('')
    r.type(r.p.secret, 'hunter2')
    r.p.doc.fire('focusout', r.p.secret)
    expect(r.said()).toEqual(['focus 24', 'input 24 hunter2'])
    r.p.doc.fire('focusin', r.p.secret)
    r.type(r.p.secret, 'hunter22')
    expect(r.capture.remote([inputEvent(24, '{"masked":true,"length":8}')])).toEqual([])
  })

  it('left untouched, gets its mask back and sends nothing', () => {
    r.p.secret.value = '••••'
    r.p.doc.fire('focusin', r.p.secret)
    r.p.doc.fire('focusout', r.p.secret)
    expect(r.p.secret.value).toBe('••••')
    expect(r.said()).toEqual(['focus 24'])
  })
})

describe('read-only', () => {
  it('a tap on a control nothing answers shows the read-only hint; a change from the Mac is an answer', () => {
    r.tap(r.p.button)
    r.clock.advance(REPLICA_ACK_MS)
    expect(r.hints.at(-1)).toBe('readonly')
    r.type(r.p.field, 'a')
    r.capture.remote([inputEvent(20, 'a')])
    expect(r.hints.at(-1)).toBeNull()
  })

  it('a tap on nothing in particular expects no answer', () => {
    r.tap(r.p.body)
    r.clock.advance(REPLICA_ACK_MS * 2)
    expect(r.said()).toEqual(['tap 5'])
    expect(r.hints).toEqual([])
  })
})

describe('a new copy, and the end', () => {
  it("a new document takes the listeners: the old one's events and its held typing send nothing", () => {
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    const old = r.p.doc
    const next = page()
    r.capture.attach(next.doc as unknown as Document, next.mirror)
    expect(old.listenerCount()).toBe(0)
    r.clock.advance(1000)
    old.fire('pointerdown', r.p.button)
    old.fire('click', r.p.button)
    expect(r.said()).toEqual(['input 20 a'])
  })

  it('dispose leaves no listener and no timer, and sends nothing more', () => {
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    r.capture.dispose()
    expect(r.p.doc.listenerCount()).toBe(0)
    r.clock.advance(5000)
    expect(r.clock.pending()).toBe(0)
    expect(r.said()).toEqual(['input 20 a'])
  })
})

describe('a finger on a tile (replica-tile-touch.ts)', () => {
  it('goes as the next action id, after the field typed in has sent its final value', () => {
    r.type(r.p.field, 'a')
    r.type(r.p.field, 'ab')
    expect(r.capture.point({ kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 })).toBe(true)
    expect(r.capture.point({ kind: 'tap', id: 9, fx: 0.5, fy: 0.25 })).toBe(true)
    expect(r.sent.slice(-3)).toEqual([
      { t: 'rintent', gen: 1, aid: 2, kind: 'input', id: 20, value: 'ab' },
      { t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 },
      { t: 'rintent', gen: 1, aid: 4, kind: 'tap', id: 9, fx: 0.5, fy: 0.25 }
    ])
  })

  it('sends nothing while no copy is on screen', () => {
    r.gen.value = null
    expect(r.capture.point({ kind: 'tap', id: 9, fx: 0.5, fy: 0.5 })).toBe(false)
    expect(r.sent).toEqual([])
  })
})
