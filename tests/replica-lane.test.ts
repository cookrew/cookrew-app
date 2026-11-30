// A CARD PAGE'S HANDS AND EYES NEVER AT ONCE (main/replica/replica-lane.ts).
//
// Measured in real Chrome (replica-tiles-real-chrome.integration.test.ts): a
// screenshot of the card page disturbs trusted input into another site's
// frame, during the capture and for a while after it (100 ms still lost
// events, 300 ms none). So an intent waits for a capture in flight and the
// settle after it, and no capture is taken while an intent is queued or
// running, or just after.
import { describe, expect, it } from 'vitest'
import { createPageLane, REPLICA_CAPTURE_SETTLE_MS, REPLICA_INPUT_QUIET_MS } from '../src/main/replica/replica-lane'

function clock() {
  let now = 0
  return { now: () => now, advance: (ms: number) => void (now += ms) }
}

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

describe('the page lane', () => {
  it('takes a capture while no input is near', async () => {
    const lane = createPageLane({ now: clock().now })
    expect(await lane.capture(async () => 'shot')).toBe('shot')
  })

  it('skips a capture while an input runs, and for a quiet while after it', async () => {
    const time = clock()
    const lane = createPageLane({ now: time.now })
    const input = deferred<void>()
    const running = lane.input(() => input.promise)
    let captured = false
    expect(await lane.capture(async () => (captured = true))).toBeNull()
    input.resolve()
    await running
    expect(await lane.capture(async () => (captured = true))).toBeNull()
    time.advance(REPLICA_INPUT_QUIET_MS)
    expect(await lane.capture(async () => 'shot')).toBe('shot')
    expect(captured).toBe(false)
  })

  it('an input waits for a capture already in flight, and only then touches the page', async () => {
    const lane = createPageLane({ now: clock().now, sleep: async () => undefined })
    const shot = deferred<string>()
    const order: string[] = []
    const capturing = lane.capture(async () => {
      order.push('capture start')
      const data = await shot.promise
      order.push('capture end')
      return data
    })
    const input = lane.input(async () => void order.push('input'))
    await Promise.resolve()
    expect(order).toEqual(['capture start'])
    shot.resolve('x')
    await Promise.all([capturing, input])
    expect(order).toEqual(['capture start', 'capture end', 'input'])
  })

  it('an input right after a capture waits for the page to settle first; one long after goes at once', async () => {
    const time = clock()
    const slept: number[] = []
    const lane = createPageLane({ now: time.now, sleep: async (ms) => void slept.push(ms) })
    await lane.capture(async () => 'shot')
    time.advance(30)
    await lane.input(async () => undefined)
    expect(slept).toEqual([REPLICA_CAPTURE_SETTLE_MS - 30])
    time.advance(REPLICA_INPUT_QUIET_MS)
    await lane.capture(async () => 'shot')
    time.advance(REPLICA_CAPTURE_SETTLE_MS)
    await lane.input(async () => undefined)
    expect(slept).toHaveLength(1)
  })

  it('a capture that fails still lets the input through, and an input that fails still ends its hold', async () => {
    const time = clock()
    const lane = createPageLane({ now: time.now })
    await expect(lane.capture(async () => Promise.reject(new Error('page gone')))).rejects.toThrow('page gone')
    await expect(lane.input(async () => Promise.reject(new Error('refused')))).rejects.toThrow('refused')
    time.advance(REPLICA_INPUT_QUIET_MS)
    expect(await lane.capture(async () => 'shot')).toBe('shot')
  })

  it('the quiet is short: a tile is late by a fraction of a second, never by a whole gesture more', () => {
    expect(REPLICA_INPUT_QUIET_MS).toBeGreaterThanOrEqual(100)
    expect(REPLICA_INPUT_QUIET_MS).toBeLessThanOrEqual(500)
  })
})
