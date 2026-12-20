import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { buildingRelease, decide, HAND_CUT_GRACE_MS, newestTag, nextVersion, RERUNS_MOST, starved } from '../scripts/ship-cut.mjs'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }

const TAGS = ['v0.8.9', 'v0.8.10', 'v0.8.195', 'v0.8.194', 'v0.8.166-preview.202612201237', 'node-runtime-v24.19.0-icu-en-zh']
const quiet = { building: null, lastStarved: false, tags: TAGS, unreleased: 3, devVersion: '0.8.195', tipAgeMs: 60_000 }

describe('the next version', () => {
  it('counts from the newest plain tag, by number, past previews and other tags', () => {
    expect(newestTag(TAGS)).toBe('v0.8.195')
    expect(nextVersion(TAGS)).toBe('0.8.196')
  })

  it('is never a tag that exists: a failed build keeps its number, and the next one counts past it', () => {
    expect(nextVersion([...TAGS, 'v0.8.196'])).toBe('0.8.197')
  })
})

// Owner 2026-12-20: 37 numbers between 0.8.50 and 0.8.191 were tagged and never published.
describe('a number is taken only when its build can start', () => {
  it('waits while a version tag is building, whatever dev holds', () => {
    const building = buildingRelease([
      { headBranch: 'preview/0.8.166-preview.1', status: 'in_progress' },
      { headBranch: 'v0.8.195', status: 'queued' }
    ])
    expect(building?.headBranch).toBe('v0.8.195')
    expect(decide({ ...quiet, building }).act).toBe('wait')
  })

  it('does not count a preview or a finished release as building', () => {
    expect(buildingRelease([{ headBranch: 'preview/x', status: 'in_progress' }, { headBranch: 'v0.8.195', status: 'completed' }])).toBeNull()
  })

  it('cuts the next version from dev when nothing is building', () => {
    expect(decide(quiet)).toMatchObject({ act: 'cut', version: '0.8.196' })
  })

  it('does nothing when dev holds nothing past the newest tag, published or not', () => {
    expect(decide({ ...quiet, unreleased: 0 }).act).toBe('idle')
  })
})

describe('a lane that still cuts by hand', () => {
  it('is left its three minutes: the bump on dev is fresh and its tag is on its way', () => {
    expect(decide({ ...quiet, devVersion: '0.8.196', tipAgeMs: HAND_CUT_GRACE_MS - 1 }).act).toBe('hold')
  })

  it('has its bump tagged as it stands once nobody did: no second bump, no skipped number', () => {
    expect(decide({ ...quiet, devVersion: '0.8.196', tipAgeMs: HAND_CUT_GRACE_MS })).toMatchObject({ act: 'adopt', version: '0.8.196' })
  })

  it('a preview label left on dev is bumped over', () => {
    expect(decide({ ...quiet, devVersion: '0.8.166-preview.202612201237' })).toMatchObject({ act: 'cut', version: '0.8.196' })
  })
})

describe('a release that lost only its macOS runner', () => {
  const mac = { name: 'build (macos-latest, dist:mac, cookrew-macos)', conclusion: 'cancelled', steps: [] }
  const rest = [{ name: 'linux', conclusion: 'success', steps: [{}] }, { name: 'publish', conclusion: 'skipped', steps: [] }]
  const failed = { status: 'completed', conclusion: 'failure', attempt: 1 }

  it('is run again under its own number', () => {
    expect(starved(failed, [mac, ...rest])).toBe(true)
    expect(decide({ ...quiet, lastStarved: true }).act).toBe('rerun')
  })

  it('is not one whose tests or builds failed, one a person cancelled, or one already tried enough', () => {
    expect(starved(failed, [mac, { name: 'verify (typecheck)', conclusion: 'failure', steps: [{}] }])).toBe(false)
    expect(starved(failed, [{ ...mac, steps: [{}, {}] }])).toBe(false)
    expect(starved({ ...failed, conclusion: 'cancelled' }, [mac, ...rest])).toBe(false)
    expect(starved({ ...failed, attempt: RERUNS_MOST + 1 }, [mac, ...rest])).toBe(false)
  })
})

describe('ship.yml', () => {
  type Step = { id?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> }
  type Job = { needs?: string; if?: string; steps: Step[]; strategy?: { matrix: { task: unknown[] } } }
  const flow = yaml.load(readFileSync('.github/workflows/ship.yml', 'utf8')) as {
    on: { push: { branches: string[] }; workflow_run: { workflows: string[]; types: string[] } }
    concurrency: { group: string; 'cancel-in-progress': boolean }
    permissions: Record<string, string>
    jobs: { plan: Job; verify: Job; cut: Job }
  }
  const runs = (job: Job): string => job.steps.map((step) => step.run ?? '').join('\n')

  it('runs on a push to dev and when a release finishes, one at a time, never cancelling the one at work', () => {
    expect(flow.on.push.branches).toEqual(['dev'])
    expect(flow.on.workflow_run).toEqual({ workflows: ['Release'], types: ['completed'] })
    expect(flow.concurrency).toEqual({ group: 'ship', 'cancel-in-progress': false })
    const release = yaml.load(readFileSync('.github/workflows/release.yml', 'utf8')) as { name: string }
    expect(release.name).toBe('Release')
  })

  // 0.8.196 and 0.8.197 were cut on a dev whose tests were red: tagged, never published.
  it('takes a number only after typecheck and the suite passed on the commit the plan named', () => {
    expect(runs(flow.jobs.plan)).toContain('node scripts/ship-cut.mjs plan')
    expect(flow.jobs.verify.needs).toBe('plan')
    expect(flow.jobs.verify.if).toBe("needs.plan.outputs.go == 'true'")
    expect(flow.jobs.verify.steps.find((step) => step.uses?.startsWith('actions/checkout'))?.with).toEqual({ ref: '${{ needs.plan.outputs.sha }}' })
    expect(runs(flow.jobs.verify)).toContain('npm run typecheck')
    expect(runs(flow.jobs.verify)).toContain('npm test')
    // The same shards release.yml runs before it builds.
    const release = yaml.load(readFileSync('.github/workflows/release.yml', 'utf8')) as { jobs: { verify: Job } }
    expect(flow.jobs.verify.strategy?.matrix.task).toEqual(release.jobs.verify.strategy?.matrix.task)
    expect(flow.jobs.cut.needs).toBe('verify')
    // The plan and the tests hold no token that can push.
    expect(JSON.stringify([flow.jobs.plan, flow.jobs.verify])).not.toContain('secrets.')
  })

  it('cuts from dev as it stands, with the whole history, and pushes with a token that starts the release', () => {
    const checkout = flow.jobs.cut.steps.find((step) => step.uses?.startsWith('actions/checkout'))
    expect(checkout?.with).toMatchObject({ ref: 'dev', 'fetch-depth': 0, token: '${{ secrets.SHIP_TOKEN || secrets.TAP_TOKEN }}' })
    expect(flow.jobs.cut.steps.some((step) => step.run === 'node scripts/ship-cut.mjs')).toBe(true)
    // The job's own token only reads runs and re-runs one; it writes nothing to the repository.
    expect(flow.permissions).toEqual({ contents: 'read', actions: 'write' })
  })
})
