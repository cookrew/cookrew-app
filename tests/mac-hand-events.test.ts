// THE EVENTS THE MAC'S HAND BUILDS (main/mac-bridge.ts · MAC_INPUT_SCRIPT). The real script,
// run here with macOS replaced: no CGEvent exists, so nothing can reach a screen or raise the
// system's question, and it runs on every machine. The clock is the test's.
import { describe, expect, it } from 'vitest'
import { MAC_INPUT_SCRIPT, type MacOp } from '../src/main/mac-bridge'

interface Built {
  readonly type: number
  readonly x: number
  readonly y: number
  clicks: number
  readonly button: number
}

const PRESS = 1
const RELEASE = 2
const DRAGGED = 6
const DOUBLE_CLICK_SECONDS = 0.5

/** Runs each op at its time (ms) through the script, and gives back what it built and what it posted. */
function handRun(steps: ReadonlyArray<readonly [number, MacOp]>, dry: boolean): { built: Built[]; posted: Built[]; said: string[] } {
  const built: Built[] = []
  const posted: Built[] = []
  const said: string[] = []
  const waiting = [...steps]
  let now = 0
  const stdin = {
    get availableData() {
      const next = waiting.shift()
      if (!next) return { length: '0', text: '' }
      now = next[0]
      const text = `${JSON.stringify({ ...next[1], dry })}\n`
      return { length: String(text.length), text }
    }
  }
  const mac = Object.assign((text: string) => ({ dataUsingEncoding: () => text }), {
    NSFileHandle: { fileHandleWithStandardInput: stdin, fileHandleWithStandardOutput: { writeData: (text: string) => void said.push(text.trim()) } },
    NSString: { alloc: { initWithDataEncoding: (data: { text: string }) => ({ js: data.text }) } },
    NSUTF8StringEncoding: 4,
    NSEvent: { doubleClickInterval: DOUBLE_CLICK_SECONDS },
    CGSessionCopyCurrentDictionary: () => ({}),
    CGEventCreateMouseEvent: (_source: null, type: number, at: { x: number; y: number }, button: number): Built => {
      const event = { type, x: at.x, y: at.y, clicks: 0, button }
      built.push(event)
      return event
    },
    CGEventSetIntegerValueField: (event: Built, field: number, value: number) => {
      if (field === 1) event.clicks = value
    },
    CGEventPost: (_tap: number, event: Built) => void posted.push(event)
  })
  const objc = { import: () => undefined, bindFunction: () => undefined, deepUnwrap: (value: unknown) => value }
  new Function('ObjC', '$', 'Ref', 'delay', 'Date', MAC_INPUT_SCRIPT)(objc, mac, () => [], () => undefined, { now: () => now })
  return { built, posted, said }
}

const click = (x: number, y: number, count?: number): MacOp => ({ op: 'click', x, y, ...(count ? { count } : {}) })
const states = (steps: ReadonlyArray<readonly [number, MacOp]>, type = PRESS): number[] =>
  handRun(steps, true).built.filter((event) => event.type === type).map((event) => event.clicks)

describe("the click state of the hand's presses", () => {
  it('dry, it builds the events and posts none', () => {
    const { built, posted, said } = handRun([[0, click(10, 10)]], true)
    expect(built.map((event) => event.type)).toEqual([5, PRESS, RELEASE])
    expect(posted).toEqual([])
    expect(said).toEqual(['ok'])
  })

  it('one, two and three presses on one spot are a single, a double and a triple click; a fourth stays a triple', () => {
    const row: Array<[number, MacOp]> = [[0, click(10, 10)], [200, click(12, 11)], [400, click(10, 10)], [600, click(10, 10)]]
    expect(states(row)).toEqual([1, 2, 3, 3])
    expect(states(row, RELEASE)).toEqual([1, 2, 3, 3])
  })

  it('two presses far apart in time or in place are two single clicks', () => {
    expect(states([[0, click(10, 10)], [501, click(10, 10)]])).toEqual([1, 1])
    expect(states([[0, click(10, 10)], [200, click(20, 10)]])).toEqual([1, 1])
  })

  it("the viewer's own count stands, however late or far its press came", () => {
    expect(states([[0, click(10, 10)], [3000, click(30, 10, 2)], [3200, click(30, 10)]])).toEqual([1, 2, 3])
  })

  it('a press held and moved carries its count to the release, and a drag starts a new row', () => {
    const drag: Array<[number, MacOp]> = [
      [0, click(10, 10)],
      [200, { op: 'down', x: 10, y: 10 }],
      [250, { op: 'move', x: 60, y: 10 }],
      [300, { op: 'up', x: 10, y: 10 }],
      [350, click(10, 10)]
    ]
    expect(states(drag)).toEqual([1, 2, 1])
    expect(states(drag, DRAGGED)).toEqual([2])
    expect(states(drag, RELEASE)).toEqual([1, 2, 1])
  })

  it('a right click is the right button down and up where it was, and ends a row of clicks', () => {
    const { built, posted } = handRun([[0, click(10, 10)], [100, { op: 'click', x: 10, y: 10, button: 'right' }], [200, click(10, 10)]], true)
    expect(posted).toEqual([])
    expect(built.slice(3, 6)).toEqual([
      { type: 5, x: 10, y: 10, clicks: 1, button: 0 },
      { type: 3, x: 10, y: 10, clicks: 1, button: 1 },
      { type: 4, x: 10, y: 10, clicks: 1, button: 1 }
    ])
    expect(built[7]).toMatchObject({ type: PRESS, clicks: 1, button: 0 })
  })

  it('a button still held when the hand leaves comes up with the count it went down with', () => {
    const { built } = handRun([[0, { op: 'down', x: 5, y: 5, count: 2 }]], true)
    expect(built[built.length - 1]).toMatchObject({ type: RELEASE, x: 5, y: 5, clicks: 2 })
  })
})
