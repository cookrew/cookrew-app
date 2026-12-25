// A NUMBER THAT MOVED AGAINST THE NIGHTS BEFORE, AFTER THE RUNNER'S OWN SPEED IS OUT.
import { describe, expect, it } from 'vitest'
import { compare, median, readReport } from '../scripts/perf-compare.mjs'

const night = (p: Record<string, number>) => readReport(Object.entries(p).map(([name, p50]) => JSON.stringify({ name, p50 })).join('\n'))
const nights = (o: Record<string, number>) => [night(o), night(o), night(o)]

describe('perf-compare', () => {
  it('reads one line per measurement, the last of a name winning, skipping junk', () => {
    const r = readReport(['{"name":"a","p50":1}', 'not json', '', '{"name":"a","p50":2}', '{"name":"b"}'].join('\n'))
    expect([...r.keys()]).toEqual(['a'])
    expect(r.get('a')?.p50).toBe(2)
  })

  it('says nothing when tonight is the same, or the whole runner is slower by one factor', () => {
    expect(compare(night({ a: 100, b: 200, c: 300 }), nights({ a: 100, b: 200, c: 300 }))).toEqual([])
    // Every number 2x: the runner, not the code.
    expect(compare(night({ a: 200, b: 400, c: 600 }), nights({ a: 100, b: 200, c: 300 }))).toEqual([])
  })

  it('names the one that moved, as its multiple of the nights before, once the runner is divided out', () => {
    const moved = compare(night({ a: 200, b: 800, c: 600 }), nights({ a: 100, b: 200, c: 300 }))
    // Runner 2x -> a 320 is even; b 800 is 2.4x its 400 after the divider.
    expect(moved.map((m) => m.name)).toEqual(['b'])
    expect(moved[0].ratio).toBeCloseTo(2, 1)
  })

  it('only compares what every night measured, and takes the median', () => {
    expect(compare(night({ a: 900, b: 100 }), [night({ a: 100, b: 200 }), night({ a: 100 }), night({ a: 100, b: 200 })])).toEqual([])
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
    expect(median([])).toBeNull()
  })
})
