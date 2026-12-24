// ci.yml's native jobs run what the native app needs run, whole.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { FULL_NATIVE } from '../scripts/ci-scope.mjs'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }
type Step = { name?: string; run?: string; if?: string; uses?: string; with?: Record<string, unknown> }
type Entry = { mode: string; shard: number; of: number }
type Job = { name: string; 'runs-on': string; strategy: { matrix: { include: unknown } }; steps: Step[] }
const { native } = (yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs
// The matrix comes from scripts/ci-scope.mjs; ci.yml spells the full set out
// only as the fallback when scope gave no answer, and the two must agree.
const entries = FULL_NATIVE as Entry[]
const fallback = JSON.parse(/\|\| '(\[.*\])'\) \}\}$/.exec(String(native.strategy.matrix.include))?.[1] ?? 'null') as Entry[]

describe('ci.yml native', () => {
  it("falls back to the full native set, exactly ci-scope's", () => {
    expect(fallback).toEqual(FULL_NATIVE)
  })

  it('runs every shard of the plain and the -race run', () => {
    for (const mode of ['test', 'race']) {
      const mine = entries.filter((e) => e.mode === mode)
      expect(mine.length).toBeGreaterThan(0)
      expect(mine.map((e) => e.shard).sort()).toEqual(Array.from({ length: mine[0].of }, (_, i) => i + 1))
      expect(new Set(mine.map((e) => e.of)).size).toBe(1)
    }
  })

  it('runs what the gate ran: vet, wasm vet, every package, native/app plain and -race', () => {
    const runs = native.steps.map((s) => s.run ?? '').join('\n')
    expect(runs).toContain('go vet ./...')
    expect(runs).toContain('GOOS=js GOARCH=wasm go vet ./...')
    expect(runs).toContain("grep -v '/native/app$'")
    const app = native.steps.find((s) => s.name === 'native/app') as Step
    expect(app.run).toContain('--shard ${{ matrix.shard }}/${{ matrix.of }}')
    expect(app.run).toContain("${{ matrix.mode == 'race' && '--race' || '' }}")
    expect(app.run).toContain('--retry-failed')
  })

  // CoreText on macOS, Pango on Linux: the layout tests were written on macOS.
  it("runs on the gate's platform, macOS, until a Linux run has shown it green", () => {
    expect(native['runs-on']).toBe('${{ matrix.os }}')
    expect(new Set(entries.map((e) => (e as Entry & { os: string }).os))).toEqual(new Set(['macos-latest']))
    expect(native.strategy.matrix.include).toContain('needs.scope.outputs.native-matrix')
  })

  it('runs on Node 24, which the oracle tests need', () => {
    const node = native.steps.find((s) => s.uses?.startsWith('actions/setup-node')) as Step
    expect(node.with?.['node-version']).toBe(24)
  })
})
