// A PR RUNS ITS OWN TESTS; A RELEASE'S RUN, AND MAIN, RUN EVERYTHING (owner 12-05).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { FULL_NATIVE, ciScope } from '../scripts/ci-scope.mjs'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }

const pr = (changed: string[] | null, baseRef = 'dev') => ciScope({ event: 'pull_request', ref: 'refs/pull/1/merge', baseRef, changed })
const devPush = (changed: string[] | null) => ciScope({ event: 'push', ref: 'refs/heads/dev', changed })

describe('ciScope', () => {
  it('runs everything for the release gate, main, and a PR into main', () => {
    expect(ciScope({ event: 'workflow_dispatch', ref: 'refs/heads/gate/abc', changed: ['README.md'] }).full).toBe(true)
    expect(ciScope({ event: 'push', ref: 'refs/heads/main', changed: ['README.md'] }).full).toBe(true)
    expect(pr(['README.md'], 'main').full).toBe(true)
    expect(ciScope({ event: 'workflow_dispatch', ref: 'refs/heads/gate/abc', changed: [] }).nativeMatrix).toEqual(FULL_NATIVE)
  })

  it('runs everything when the changes cannot be told', () => {
    expect(devPush(null).full).toBe(true)
  })

  it('runs the related tests for a PR into dev and a push to dev', () => {
    expect(pr(['src/renderer/src/App.tsx']).full).toBe(false)
    expect(devPush(['src/main/store.ts']).full).toBe(false)
  })

  it('adds the plain native suite, never -race, when native or src changed', () => {
    expect(pr(['native/app/board.go']).nativeMatrix).toEqual([FULL_NATIVE[0]])
    expect(pr(['src/renderer/src/zoom/ZoomView.tsx']).nativeMatrix).toEqual([{ os: 'macos-latest', mode: 'test', shard: 1, of: 1 }])
    expect(pr(['docs-site/x.md', 'relay/src/a.ts']).nativeMatrix).toEqual([])
  })

  it('runs the whole web suite when what every test runs under changed', () => {
    for (const f of ['package-lock.json', 'vitest.config.ts', 'tsconfig.node.json', 'scripts/heavy-slot.mjs', 'tests/fixtures/x.json', '.github/workflows/ci.yml']) {
      expect(pr([f]).wide, f).toBe(true)
    }
    expect(pr(['src/main/store.ts', 'tests/store.test.ts']).wide).toBe(false)
  })
})

// The plan runs five macOS jobs at once. Full CI took six (web suite in three
// shards, native test, -race in two) and the release's Mac build queued behind it
// (12-09): full CI keeps two of the five free.
describe('full CI on macOS', () => {
  it('takes at most three macOS runners', () => {
    const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: { check: { strategy: { matrix: { os: string[]; shard: number[]; include?: { os: string }[] } } } }
    }
    const m = ci.jobs.check.strategy.matrix
    const checkMac = m.os.filter((os) => os.startsWith('macos')).length * m.shard.length + (m.include ?? []).filter((i) => i.os.startsWith('macos')).length
    const nativeMac = FULL_NATIVE.filter((j) => j.os.startsWith('macos')).length
    expect(checkMac).toBeGreaterThanOrEqual(1)
    expect(FULL_NATIVE.some((j) => j.mode === 'race')).toBe(true)
    expect(checkMac + nativeMac).toBeLessThanOrEqual(3)
  })
})
