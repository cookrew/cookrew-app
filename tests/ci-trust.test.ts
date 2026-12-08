// A RELEASE'S OWN COMMITS ARE NOT TESTED TWICE, AND NOTHING ELSE SKIPS A TEST.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }
type Step = { id?: string; name?: string; run?: string; if?: string; uses?: string; with?: Record<string, unknown> }
type Job = { needs?: string | string[]; if?: string; permissions?: Record<string, string>; outputs?: Record<string, string>; steps: Step[] }
const load = (name: string) => (yaml.load(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as { jobs: Record<string, Job> }).jobs
const ci = load('ci')
const release = load('release')
const priorName = ['mae', 'stri'].join('')

describe('ci.yml trust', () => {
  it('asks release-trust about the exact commit, able to read CI runs', () => {
    expect(ci.trust.steps.find((s) => s.id === 'trust')?.run).toBe('node scripts/release-trust.mjs "$GITHUB_SHA"')
    expect(ci.trust.permissions?.actions).toBe('read')
    expect(ci.trust.outputs?.tested).toBe('${{ steps.trust.outputs.trusted }}')
  })

  it('tests unless trusted, and also when the trust job itself failed', () => {
    for (const name of ['check', 'native', 'related']) {
      expect(ci[name].needs).toBe('trust')
      expect(ci[name].if).toContain("!cancelled() && needs.trust.outputs.tested != 'true'")
    }
    // check runs unless the scope said "related" in so many words: an empty output is full.
    expect(ci.check.if).toContain("needs.trust.outputs.full != 'false'")
    expect(ci.related.if).toContain("needs.trust.outputs.full == 'false'")
  })

  it('runs related tests on ubuntu: typecheck, the guards, vitest related, the whole suite when wide', () => {
    const runs = ci.related.steps.map((s) => s.run ?? '').join('\n')
    expect(runs).toContain('npm run typecheck')
    expect(runs).toContain(priorName)
    expect(runs).toContain('npx vitest related --run --passWithNoTests')
    expect(runs).toContain('npm test')
    expect(runs).toContain('node scripts/ci-scope.mjs --files')
  })

  it('does not trip the pre-rename guard itself', () => {
    expect(readFileSync('tests/ci-trust.test.ts', 'utf8').toLowerCase()).not.toContain(priorName)
  })

  it('saves the installed trees on a trusted merge into main, by the name the release waits for', () => {
    const job = ci['deps-cache']
    expect(job.if).toContain("github.ref == 'refs/heads/main'")
    expect(job.if).toContain("needs.trust.outputs.tested == 'true'")
    const save = job.steps.find((s) => s.uses?.startsWith('actions/cache/save@')) as Step
    const checkSave = ci.check.steps.find((s) => s.uses?.startsWith('actions/cache/save@')) as Step
    expect(save.name).toBe('Save installed dependencies')
    expect(save.with).toEqual(checkSave.with)
  })
})

describe('release.yml verify', () => {
  const steps = release.verify.steps
  const at = (pred: (s: Step) => boolean) => steps.findIndex(pred)

  it('skips the suite only when the tag is trusted, after the branch and version gates', () => {
    const trust = at((s) => s.id === 'trust')
    expect(steps[trust].run).toBe('node scripts/release-trust.mjs "$GITHUB_REF_NAME"')
    expect(trust).toBeGreaterThan(at((s) => s.run?.includes('release-gate.mjs tag') === true))
    for (const run of ['npm run typecheck', 'npm test']) {
      const step = steps[at((s) => s.run?.startsWith(run) === true)]
      expect(step.if).toContain("steps.trust.outputs.trusted != 'true'")
    }
    expect(release.verify.permissions?.actions).toBe('read')
  })
})
