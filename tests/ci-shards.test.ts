// CI SPLITS EACH OS INTO SHARDS, AND STILL RUNS EVERYTHING ON EVERY OS. macOS runs the
// suite as one job: the plan's five macOS runners are shared with the release's Mac build.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }

type Step = { id?: string; uses?: string; run?: string; if?: string; name?: string; with?: Record<string, string> }
type Include = { os: string; shard: number; of: number }
type Job = { name?: string; strategy?: { matrix: { os: string[]; shard: number[]; of: number[]; include?: Include[] } }; steps: Step[] }
const { check } = (yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs
const step = (run: string) => check.steps.find((s) => s.run?.startsWith(run))

describe('ci.yml check', () => {
  const test = step('npm test') as Step
  const matrix = check.strategy!.matrix
  const total = matrix.of[0]

  it('runs every shard of the suite on every OS', () => {
    expect(total).toBeGreaterThan(1)
    expect(matrix.of).toEqual([total])
    expect(matrix.os).toEqual(['ubuntu-latest', 'windows-2022'])
    expect(matrix.shard).toEqual(Array.from({ length: total }, (_, i) => i + 1))
    // macOS: the whole suite, one job.
    expect(matrix.include).toEqual([{ os: 'macos-latest', shard: 1, of: 1 }])
    expect(test.run).toBe('npm test -- --shard=${{ matrix.shard }}/${{ matrix.of }}')
    expect(test.if).toBeUndefined()
    // copilot-daily-lib's releaseBar and ci-verdict read this name's prefix.
    expect(check.name).toBe('check (${{ matrix.os }}, ${{ matrix.shard }}/${{ matrix.of }})')
  })

  it('typechecks, builds and guards once per OS, each on one shard', () => {
    const once = ['npm run typecheck', 'npm run build', 'node scripts/build-cr-phone-window.mjs --require']
    for (const run of once) expect(step(run)?.if, run).toMatch(/matrix\.shard == \d/)
    expect(check.steps.find((s) => s.name === 'Guard against pre-rename residue')?.if).toMatch(/matrix\.shard == \d/)
  })

  it('saves the installed tree from one shard per OS, named for the release wait', () => {
    const save = check.steps.find((s) => s.uses?.startsWith('actions/cache/save@')) as Step
    expect(save.name).toBe('Save installed dependencies')
    expect(save.if).toContain('matrix.shard == 1')
    expect(save.if).toContain("github.ref == 'refs/heads/main'")
  })
})
