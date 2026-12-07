// native/app's tests run as several processes and CI jobs: every test exactly
// once, slices balanced, and only a named failure retried.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseResults, partition, pickShard, runPattern } from '../scripts/native-test-shards.mjs'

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
    expect(parseResults(out)).toEqual({
      passed: { TestA: 1.25, TestC: 0 },
      failed: ['TestB'],
      seconds: { TestA: 1.25, TestB: 0.2, TestC: 0 }
    })
  })
})

// The gate and CI balance native/app's processes with this file (--weights); while it
// was missing they split by count and one process ran 2.4x as long as another.
describe('native/app/test-times.json', () => {
  const file = path.join(__dirname, '..', 'native', 'app', 'test-times.json')

  it('is there, and maps test names to seconds', () => {
    const weights = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const entries = Object.entries(weights)
    expect(entries.length).toBeGreaterThan(300)
    for (const [name, seconds] of entries) {
      expect(name).toMatch(/^(Test|Fuzz|Example)\w*$/)
      expect(typeof seconds === 'number' && seconds >= 0).toBe(true)
    }
  })

  it('names tests that still exist: a weight for nothing balances nothing', () => {
    const weights = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>
    const sources = readdirSync(path.dirname(file))
      .filter((f) => f.endsWith('_test.go'))
      .map((f) => readFileSync(path.join(path.dirname(file), f), 'utf8'))
      .join('\n')
    const declared = new Set([...sources.matchAll(/^func ((?:Test|Fuzz|Example)\w*)\(/gm)].map((m) => m[1]))
    const stale = Object.keys(weights).filter((n) => !declared.has(n))
    expect(stale.length / Object.keys(weights).length).toBeLessThan(0.1)
  })
})
