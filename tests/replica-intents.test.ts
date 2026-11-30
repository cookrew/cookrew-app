// WHAT THE FINGER DID ON THE PHONE, DONE TO THE REAL PAGE (main/replica/replica-intents.ts).
//
// A fake page answers the recorder's controls and records every trusted input
// command; the real-Chrome proof is replica-intents-real-chrome.integration.test.ts.
import { describe, expect, it, vi } from 'vitest'
import { createReplicaIntents, REPLICA_DRAG_MS, REPLICA_DRAG_STEPS, REPLICA_INTENTS_PENDING_MAX, type ReplicaPage } from '../src/main/replica/replica-intents'
import type { ReplicaControlName } from '../src/main/replica/recorder-script'
import type { ReplicaIntent } from '../src/shared/replica-wire'

type Call = { readonly via: 'control'; readonly name: ReplicaControlName; readonly args: readonly unknown[] } | { readonly via: 'input'; readonly method: string; readonly params: Record<string, unknown> }

type Answer = unknown | ((...args: unknown[]) => unknown)

function fakePage(answers: Partial<Record<ReplicaControlName, Answer>> = {}) {
  const calls: Call[] = []
  const page: ReplicaPage = {
    control: async (name, args) => {
      calls.push({ via: 'control', name, args })
      const answer = answers[name]
      return typeof answer === 'function' ? (answer as (...a: unknown[]) => unknown)(...args) : (answer ?? null)
    },
    input: async (method, params) => {
      calls.push({ via: 'input', method, params })
    }
  }
  const inputs = (): { method: string; params: Record<string, unknown> }[] =>
    calls.flatMap((call) => (call.via === 'input' ? [{ method: call.method, params: call.params }] : []))
  const controls = (): ReplicaControlName[] => calls.flatMap((call) => (call.via === 'control' ? [call.name] : []))
  return { page, calls, inputs, controls }
}

const intent = (kind: ReplicaIntent['kind'], fields: Partial<ReplicaIntent> = {}): ReplicaIntent =>
  ({ t: 'rintent', gen: 3, aid: 1, kind, id: 7, ...fields }) as ReplicaIntent

const runner = (page: ReplicaPage, options: { gen?: () => number | null; platform?: NodeJS.Platform; wait?: (ms: number) => Promise<void> } = {}) =>
  createReplicaIntents(page, {
    current: options.gen ?? (() => 3),
    platform: options.platform ?? 'linux',
    ...(options.wait ? { wait: options.wait } : {})
  })

describe('a tap', () => {
  it('inside the viewport is a trusted press at the element’s centre: moved, pressed, released', async () => {
    const { page, inputs, controls } = fakePage({ locate: { x: 120, y: 300, inView: true } })
    expect(await runner(page).act(intent('tap'))).toBe('done')
    expect(controls()).toEqual(['locate'])
    expect(inputs()).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 120, y: 300 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 120, y: 300, button: 'left', buttons: 1, clickCount: 1 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x: 120, y: 300, button: 'left', buttons: 0, clickCount: 1 } }
    ])
  })

  it('outside the viewport (even after the page brought it into view) is clicked through the page, the rule the CLI uses', async () => {
    const { page, inputs, controls, calls } = fakePage({ locate: { x: -400, y: 300, inView: false }, press: true })
    expect(await runner(page).act(intent('tap'))).toBe('done')
    expect(controls()).toEqual(['locate', 'press'])
    expect(calls.find((c) => c.via === 'control' && c.name === 'press')).toMatchObject({ args: [7] })
    expect(inputs()).toEqual([])
  })

  it('on a node that no longer exists does nothing', async () => {
    const { page, inputs } = fakePage({ locate: null })
    expect(await runner(page).act(intent('tap'))).toBe('gone')
    expect(inputs()).toEqual([])
  })

  it('a point that is not a point (a page answering junk) is no press', async () => {
    const { page, inputs } = fakePage({ locate: { x: 'left', y: Number.NaN, inView: true } })
    expect(await runner(page).act(intent('tap'))).toBe('gone')
    expect(inputs()).toEqual([])
  })
})

describe('focus', () => {
  it('focuses the node, or says it is gone', async () => {
    const found = fakePage({ focus: true })
    expect(await runner(found.page).act(intent('focus'))).toBe('done')
    expect(found.calls).toEqual([{ via: 'control', name: 'focus', args: [7] }])
    const gone = fakePage({ focus: false })
    expect(await runner(gone.page).act(intent('focus'))).toBe('gone')
  })
})

