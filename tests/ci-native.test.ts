// ci.yml's native jobs run what the native app needs run, whole.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { NATIVE } from '../scripts/ci-scope.mjs'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }
type Step = { id?: string; name?: string; run?: string; if?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }
type Entry = { mode: string; shard: number; of: number }
type Job = { name: string; 'runs-on': string; strategy: { matrix: { include: unknown } }; steps: Step[] }
const { native } = (yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs
// The matrix comes from scripts/ci-scope.mjs; ci.yml spells the full set out
// only as the fallback when scope gave no answer, and the two must agree.
const entries = NATIVE as Entry[]
const fallback = JSON.parse(/\|\| '(\[.*\])'\) \}\}$/.exec(String(native.strategy.matrix.include))?.[1] ?? 'null') as Entry[]

describe('ci.yml native', () => {
  it("falls back to exactly ci-scope's native job", () => {
    expect(fallback).toEqual(NATIVE)
  })

  it('runs every shard of the plain suite', () => {
    expect(entries.map((e) => e.shard).sort()).toEqual(Array.from({ length: entries[0].of }, (_, i) => i + 1))
    expect(new Set(entries.map((e) => e.of)).size).toBe(1)
  })

  it('runs vet, wasm vet, every package and native/app', () => {
    const runs = native.steps.map((s) => s.run ?? '').join('\n')
    expect(runs).toContain('go vet ./...')
    expect(runs).toContain('GOOS=js GOARCH=wasm go vet ./...')
    expect(runs).toContain("grep -v '/native/app$'")
    const app = native.steps.find((s) => s.name === 'native/app') as Step
    expect(app.run).toContain('--shard ${{ matrix.shard }}/${{ matrix.of }}')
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

// Once a night, not on every release: it holds a Mac too long for that.
describe('native-race.yml', () => {
  const flow = yaml.load(readFileSync('.github/workflows/native-race.yml', 'utf8')) as { on: Record<string, unknown>; jobs: Record<string, { if?: string; needs?: string; outputs?: Record<string, string>; 'timeout-minutes'?: number; steps: Step[] }> }
  const action = yaml.load(readFileSync('.github/actions/native-race/action.yml', 'utf8')) as { runs: { steps: Step[] } }

  it('runs on a schedule and by hand, never on a push', () => {
    expect(Object.keys(flow.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
  })

  it('races every package and native/app', () => {
    const runs = action.runs.steps.map((s) => s.run ?? '').join('\n')
    expect(runs).toMatch(/go test .*-race .*grep -v '\/native\/app\$'/)
    expect(runs).toContain('--pkg ./app --race')
  })

  it('asks once more when no Mac took the job, and only then', () => {
    expect(flow.jobs.again.needs).toBe('race')
    // By the first job's own word, set in its first step: its result does not say "cancelled"
    // when GitHub gave it up, and the second try was skipped every time.
    const [ran, ...rest] = flow.jobs.race.steps
    expect(ran).toEqual({ id: 'ran', run: 'echo "ran=yes" >> "$GITHUB_OUTPUT"' })
    expect(flow.jobs.race.outputs).toEqual({ ran: '${{ steps.ran.outputs.ran }}' })
    expect(flow.jobs.again.if).toBe("${{ always() && needs.race.outputs.ran != 'yes' }}")
    expect(flow.jobs.again.steps).toEqual(rest)
  })

  it('takes one package alone by hand, its name and pattern as variables, and the night stands aside', () => {
    const one = action.runs.steps.find((s) => s.name === 'go test -race, one package') as Step
    expect(one.if).toContain("inputs.pkg != ''")
    expect(one.env).toEqual({ PKG: '${{ inputs.pkg }}', RUN: '${{ inputs.run }}' })
    expect(one.run).toContain('-race')
    expect(one.run).not.toContain('${{')
    const nights = action.runs.steps.filter((s) => s !== one && /-race|--race/.test(s.run ?? ''))
    expect(nights).toHaveLength(2)
    for (const step of nights) expect(step.if).toContain("inputs.pkg == ''")
    for (const job of [flow.jobs.race, flow.jobs.again]) {
      expect(job.steps.at(-1)?.with).toEqual({ pkg: '${{ inputs.pkg }}', run: '${{ inputs.run }}' })
    }
  })

  // The night of 2026-12-29 named five failed tests and kept nothing to read them by: the
  // step shows each process's last 80 lines, and the logs went with the Mac.
  it("keeps native/app's logs when it failed, where the upload finds them", () => {
    const steps = action.runs.steps
    const app = steps.find((s) => (s.run ?? '').includes('--pkg ./app --race')) as Step
    expect(app.id).toBe('app')
    const [keep, upload] = steps.slice(steps.indexOf(app) + 1)
    for (const step of [keep, upload]) expect(step.if).toBe("${{ !cancelled() && steps.app.outcome == 'failure' }}")
    const folder = /"\$RUNNER_TEMP\/([\w-]+)\/"\s*$/.exec(keep.run ?? '')?.[1]
    expect(keep.run).toContain('native-shards-*/*.log')
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/)
    expect(upload.with?.path).toBe(`\${{ runner.temp }}/${folder}`)
  })

  it('gives a job longer than its steps may take', () => {
    const runs = action.runs.steps.map((s) => s.run ?? '').join('\n')
    const others = Number(/-timeout (\d+)m -race \$\(go list/.exec(runs)?.[1])
    const appProcess = Number(/--pkg \.\/app --race .*--timeout (\d+)m/.exec(runs)?.[1])
    expect(others).toBeGreaterThan(0)
    expect(appProcess).toBeGreaterThan(0)
    for (const job of [flow.jobs.race, flow.jobs.again]) {
      // The setup and the build of the race binary come on top: a quarter of an hour.
      expect(job['timeout-minutes']).toBeGreaterThanOrEqual(others + appProcess + 15)
    }
  })
})
