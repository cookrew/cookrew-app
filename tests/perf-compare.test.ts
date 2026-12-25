// A NUMBER THAT MOVED AGAINST THE NIGHTS BEFORE, AFTER THE RUNNER'S OWN SPEED IS OUT.
import { describe, expect, it } from 'vitest'
import { compare, FLOOR_MS, headline, median, readReport } from '../scripts/perf-compare.mjs'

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

  // 2026-12-16: a fast runner, a number that stood still, "1.59x".
  it('is silent about a difference under half a millisecond, whatever multiple it makes', () => {
    const before = nights({ small: 0.417, a: 10, b: 20, c: 30 })
    expect(compare(night({ small: 0.436, a: 6.6, b: 13.2, c: 19.8 }), before)).toEqual([])
    expect(compare(night({ small: 0.9, a: 10, b: 20, c: 30 }), before)).toEqual([])
    expect(compare(night({ small: 0.417 + FLOOR_MS + 0.01, a: 10, b: 20, c: 30 }), before).map((m) => m.name)).toEqual(['small'])
  })

  it('only compares what every night measured, and takes the median', () => {
    expect(compare(night({ a: 900, b: 100 }), [night({ a: 100, b: 200 }), night({ a: 100 }), night({ a: 100, b: 200 })])).toEqual([])
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
    expect(median([])).toBeNull()
  })

  it('says how many it compared, and never "in line" of nothing', () => {
    const before = nights({ a: 100, b: 200 })
    expect(headline(night({ a: 100, b: 200 }), before)).toBe('perf-compare: in line, 2 of 2 measurement(s) compared with the 3 night(s) before')
    expect(headline(night({ a: 100, b: 200, renamed: 5 }), before)).toContain('in line, 2 of 3 ')
    for (const none of [night({ renamed: 5 }), night({})]) {
      expect(headline(none, before)).toContain('NOTHING COMPARED')
      expect(headline(none, before)).not.toContain('in line')
    }
  })
})
