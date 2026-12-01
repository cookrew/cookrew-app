// THE MAC'S DOCUMENT SCROLLS, TAKEN OUT OF ITS BATCHES (replica/replica-scroll-echo.ts).
//
// The finger scrolls the copy natively and every position it sends comes back
// from the Mac a round trip later. Drawing any of those back moves the page
// under the finger (owner, 2026-12-01: 划不动): not only the last position sent,
// every position sent within ECHO_MS. A position the copy did not send (an agent
// scrolling the Mac) is the Mac's own and is applied, at once, by the run, never
// by rrweb (which scrolls a live copy with behavior "smooth", so the position
// read after a batch is not the one it is heading for).
import { describe, expect, it } from 'vitest'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { ECHO_MS, ECHO_PX, documentScrollOf, initialOffsetOf, splitDocumentScroll } from '../src/renderer/src/replica/replica-scroll-echo'

const DOC = 1
const isDocument = (id: number): boolean => id === DOC
const scroll = (id: number, y: number, x = 0): RecordedEvent => ({ type: 3, timestamp: 1, data: { source: 3, id, x, y } })
const text: RecordedEvent = { type: 3, timestamp: 1, data: { source: 0, texts: [{ id: 9, value: 'x' }], attributes: [], removes: [], adds: [] } }

describe('the rule', () => {
  it('is 2 px and 600 ms, as before', () => {
    expect([ECHO_PX, ECHO_MS]).toEqual([2, 600])
  })
})

describe('splitDocumentScroll', () => {
  it('takes the echo of the position the copy just sent out, and applies nothing', () => {
    const out = splitDocumentScroll([text, scroll(DOC, 400)], isDocument, [{ x: 0, y: 400 }])
    expect(out).toEqual({ events: [text], scroll: null })
  })

  it('takes the echo of an EARLIER position of the same gesture too (the jump back under the finger)', () => {
    const sent = [
      { x: 0, y: 120 },
      { x: 0, y: 260 },
      { x: 0, y: 400 }
    ]
    expect(splitDocumentScroll([scroll(DOC, 120)], isDocument, sent)).toEqual({ events: [], scroll: null })
    expect(splitDocumentScroll([scroll(DOC, 261)], isDocument, sent)).toEqual({ events: [], scroll: null })
  })

  it('a position the copy did not send is the Mac\'s own: taken out for the run to apply, not rrweb', () => {
    const out = splitDocumentScroll([scroll(DOC, 1500), text], isDocument, [{ x: 0, y: 400 }])
    expect(out).toEqual({ events: [text], scroll: { x: 0, y: 1500 } })
  })

  it('3 px away is not an echo', () => {
    expect(splitDocumentScroll([scroll(DOC, 403)], isDocument, [{ x: 0, y: 400 }]).scroll).toEqual({ x: 0, y: 403 })
    expect(splitDocumentScroll([scroll(DOC, 400, 3)], isDocument, [{ x: 0, y: 400 }]).scroll).toEqual({ x: 3, y: 400 })
  })

  it('with nothing sent lately every document scroll is applied', () => {
    expect(splitDocumentScroll([scroll(DOC, 400)], isDocument, []).scroll).toEqual({ x: 0, y: 400 })
  })

  it('only the last document scroll of a batch counts: where the Mac ended', () => {
    // An agent scrolled, then the finger's position reached the Mac: the Mac ended at the finger's.
    expect(splitDocumentScroll([scroll(DOC, 3000), scroll(DOC, 400)], isDocument, [{ x: 0, y: 400 }])).toEqual({ events: [], scroll: null })
    // The finger's echo, then an agent: the Mac ended at the agent's.
    expect(splitDocumentScroll([scroll(DOC, 400), scroll(DOC, 3000)], isDocument, [{ x: 0, y: 400 }])).toEqual({ events: [], scroll: { x: 0, y: 3000 } })
  })

  it("an element's own scroll is rrweb's to draw, echo or not", () => {
    const inner = scroll(44, 400)
    expect(splitDocumentScroll([inner], isDocument, [{ x: 0, y: 400 }])).toEqual({ events: [inner], scroll: null })
  })

  it('leaves the batch it was given as it was', () => {
    const batch = Object.freeze([text, scroll(DOC, 900)]) as readonly RecordedEvent[]
    splitDocumentScroll(batch, isDocument, [])
    expect(batch).toHaveLength(2)
  })
})

describe('documentScrollOf', () => {
  it('reads a document scroll change, and nothing else', () => {
    expect(documentScrollOf(scroll(DOC, 5, 2), isDocument)).toEqual({ x: 2, y: 5 })
    expect(documentScrollOf(scroll(44, 5), isDocument)).toBeNull()
    expect(documentScrollOf(text, isDocument)).toBeNull()
    expect(documentScrollOf({ type: 3, timestamp: 1, data: { source: 3, id: DOC, y: Number.NaN } }, isDocument)).toBeNull()
  })
})

describe('initialOffsetOf', () => {
  it("is the full snapshot's own scroll position, where the Mac's page was", () => {
    const full = { type: 2, timestamp: 1, data: { node: {}, initialOffset: { left: 3, top: 2400 } } }
    expect(initialOffsetOf([{ type: 4, timestamp: 1 }, full])).toEqual({ x: 3, y: 2400 })
    expect(initialOffsetOf([{ type: 4, timestamp: 1 }])).toBeNull()
    expect(initialOffsetOf([{ type: 2, timestamp: 1, data: { node: {} } }])).toBeNull()
  })
})