describe('input', () => {
  it('types only what changed, with trusted text: the page selected the changed range, Chrome inserts the new part', async () => {
    const { page, calls, inputs } = fakePage({ edit: { kind: 'text', insert: 'a' } })
    expect(await runner(page).act(intent('input', { value: 'mira' }))).toBe('done')
    expect(calls[0]).toEqual({ via: 'control', name: 'edit', args: [7, 'mira'] })
    expect(inputs()).toEqual([{ method: 'Input.insertText', params: { text: 'a' } }])
  })

  it('a deletion is a trusted Backspace on the selected range', async () => {
    const { page, inputs } = fakePage({ edit: { kind: 'text', insert: '' } })
    expect(await runner(page).act(intent('input', { value: 'mir' }))).toBe('done')
    expect(inputs().map((one) => [one.params.type, one.params.key])).toEqual([
      ['rawKeyDown', 'Backspace'],
      ['keyUp', 'Backspace']
    ])
    expect(inputs().some((one) => one.method === 'Input.insertText')).toBe(false)
  })

  it('a control with no text to type (a date, a range) was set by the page itself: nothing typed', async () => {
    const { page, inputs } = fakePage({ edit: { kind: 'set' } })
    expect(await runner(page).act(intent('input', { value: '2026-11-30' }))).toBe('done')
    expect(inputs()).toEqual([])
  })

  it('the same value types nothing; a field a person cannot type in (disabled, read-only, not a field) is refused', async () => {
    const same = fakePage({ edit: { kind: 'same' } })
    expect(await runner(same.page).act(intent('input', { value: 'x' }))).toBe('same')
    expect(same.inputs()).toEqual([])
    const locked = fakePage({ edit: { kind: 'locked' } })
    expect(await runner(locked.page).act(intent('input', { value: 'x' }))).toBe('refused')
    expect(locked.inputs()).toEqual([])
  })

  it('a field that no longer exists types nothing', async () => {
    const { page, inputs } = fakePage({ edit: null })
    expect(await runner(page).act(intent('input', { value: 'x' }))).toBe('gone')
    expect(inputs()).toEqual([])
  })
})

describe('a key', () => {
  it('Enter is a trusted key with its character, so a form submits as when a person presses it', async () => {
    const { page, inputs, controls } = fakePage({ aim: true })
    expect(await runner(page).act(intent('key', { value: 'Enter' }))).toBe('done')
    expect(controls()).toEqual(['aim'])
    expect(inputs()).toEqual([
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 } }
    ])
  })

  it('every allowed key has its own code; on a Mac an editing key carries its editing command', async () => {
    const { page, inputs } = fakePage({ aim: true })
    const mac = createReplicaIntents(page, { current: () => 3, platform: 'darwin' })
    await mac.act(intent('key', { value: 'Backspace' }))
    await mac.act(intent('key', { aid: 2, value: 'Tab' }))
    await mac.act(intent('key', { aid: 3, value: 'ArrowDown' }))
    const downs = inputs().filter((one) => one.params.type !== 'keyUp')
    expect(downs.map((one) => [one.params.type, one.params.key, one.params.windowsVirtualKeyCode, one.params.commands])).toEqual([
      ['rawKeyDown', 'Backspace', 8, ['deleteBackward']],
      ['rawKeyDown', 'Tab', 9, undefined],
      ['rawKeyDown', 'ArrowDown', 40, ['moveDown']]
    ])
  })

  it('off a Mac no editing command is sent', async () => {
    const { page, inputs } = fakePage({ aim: true })
    await runner(page, { platform: 'linux' }).act(intent('key', { value: 'Backspace' }))
    expect(inputs()[0].params).not.toHaveProperty('commands')
  })

  it('any other key is refused: a phone cannot make the Mac type a shortcut', async () => {
    const { page, calls } = fakePage({ aim: true })
    const intents = runner(page)
    expect(await intents.act(intent('key', { value: 'KeyA' as never }))).toBe('refused')
    expect(await intents.act(intent('key', { value: 'Meta' as never }))).toBe('refused')
    expect(await intents.act(intent('key', {}))).toBe('refused')
    expect(calls).toEqual([])
  })

  it('id 0 presses on the page as it is, without moving the focus', async () => {
    const { page, controls, inputs } = fakePage({ aim: true })
    expect(await runner(page).act(intent('key', { id: 0, value: 'PageDown' }))).toBe('done')
    expect(controls()).toEqual([])
    expect(inputs()).toHaveLength(2)
  })

  it('a key for a node that is gone is not pressed anywhere else', async () => {
    const { page, inputs } = fakePage({ aim: false })
    expect(await runner(page).act(intent('key', { value: 'Enter' }))).toBe('gone')
    expect(inputs()).toEqual([])
  })
})

