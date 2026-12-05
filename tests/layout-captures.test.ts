// One DOMSnapshot per card, shared by every phone (main/layout/layout-captures.ts), and the pre-stringify size
// bound (layout-capture.ts · estimateJson).
import { describe, expect, it } from 'vitest'
import { captureSnapshot } from '../src/main/layout/layout-captures'
import { estimateJson } from '../src/main/layout/layout-capture'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'
import { LAYOUT_LIST_MIN_MS, listWaitMs } from '../src/main/layout/layout-session'
import { LAYOUT_LIST_MAX } from '../src/shared/layout-wire'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function fakeCdp(): { cdp: ReplicaCdp; calls: () => number } {
  let calls = 0
  const cdp: ReplicaCdp = {
    send: async (method) => {
      if (method === 'DOMSnapshot.captureSnapshot') {
        calls += 1
        await sleep(5)
        return { answer: calls }
      }
      return undefined
    },
    on: () => undefined,
    off: () => undefined
  }
  return { cdp, calls: () => calls }
}

describe('one capture per card', () => {
  it('two phones asking at once share one capture', async () => {
    const { cdp, calls } = fakeCdp()
    const [a, b] = await Promise.all([captureSnapshot(cdp, ['display']), captureSnapshot(cdp, ['display'])])
    expect(calls()).toBe(1)
    expect(a).toBe(b)
  })

  it('after it ends, the next ask captures again', async () => {
    const { cdp, calls } = fakeCdp()
    await captureSnapshot(cdp, ['display'])
    await captureSnapshot(cdp, ['display'])
    expect(calls()).toBe(2)
  })
})

describe('whole lists are spaced', () => {
  it('one a second per session, at most; a later ask waits for the end of the spacing', () => {
    expect(listWaitMs(1000, 1000)).toBe(LAYOUT_LIST_MIN_MS)
    expect(listWaitMs(1000, 1500)).toBe(500)
    expect(listWaitMs(1000, 5000)).toBe(0)
  })
})

describe('a list too big for the wire is known before it is stringified', () => {
  it('a string over the limit is over it; a small list is not', () => {
    expect(estimateJson({ a: 'x'.repeat(LAYOUT_LIST_MAX + 10) })).toBeGreaterThan(LAYOUT_LIST_MAX)
    expect(estimateJson({ e: [{ n: 1, o: [[6, 0, 0, 10, 10, 'hello']] }] })).toBeLessThan(1000)
  })
})
