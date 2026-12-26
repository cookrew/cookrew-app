import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildingRelease, decide, HAND_CUT_GRACE_MS, newestTag, nextVersion, RERUNS_MOST, SHIPS, starved, starvedEachTry } from '../scripts/ship-cut.mjs'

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

describe('what counts as a change that ships', () => {
  const made: string[] = []
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  /** How many of these commits, one file each, a release would be cut for. */
  const counted = (...files: string[]): number => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ship-paths-'))
    made.push(dir)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'start')
    const from = git('rev-parse', 'HEAD')
    for (const file of files) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), file)
      git('add', '-f', file)
      git('commit', '-q', '-m', file)
    }
    return Number(git('rev-list', '--count', `${from}..HEAD`, '--', ...SHIPS))
  }

  it('is not the papers at the root, the postmortems or the pull request form', () => {
    expect(counted('README.md', 'AGENTS.md', 'postmortem/2026-12-23-drafts.md', 'docs/plan.html', '.github/pull_request_template.md')).toBe(0)
  })

  it('is every other file, Markdown in a folder that may be packed among them', () => {
    expect(counted('src/a.ts', 'tests/a.test.ts', '.github/workflows/ci.yml', 'resources/skills/x/SKILL.md', 'native/README.md')).toBe(5)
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

  it('is not one whose build or checks failed, one a person cancelled, or one already tried enough', () => {
    expect(starved(failed, [mac, { name: 'verify', conclusion: 'failure', steps: [{}] }])).toBe(false)
    expect(starved(failed, [{ ...mac, steps: [{}, {}] }])).toBe(false)
    expect(starved({ ...failed, conclusion: 'cancelled' }, [mac, ...rest])).toBe(false)
    expect(starved({ ...failed, attempt: RERUNS_MOST + 1 }, [mac, ...rest])).toBe(false)
  })

  // Ship's rerun is built on Intel, which cannot run the arm64 checks: it must not follow a red one.
  it('is not one with an earlier try that got its Mac and failed there', () => {
    const red = [{ ...mac, conclusion: 'failure', steps: [{}, {}] }, ...rest]
    const none = [mac, ...rest]
    expect(starvedEachTry({ ...failed, attempt: 2 }, [none, none])).toBe(true)
    expect(starvedEachTry({ ...failed, attempt: 2 }, [red, none])).toBe(false)
    expect(starvedEachTry(failed, [])).toBe(false)
  })
})

describe('ship.yml', () => {
  type Step = { id?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> }
  type Job = { needs?: string; if?: string; steps: Step[] }
  const flow = yaml.load(readFileSync('.github/workflows/ship.yml', 'utf8')) as {
    on: { push: { branches: string[] }; workflow_run: { workflows: string[]; types: string[] } }
    concurrency: { group: string; 'cancel-in-progress': boolean }
    permissions: Record<string, string>
    jobs: { plan: Job; cut: Job }
  }
  const runs = (job: Job): string => job.steps.map((step) => step.run ?? '').join('\n')

  it('runs on a push to dev and when a release finishes, one at a time, never cancelling the one at work', () => {
    expect(flow.on.push.branches).toEqual(['dev'])
    expect(flow.on.workflow_run).toEqual({ workflows: ['Release'], types: ['completed'] })
    expect(flow.concurrency).toEqual({ group: 'ship', 'cancel-in-progress': false })
    const release = yaml.load(readFileSync('.github/workflows/release.yml', 'utf8')) as { name: string }
    expect(release.name).toBe('Release')
  })

  // Owner 2026-12-07: tests never hold a release. For an hour on 2026-12-20 the suite ran here before a number was taken.
  it('plans without a token that can push, then cuts; no test stands between', () => {
    expect(runs(flow.jobs.plan)).toContain('node scripts/ship-cut.mjs plan')
    expect(JSON.stringify(flow.jobs.plan)).not.toContain('secrets.')
    expect(flow.jobs.cut.needs).toBe('plan')
    expect(flow.jobs.cut.if).toBe("needs.plan.outputs.go == 'true'")
    expect(Object.keys(flow.jobs)).toEqual(['plan', 'cut'])
    expect(JSON.stringify(flow.jobs)).not.toContain('npm test')
  })

  it('cuts from dev as it stands, with the whole history, and pushes with a token that starts the release', () => {
    const checkout = flow.jobs.cut.steps.find((step) => step.uses?.startsWith('actions/checkout'))
    expect(checkout?.with).toMatchObject({ ref: 'dev', 'fetch-depth': 0, token: '${{ secrets.SHIP_TOKEN || secrets.TAP_TOKEN }}' })
    expect(flow.jobs.cut.steps.some((step) => step.run === 'node scripts/ship-cut.mjs')).toBe(true)
    // The job's own token only reads runs and re-runs one; it writes nothing to the repository.
    expect(flow.permissions).toEqual({ contents: 'read', actions: 'write' })
  })
})

describe('release.yml', () => {
  type Job = { 'timeout-minutes'?: number; steps: { 'timeout-minutes'?: number }[] }
  const { jobs } = yaml.load(readFileSync('.github/workflows/release.yml', 'utf8')) as { jobs: Record<string, Job> }
  const bound = (job: Job): number => job['timeout-minutes'] ?? 0
  /** What a job's steps may take by their own bounds, which the runner keeps. */
  const stepsOwn = (job: Job): number => job.steps.reduce((sum, step) => sum + (step['timeout-minutes'] ?? 0), 0)

  // Ship cuts nothing while a job of a release runs (buildingRelease). 2026-12-26 a Mac runner stopped
  // answering in its build, and only GitHub's six hours for a job that says nothing stood behind it.
  it('bounds every job, far under the six hours a job has when it says nothing', () => {
    expect(Object.keys(jobs).length).toBeGreaterThan(0)
    for (const [name, job] of Object.entries(jobs)) {
      expect(bound(job), name).toBeGreaterThan(0)
      expect(bound(job), name).toBeLessThanOrEqual(120)
    }
  })

  it('leaves a job more than its steps may take by their own bounds, and the build 20 minutes for the rest', () => {
    for (const [name, job] of Object.entries(jobs)) expect(bound(job), name).toBeGreaterThan(stepsOwn(job))
    expect(stepsOwn(jobs.build)).toBeGreaterThan(0)
    expect(bound(jobs.build)).toBeGreaterThanOrEqual(stepsOwn(jobs.build) + 20)
  })
})
