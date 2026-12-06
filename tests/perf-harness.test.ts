import { describe, expect, it } from 'vitest'
import { measureWithin, type Sample } from './perf/perf-harness'

// A run whose sample times are scripted: each batch is a warm-up plus SAMPLES runs.
function scripted(batches: number[][], structural = (_i: number) => ({ writes: 1 })): () => Sample<{ writes: number }> {
  const queue = batches.flatMap((batch) => [0, ...batch])
  let i = 0
  return () => {
    const elapsed = queue[i] ?? 0
    const fact = structural(i)
    i += 1
    return { elapsed, structural: fact }
  }
}

const calm = (n: number): number[] => Array.from({ length: n }, () => 0.5)
const stalled = (n: number): number[] => Array.from({ length: n }, (_, i) => (i < 3 ? 12 : 0.5))

describe('measureWithin: the best of a few batches, for a runner that stalls', () => {
  it('stops at the first batch inside the budget', async () => {
    const run = scripted([calm(10), stalled(10)])
    const m = await measureWithin('calm first', run, { p95: 9 }, { samples: 10, batches: 3, scale: 1 })
    expect(m.batches).toBe(1)
    expect(m.stats.p95).toBeLessThanOrEqual(9)
  })

  it('a stall in one batch is measured again: the calm batch is the one judged', async () => {
    const run = scripted([stalled(10), calm(10)])
    const m = await measureWithin('stall then calm', run, { p95: 9 }, { samples: 10, batches: 3, scale: 1 })
    expect(m.batches).toBe(2)
    expect(m.stats.p95).toBeLessThanOrEqual(9)
  })

  it('a slowdown in every batch stays over the budget: the regression is not hidden', async () => {
    const slow = (n: number): number[] => Array.from({ length: n }, () => 12)
    const run = scripted([slow(10), slow(10), slow(10)])
    const m = await measureWithin('always slow', run, { p95: 9 }, { samples: 10, batches: 3, scale: 1 })
    expect(m.batches).toBe(3)
    expect(m.stats.p95).toBeGreaterThan(9)
  })

  it('keeps every batch\'s structural facts, so one wrong fact anywhere still fails expectEvery', async () => {
    // The stalled first batch also wrote twice once: that fact must survive the retry.
    const run = scripted([stalled(10), calm(10)], (i) => ({ writes: i === 3 ? 2 : 1 }))
    const m = await measureWithin('facts kept', run, { p95: 9 }, { samples: 10, batches: 3, scale: 1 })
    expect(m.structurals).toHaveLength(20)
    expect(new Set(m.structurals.map((s) => s.writes))).toEqual(new Set([1, 2]))
  })
})