describe('select', () => {
  it('picks the option by value in the page (input + change), the closest a phone’s choice can be made', async () => {
    const { page, calls, inputs } = fakePage({ choose: 'done' })
    expect(await runner(page).act(intent('select', { value: 'hk' }))).toBe('done')
    expect(calls).toEqual([{ via: 'control', name: 'choose', args: [7, 'hk'] }])
    expect(inputs()).toEqual([])
  })

  it('no such option, or not a select, is refused; a gone node is gone; already chosen is the same', async () => {
    expect(await runner(fakePage({ choose: 'refused' }).page).act(intent('select', { value: 'x' }))).toBe('refused')
    expect(await runner(fakePage({ choose: null }).page).act(intent('select', { value: 'x' }))).toBe('gone')
    expect(await runner(fakePage({ choose: 'same' }).page).act(intent('select', { value: 'x' }))).toBe('same')
  })
})

describe('only the current document, and only while nobody else holds the card', () => {
  it('an intent for another gen does nothing at all', async () => {
    const { page, calls } = fakePage({ locate: { x: 1, y: 1, inView: true } })
    expect(await runner(page, { gen: () => 4 }).act(intent('tap'))).toBe('stale')
    expect(await runner(page, { gen: () => null }).act(intent('tap'))).toBe('stale')
    expect(calls).toEqual([])
  })

  it('a document replaced while the tap was being aimed gets no press', async () => {
    let gen = 3
    const { page, inputs } = fakePage({
      locate: () => {
        gen = 4
        return { x: 10, y: 10, inView: true }
      }
    })
    expect(await runner(page, { gen: () => gen }).act(intent('tap'))).toBe('stale')
    expect(inputs()).toEqual([])
  })

  it('while an agent holds the card nothing is done, even if it took the card mid-intent', async () => {
    const { page, calls } = fakePage({ locate: { x: 10, y: 10, inView: true } })
    const intents = runner(page)
    expect(await intents.act(intent('tap'), () => false)).toBe('held')
    expect(calls).toEqual([])
    let held = false
    const late = fakePage({
      edit: () => {
        held = true
        return { kind: 'text', insert: 'a' }
      }
    })
    expect(await runner(late.page).act(intent('input', { value: 'a' }), () => !held)).toBe('held')
    expect(late.inputs()).toEqual([])
  })
})

