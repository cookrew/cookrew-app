// native/app's tests run as several processes and CI jobs: every test exactly
// once, slices balanced, and only a named failure retried.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHeadStart, parseResults, partition, pickShard, runPattern } from '../scripts/native-test-shards.mjs'

const ROOT = path.resolve(__dirname, '..')

const names = Array.from({ length: 23 }, (_, i) => `Test${String.fromCharCode(65 + i)}`)

describe('partition', () => {
  it('puts every name in exactly one slice', () => {
    for (const count of [1, 2, 4, 7]) {
      const parts = partition(names, count)
      expect(parts).toHaveLength(count)
      expect(parts.flat().sort()).toEqual([...names].sort())
    }
  })

  it('balances by count without weights', () => {
    const sizes = partition(names, 4).map((p) => p.length)
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
  })

  it('balances by time with weights: one heavy test gets a slice to itself', () => {
    const weights = Object.fromEntries(names.map((n) => [n, 1]))
    weights.TestA = 22
    const parts = partition(names, 2, weights)
    expect(parts.find((p) => p.includes('TestA'))).toEqual(['TestA'])
  })

  it('gives a test missing from the weights the median weight, not zero', () => {
    const weights = { TestA: 10, TestB: 10, TestC: 10 }
    const parts = partition(['TestA', 'TestB', 'TestC', 'TestNew'], 2, weights)
    expect(parts.map((p) => p.length).sort()).toEqual([2, 2])
  })

  it('is the same on every runner: the slice depends on the names, not their order', () => {
    expect(partition([...names].reverse(), 3)).toEqual(partition(names, 3))
  })
})

describe('pickShard', () => {
  it('the shards of a run cover every test once', () => {
    const seen = [1, 2, 3].flatMap((i) => pickShard(names, i, 3))
    expect(seen.sort()).toEqual([...names].sort())
  })

  it('refuses a shard outside the run', () => {
    expect(() => pickShard(names, 0, 3)).toThrow()
    expect(() => pickShard(names, 4, 3)).toThrow()
  })

  // CI's first race job tests every other package before native/app: without
  // a head start it finished minutes after the second (605 s against 408 s).
  it('gives the job with a head start less of the package, so both finish together', () => {
    const weights = Object.fromEntries(names.map((n) => [n, 1]))
    const plain = [1, 2].map((i) => pickShard(names, i, 2, weights).length)
    const ahead = [1, 2].map((i) => pickShard(names, i, 2, weights, [9]).length)
    expect(Math.abs(plain[0] - plain[1])).toBeLessThanOrEqual(1)
    expect(ahead[0] + 9).toBeGreaterThanOrEqual(ahead[1] - 1)
    expect(ahead[0] + 9).toBeLessThanOrEqual(ahead[1] + 1)
    expect([1, 2].flatMap((i) => pickShard(names, i, 2, weights, [9])).sort()).toEqual([...names].sort())
  })
})

describe('parseHeadStart', () => {
  it('turns wall seconds per job into test-seconds for its processes', () => {
    expect(parseHeadStart('115,0', 3)).toEqual([345, 0])
    expect(parseHeadStart('', 3)).toEqual([])
  })

  it('refuses what is not seconds', () => {
    expect(() => parseHeadStart('soon', 3)).toThrow()
    expect(() => parseHeadStart('-1', 3)).toThrow()
  })
})

// The weights CI passes (--weights) must exist: until 12-07 ci.yml named a
// native/app/test-times.json that was never committed, so every job split
// the package by count and the -race jobs ended minutes apart.
describe('the committed weights', () => {
  it.each(['native/app/test-times.json', 'native/app/test-times-race.json'])('%s names hundreds of tests with seconds', (file) => {
    const weights = JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as Record<string, number>
    expect(Object.keys(weights).length).toBeGreaterThan(300)
    expect(Object.values(weights).every((s) => typeof s === 'number' && s > 0)).toBe(true)
  })

  it('is what ci.yml passes, per mode', () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toContain("--weights native/app/test-times${{ matrix.mode == 'race' && '-race' || '' }}.json")
    expect(existsSync(path.join(ROOT, 'native/app/test-times-race.json'))).toBe(true)
  })
})

describe('runPattern', () => {
  it('matches exactly the names, anchored, so TestA does not take TestAB', () => {
    const re = new RegExp(runPattern(['TestA', 'TestB']))
    expect(re.test('TestA')).toBe(true)
    expect(re.test('TestAB')).toBe(false)
  })
})

describe('parseResults', () => {
  it('reads top-level results and leaves subtests to their parent', () => {
    const out = [
      '=== RUN   TestA',
      '--- PASS: TestA (1.25s)',
      '=== RUN   TestB',
      '    --- FAIL: TestB/sub (0.10s)',
      '--- FAIL: TestB (0.20s)',
      '--- SKIP: TestC (0.00s)',
      'FAIL'
    ].join('\n')
    expect(parseResults(out)).toEqual({ passed: { TestA: 1.25, TestC: 0 }, failed: ['TestB'] })
  })
})
