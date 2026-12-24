// WHAT MUST BE TRUE BEFORE A RELEASE GOES OUT. Publishing is what puts a build
// in front of every running app, so it happens only after these pass.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { branchProblem, isPrerelease, missingAssets, newerRelease, tagProblem } from '../scripts/release-gate.mjs'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }

describe('tagProblem', () => {
  it('a tag naming the package version is fine', () => {
    expect(tagProblem('v0.5.0', '0.5.0')).toBeNull()
    expect(tagProblem('v0.5.0-beta.1', '0.5.0-beta.1')).toBeNull()
  })

  it('names the mismatch: a build would report a version the feed does not', () => {
    expect(tagProblem('v0.5.0', '0.4.0')).toContain('0.4.0')
  })

  it('refuses a tag that is no version', () => {
    expect(tagProblem('nightly', '0.5.0')).not.toBeNull()
  })
})

describe('missingAssets', () => {
  const all = ['latest-mac.yml', 'latest.yml', 'Cookrew-0.5.0-arm64-mac.zip', 'Cookrew-0.5.0-arm64.dmg', 'Cookrew-0.5.0-mac.zip', 'Cookrew-0.5.0.dmg', 'Cookrew-0.5.0-windows-preview-x64.exe']

  it('passes a release holding what the updater reads and what people download', () => {
    expect(missingAssets(all, '0.5.0')).toEqual([])
  })

  it('names what is missing: without a feed file, no app ever hears of the release', () => {
    expect(missingAssets(all.filter((name) => name !== 'latest-mac.yml'), '0.5.0')).toEqual(['latest-mac.yml'])
  })

  it('assets of another version do not count', () => {
    expect(missingAssets(all, '0.6.0')).toContain('Cookrew-0.6.0-arm64-mac.zip')
    expect(missingAssets(all, '0.6.0')).toContain('Cookrew-0.6.0.dmg')
  })

  // The Linux MyGo build (dist-linux-mygo.mjs): required when the workflow that builds it asks.
  it('asks for the Linux build only when told to, by the name dist:linux gives it', async () => {
    const { linuxAssetName } = await import('../scripts/dist-linux-mygo.mjs')
    expect(missingAssets(all, '0.5.0', { linux: true })).toEqual([linuxAssetName('0.5.0')])
    expect(missingAssets([...all, 'Cookrew-0.5.0-linux-x64.tar.gz'], '0.5.0', { linux: true })).toEqual([])
    expect(missingAssets(all, '0.5.0')).toEqual([])
  })
})

describe('isPrerelease', () => {
  it('a suffix keeps a release away from everyone’s updater', () => {
    expect(isPrerelease('v0.5.0-beta.1')).toBe(true)
    expect(isPrerelease('v0.5.0')).toBe(false)
  })
})

describe('branchProblem', () => {
  const merge = { tag: 'v0.6.14', onMain: true, parents: ['main1', 'dev1'], mergedFromDev: true }

  it('a merge of dev into main is packaged', () => {
    expect(branchProblem(merge)).toBeNull()
  })

  it('a tag off main is refused', () => {
    expect(branchProblem({ ...merge, onMain: false })).toContain('not on main')
  })

  it('a commit pushed straight to main is refused', () => {
    expect(branchProblem({ ...merge, parents: ['main1'], mergedFromDev: false })).toContain('not a merge commit')
  })

  it('a merge of another branch into main is refused', () => {
    expect(branchProblem({ ...merge, mergedFromDev: false })).toContain('other than dev')
  })
})

// 2026-11-30: v0.6.94's run finished two minutes after v0.6.95's, marked itself
// Latest and redeployed the console, so every app was offered 0.6.94 again.
describe('newerRelease', () => {
  it('nothing newer is published: this tag becomes Latest', () => {
    expect(newerRelease('v0.6.95', ['v0.6.94', 'v0.6.93', 'v0.6.95'])).toBeNull()
  })

  it('names the newer release a slow run must not cover', () => {
    expect(newerRelease('v0.6.94', ['v0.6.95', 'v0.6.94', 'v0.6.93'])).toBe('v0.6.95')
  })

  it('compares numbers, not text', () => {
    expect(newerRelease('v0.6.99', ['v0.6.100'])).toBe('v0.6.100')
    expect(newerRelease('v0.6.100', ['v0.6.99'])).toBeNull()
  })

  it('ignores prereleases and names that are no version', () => {
    expect(newerRelease('v0.6.95', ['v0.6.96-preview.1', 'nightly'])).toBeNull()
  })
})

