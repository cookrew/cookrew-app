import { describe, expect, it } from 'vitest'
import { measureWithin, withinBudget, type Measured, type Sample } from './perf/perf-harness'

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

// Test Line #11 (2026-12-07): a budget with a p98 (or p50) limit as well as a p95.
const batch = (p50: number, p95: number, p98: number): Measured<{ ok: boolean }> => ({
  name: 'b',
  stats: { count: 40, p50, p95, p98, max: p98, mean: p50, min: 0 } as Measured<{ ok: boolean }>['stats'],
  structurals: [{ ok: true }]
})

describe('withinBudget judges the batch inside every limit, not the lowest p95', () => {
  it('batch 2 passes every limit, batch 1 has the lower p95 but breaks p98: batch 2 is judged', async () => {
    const seq = [batch(1, 10, 60), batch(1, 11, 40)]
    const m = await withinBudget(async (i) => seq[i], { p95: 12, p98: 50 }, { batches: 3, scale: 1 })
    expect(m.batches).toBe(2)
    expect(m.stats.p98).toBe(40)
    expect(m.stats.p95).toBe(11)
  })

  it('a p50 limit counts the same way', async () => {
    const seq = [batch(9, 5, 6), batch(2, 7, 8)]
    const m = await withinBudget(async (i) => seq[i], { p50: 3, p95: 10, p98: 12 }, { batches: 3, scale: 1 })
    expect(m.stats.p50).toBe(2)
  })

  it('when none passes, the one closest to its budget is judged (its worst limit), and it still fails', async () => {
    // p98 limit 50: batch 1 is 1.6x over on p98; batch 2 is 1.1x over on p95 and fine on p98.
    const seq = [batch(1, 10, 80), batch(1, 13.2, 45), batch(1, 30, 30)]
    const m = await withinBudget(async (i) => seq[i], { p95: 12, p98: 50 }, { batches: 3, scale: 1 })
    expect(m.batches).toBe(3)
    expect(m.stats.p95).toBe(13.2)
    expect(m.stats.p95).toBeGreaterThan(12)
  })
})
