// Perf 2026-12-25: one synchronous pass over every card held the main thread
// for the whole pass (2 to 8 s for the first idle-sleep sweep of a run). A
// paced pass does the same work and lets go of the thread on the way.
import { describe, expect, it } from 'vitest'
import { pacedLine, pacedMap } from '../src/main/paced'

describe('a paced pass', () => {
  it('gives every item its answer, in order, with its place', async () => {
    const out = await pacedMap(['a', 'b', 'c'], (item, index) => `${index}:${item}`, { pause: async () => undefined })
    expect(out).toEqual(['0:a', '1:b', '2:c'])
    expect(await pacedMap([], () => 1)).toEqual([])
  })

  it('lets go of the thread between two items once it has held it long enough, and counts again from there', async () => {
    let clock = 0
    const pauses: number[] = []
    // Each item costs what it says; the thread is let go after 8.
    const costs = [3, 3, 3, 1, 9, 1, 8, 20, 9]
    const out = await pacedMap(costs, (cost, index) => ((clock += cost), index), {
      holdMs: 8,
      now: () => clock,
      pause: async () => void pauses.push(clock)
    })
    expect(out).toEqual(costs.map((_, index) => index))
    // 3+3+3 = 9 → let go; 1+9 = 10 → let go; 1+8 = 9 → let go; 20 → let go; the last item is not followed by one.
    expect(pauses).toEqual([9, 19, 28, 48])
  })

  it('a quick pass is one hold: nothing is given up', async () => {
    let clock = 0
    let pauses = 0
    await pacedMap(Array.from({ length: 200 }, () => 0.03), (cost) => (clock += cost), {
      holdMs: 8,
      now: () => clock,
      pause: async () => void (pauses += 1)
    })
    expect(pauses).toBe(0)
  })

  it('what else waits for the thread runs between the items of a slow pass', async () => {
    const order: string[] = []
    const spin = (ms: number): void => {
      const until = performance.now() + ms
      while (performance.now() < until) {
        // Hold the thread, as a cold read does.
      }
    }
    setImmediate(() => order.push('other work'))
    await pacedMap(['first', 'second', 'third'], (item) => (spin(3), order.push(item)), { holdMs: 2 })
    expect(order).toEqual(['first', 'other work', 'second', 'third'])
  })
})

// Perf 2026-12-25: the app asked for the history of every card as it connected. The asks came in
// one piece and each answer was a cold read: 1.3 s with no turn of the loop between them.
describe('a paced line', () => {
  const spin = (ms: number): void => {
    const until = performance.now() + ms
    while (performance.now() < until) {
      // Hold the thread, as a cold read does.
    }
  }

  it('answers every caller with its own work, in the order asked', async () => {
    const line = pacedLine({ pause: async () => undefined })
    const order: string[] = []
    const answers = await Promise.all(['a', 'b', 'c'].map((item) => line(() => (order.push(item), item.toUpperCase()))))
    expect(answers).toEqual(['A', 'B', 'C'])
    expect(order).toEqual(['a', 'b', 'c'])
  })

  it('lets go of the thread between two pieces once it has held it long enough, and counts again from there', async () => {
    let clock = 0
    const pauses: number[] = []
    const line = pacedLine({ holdMs: 8, now: () => clock, pause: async () => void pauses.push(clock) })
    const costs = [3, 3, 3, 1, 9, 1, 8, 20, 9]
    const done = await Promise.all(costs.map((cost, index) => line(() => ((clock += cost), index))))
    expect(done).toEqual(costs.map((_, index) => index))
    // 3+3+3 = 9 → let go; 1+9 = 10 → let go; 1+8 = 9 → let go; 20 → let go; nothing follows the last piece.
    expect(pauses).toEqual([9, 19, 28, 48])
  })

  it('a piece asked for alone does not wait for the loop, however long the line held the thread before', async () => {
    let clock = 0
    let pauses = 0
    const line = pacedLine({ holdMs: 8, now: () => clock, pause: async () => void (pauses += 1) })
    await line(() => (clock += 50))
    await line(() => (clock += 50))
    await line(() => (clock += 50))
    expect(pauses).toBe(0)
  })

  it('a piece that throws fails its own caller, and the line goes on', async () => {
    const line = pacedLine({ pause: async () => undefined })
    const failed = line<number>(() => {
      throw new Error('this ledger is not readable')
    })
    const next = line(() => 7)
    await expect(failed).rejects.toThrow('this ledger is not readable')
    expect(await next).toBe(7)
  })

  it('what else waits for the thread runs between the pieces asked for together', async () => {
    const order: string[] = []
    const line = pacedLine({ holdMs: 2 })
    setImmediate(() => order.push('other work'))
    await Promise.all(['first', 'second', 'third'].map((item) => line(() => (spin(3), order.push(item)))))
    expect(order).toEqual(['first', 'other work', 'second', 'third'])
  })
})