describe('release.yml', () => {
  type Job = { if?: string; needs?: string | string[]; concurrency?: { group?: string; 'cancel-in-progress'?: boolean }; steps: Array<{ run?: string; name?: string; uses?: string; with?: Record<string, unknown> }> }
  const { jobs } = yaml.load(readFileSync('.github/workflows/release.yml', 'utf8')) as { jobs: Record<string, Job> }
  const runs = (job: Job): string => job.steps.map((step) => step.run ?? '').join('\n')

  it('a tag is checked to name this version before anything is built', () => {
    expect(jobs.verify.if).toContain("startsWith(github.ref, 'refs/tags/')")
    expect(runs(jobs.verify)).toContain('scripts/release-gate.mjs tag')
    expect(jobs.build.needs).toEqual(['verify', 'draft'])
  })

  // Owner 2026-12-07: tests never hold a release; a failure is fixed in the next version. Until 2026-12-20
  // the builds waited for the suite, and a red test cost a version number that was tagged and never published.
  it('runs no test: main’s push of the same commit does, and reports', () => {
    for (const [name, job] of Object.entries(jobs)) {
      expect(runs(job), name).not.toContain('npm test')
      expect(runs(job), name).not.toContain('npm run typecheck')
    }
    const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { on: { push: { branches: string[] } }; jobs: Record<string, Job> }
    expect(ci.on.push.branches).toContain('main')
    expect(runs(ci.jobs.check)).toContain('npm test')
    expect(runs(ci.jobs.check)).toContain('npm run typecheck')
  })

  it('a tag is refused before anything else unless it merges dev into main, with the history to tell', () => {
    const script = runs(jobs.verify)
    expect(script).toContain('scripts/release-gate.mjs branch')
    expect(script.indexOf('scripts/release-gate.mjs branch')).toBeLessThan(script.indexOf('scripts/release-gate.mjs tag'))
    expect(jobs.verify.steps.find((step) => step.uses?.startsWith('actions/checkout'))?.with?.['fetch-depth']).toBe(0)
  })

  it('still builds a dispatch or a pull request, which skip the tag checks', () => {
    expect(jobs.build.if).toContain("needs.verify.result == 'skipped'")
  })

  // 0.6.43: the two build legs each made a draft for the tag in the same second, each with half the assets.
  it('makes the tag\u2019s one draft before either build leg, so both upload into it', () => {
    expect(jobs.draft.needs).toBe('verify')
    expect(jobs.draft.if).toContain("startsWith(github.ref, 'refs/tags/')")
    const script = runs(jobs.draft)
    expect(script.indexOf('gh release view')).toBeLessThan(script.indexOf('gh release create'))
    expect(script).toContain('--draft')
    expect(script).toContain('--verify-tag')
    // Runs nothing of the repository beside a token that may write releases.
    expect(jobs.draft.steps.some((step) => step.uses?.startsWith('actions/checkout'))).toBe(false)
    expect(jobs.build.if).toContain("needs.draft.result == 'success'")
    expect(jobs.build.if).toContain("needs.draft.result == 'skipped'")
  })

  it('publishes on a tag, only after every build, and only with the assets in place', () => {
    expect([jobs.publish.needs].flat()).toContain('build')
    expect(jobs.publish.if).toContain("startsWith(github.ref, 'refs/tags/')")
    const script = runs(jobs.publish)
    expect(script.indexOf('scripts/release-gate.mjs assets')).toBeGreaterThanOrEqual(0)
    expect(script.indexOf('scripts/release-gate.mjs assets')).toBeLessThan(script.indexOf('gh release edit'))
  })

  // The Linux MyGo build (dist-linux-mygo.mjs), when the workflow has its job: it builds
  // into the tag's one draft like the other legs, publish waits for it, and the gate then
  // requires its asset. A workflow without the job releases as before (assets, no --linux).
  it('the Linux build, when there is one, goes into the draft before publish asks for it', () => {
    const linux = jobs.linux
    const publishes = runs(jobs.publish)
    if (!linux) {
      expect(publishes).not.toContain('--linux')
      return
    }
    expect(linux.needs).toEqual(['verify', 'draft'])
    expect(linux.if).toBe(jobs.build.if)
    expect(runs(linux)).toContain('npm run dist:linux')
    expect(runs(linux)).toContain('gh release upload "$GITHUB_REF_NAME" release/Cookrew-*-linux-x64.tar.gz')
    // The token only where it uploads: the build step runs the repository's code.
    const build = linux.steps.find((step) => step.run?.includes('npm run dist:linux'))
    expect(JSON.stringify(build)).not.toContain('secrets.')
    expect([jobs.publish.needs].flat()).toEqual(expect.arrayContaining(['build', 'linux']))
    expect(publishes).toContain('scripts/release-gate.mjs assets "$GITHUB_REF_NAME" --linux')
  })

  // 2026-12-20: four tags in half an hour each waited for a Mac runner, three of them superseded.
  it('tags queue for the Mac runner: one builds, the newest waits, nothing else shares the group', () => {
    const { group, 'cancel-in-progress': cancel } = jobs.build.concurrency ?? {}
    expect(cancel).toBe(false)
    expect(group).toContain("startsWith(github.ref, 'refs/tags/') && matrix.os == 'macos-latest' && 'release-mac'")
    // Every other build (Windows, a dispatch, a pull request) is alone in its group.
    expect(group).toContain("format('release-build-{0}-{1}', github.run_id, matrix.os)")
  })

  it('Latest only moves forward: publishes run one at a time, and a slow older tag does not take Latest', () => {
    expect(jobs.publish.concurrency).toEqual({ group: 'release-publish', 'cancel-in-progress': false })
    const script = runs(jobs.publish)
    expect(script).toContain('scripts/release-gate.mjs latest')
    expect(script).toContain('--latest=false')
    expect(script.indexOf('scripts/release-gate.mjs latest')).toBeLessThan(script.indexOf('--draft=false --latest\n'))
  })
})

describe('electron-builder.yml', () => {
  it('names the feed, so a packaged app knows where to look', () => {
    const builder = yaml.load(readFileSync('electron-builder.yml', 'utf8')) as { publish?: unknown }
    expect(builder.publish).toEqual({ provider: 'github', owner: 'cookrew', repo: 'cookrew-app' })
  })
})