describe('order', () => {
  it('one intent at a time, in the order they came: a tap lands before the typing that follows it', async () => {
    let release: () => void = () => undefined
    const pressed = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    const page: ReplicaPage = {
      control: async (name) => {
        order.push(name)
        return name === 'locate' ? { x: 5, y: 5, inView: true } : { kind: 'text', insert: 'q' }
      },
      input: async (method, params) => {
        if (params.type === 'mousePressed') await pressed
        order.push(String(params.type ?? method))
      }
    }
    const intents = runner(page)
    const tap = intents.act(intent('tap'))
    const typed = intents.act(intent('input', { aid: 2, value: 'q' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(order).toEqual(['locate', 'mouseMoved'])
    release()
    await Promise.all([tap, typed])
    expect(order).toEqual(['locate', 'mouseMoved', 'mousePressed', 'mouseReleased', 'edit', 'Input.insertText'])
  })

  it('a page that fails one intent still takes the next', async () => {
    let first = true
    const page: ReplicaPage = {
      control: async () => {
        if (first) {
          first = false
          throw new Error('the world went away')
        }
        return true
      },
      input: vi.fn(async () => undefined)
    }
    const intents = runner(page)
    await expect(intents.act(intent('focus'))).rejects.toThrow('the world went away')
    expect(await intents.act(intent('focus', { aid: 2 }))).toBe('done')
  })

  it('a phone flooding intents faster than the page takes them is told busy past the bound', async () => {
    const never = new Promise<unknown>(() => undefined)
    const page: ReplicaPage = { control: () => never, input: async () => undefined }
    const intents = runner(page)
    for (let aid = 0; aid < REPLICA_INTENTS_PENDING_MAX; aid += 1) void intents.act(intent('focus', { aid }))
    expect(await intents.act(intent('focus', { aid: 999 }))).toBe('busy')
  })
})

describe('a finger on a tile: a point of the element’s box (replica-tiles.ts)', () => {
  const mouse = (inputs: { method: string; params: Record<string, unknown> }[]) =>
    inputs.filter((one) => one.method === 'Input.dispatchMouseEvent').map((one) => one.params)

  it('a tap at fractions is a trusted press at that point of the box, found by the page in viewport points', async () => {
    const { page, inputs, calls } = fakePage({ spot: { x: 170, y: 500, tx: 170, ty: 500, inView: true } })
    expect(await runner(page).act(intent('tap', { fx: 0.5, fy: 0.5 }))).toBe('done')
    expect(calls[0]).toEqual({ via: 'control', name: 'spot', args: [7, 0.5, 0.5, 0.5, 0.5] })
    expect(mouse(inputs())).toEqual([
      { type: 'mouseMoved', x: 170, y: 500 },
      { type: 'mousePressed', x: 170, y: 500, button: 'left', buttons: 1, clickCount: 1 },
      { type: 'mouseReleased', x: 170, y: 500, button: 'left', buttons: 0, clickCount: 1 }
    ])
  })

  it('a point that cannot be brought on screen is not pressed: a frame of another site has no DOM click to fall back on', async () => {
    const { page, inputs, controls } = fakePage({ spot: { x: 10, y: 9000, tx: 10, ty: 9000, inView: false }, press: true })
    expect(await runner(page).act(intent('tap', { fx: 0.5, fy: 0.5 }))).toBe('gone')
    expect(controls()).toEqual(['spot'])
    expect(inputs()).toEqual([])
  })

  it('refuses fractions outside the box, whatever let them through', async () => {
    const { page, inputs, controls } = fakePage({ spot: { x: 1, y: 1, tx: 1, ty: 1, inView: true } })
    expect(await runner(page).act(intent('tap', { fx: 1.2, fy: 0.5 }))).toBe('refused')
    expect(await runner(page).act(intent('drag', { fx: 0.1, fy: 0.5, tx: -0.1, ty: 0.5 }))).toBe('refused')
    expect(await runner(page).act(intent('drag', { fx: 0.1, fy: 0.5 }))).toBe('refused')
    expect(controls()).toEqual([])
    expect(inputs()).toEqual([])
  })

  it('a drag is pressed at its start, moved in steps over about 350 ms with the button held, and released at its end, all trusted', async () => {
    const waits: number[] = []
    const { page, inputs, calls } = fakePage({ spot: { x: 40, y: 500, tx: 300, ty: 500, inView: true } })
    const outcome = await runner(page, { wait: async (ms) => void waits.push(ms) }).act(intent('drag', { fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 }))
    expect(outcome).toBe('done')
    expect(calls[0]).toEqual({ via: 'control', name: 'spot', args: [7, 0.05, 0.5, 0.95, 0.5] })
    const events = mouse(inputs())
    expect(events[0]).toEqual({ type: 'mouseMoved', x: 40, y: 500 })
    expect(events[1]).toEqual({ type: 'mousePressed', x: 40, y: 500, button: 'left', buttons: 1, clickCount: 1 })
    const moves = events.slice(2, -1)
    expect(REPLICA_DRAG_STEPS).toBe(12)
    expect(moves).toHaveLength(REPLICA_DRAG_STEPS)
    expect(moves.every((move) => move.type === 'mouseMoved' && move.button === 'left' && move.buttons === 1)).toBe(true)
    const xs = moves.map((move) => move.x as number)
    expect(xs.every((x, i) => i === 0 || x >= (xs[i - 1] as number))).toBe(true)
    expect(xs.at(-1)).toBe(300)
    expect(events.at(-1)).toEqual({ type: 'mouseReleased', x: 300, y: 500, button: 'left', buttons: 0, clickCount: 1 })
    expect(waits).toHaveLength(REPLICA_DRAG_STEPS)
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeCloseTo(REPLICA_DRAG_MS, 0)
    expect(REPLICA_DRAG_MS).toBeGreaterThanOrEqual(300)
    expect(REPLICA_DRAG_MS).toBeLessThanOrEqual(400)
  })

  it('a drag whose card is taken mid-way lets the button go where it is, so no press is left held', async () => {
    let allowed = true
    const { page, inputs } = fakePage({ spot: { x: 40, y: 500, tx: 300, ty: 500, inView: true } })
    let steps = 0
    const wait = async (): Promise<void> => {
      steps += 1
      if (steps === 3) allowed = false
    }
    const outcome = await runner(page, { wait }).act(intent('drag', { fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 }), () => allowed)
    expect(outcome).toBe('held')
    const events = mouse(inputs())
    expect(events.at(-1)).toMatchObject({ type: 'mouseReleased', buttons: 0 })
    expect(events.filter((event) => event.type === 'mouseMoved').length).toBeLessThan(REPLICA_DRAG_STEPS + 1)
  })

  it('a drag of a gen that is gone presses nothing', async () => {
    const { page, inputs, controls } = fakePage({ spot: { x: 40, y: 500, tx: 300, ty: 500, inView: true } })
    expect(await runner(page, { gen: () => 4 }).act(intent('drag', { fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 }))).toBe('stale')
    expect(controls()).toEqual([])
    expect(inputs()).toEqual([])
  })
})
