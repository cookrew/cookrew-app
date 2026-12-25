#!/usr/bin/env node
// THE NEXT RELEASE, CUT BY CI (.github/workflows/ship.yml).
//
// Lanes push to dev and nothing else. This takes dev's tip when no release is
// building, gives it the next version, merges it into main and tags the merge:
// the three steps a lane did by hand, and the tag starts release.yml as a
// hand-pushed one does (the tag is a merge of dev into main, so release-gate's
// `branch` and `tag` checks hold unchanged).
//
// WHY ONLY WHEN NOTHING IS BUILDING. One release has the macOS runner at a
// time (release.yml · release-mac). Lanes that tagged while one was building
// had their tags replaced in the queue by the next: 37 version numbers between
// 0.8.50 and 0.8.191 were tagged and never published. Here a number is taken
// only when its build can start; what lands on dev meanwhile goes into the next.
//
// TESTS DO NOT HOLD THE CUT. They run on main's push of the same commit and
// report there (ci.yml).
//
// A TAG IS NEVER MOVED OR DELETED: every clone's `git fetch --tags` refuses a
// tag that changed. So a build that fails keeps its number; a release that only
// lost the macOS runner is run again under the same number instead.

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const PLAIN = /^v(\d+)\.(\d+)\.(\d+)$/
const partsOf = (tag) => PLAIN.exec(tag)?.slice(1).map(Number) ?? null
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** The newest plain version tag (v1.2.3; a suffixed tag is a preview), or null. */
export function newestTag(tags) {
  let best = null
  for (const tag of tags) {
    const p = partsOf(tag)
    if (p !== null && (best === null || cmp(p, partsOf(best)) > 0)) best = tag
  }
  return best
}

/** The version after the newest tag: tags are never reused, so this is never one that exists. */
export function nextVersion(tags) {
  const p = partsOf(newestTag(tags) ?? '')
  if (p === null) throw new Error('no version tag to count from')
  return `${p[0]}.${p[1]}.${p[2] + 1}`
}

/**
 * What a release is made of, as git's pathspec: everything but the papers no
 * build carries. Words alone on dev cut no release; they go out with the next
 * change that ships. Any other Markdown counts: a folder that is not named here
 * may be packed one day.
 */
export const SHIPS = ['.', ':(exclude,glob)*.md', ':(exclude)docs', ':(exclude)postmortem', ':(exclude,glob).github/**/*.md']

const ACTIVE = new Set(['queued', 'in_progress', 'pending', 'waiting', 'requested'])

/** The release run of a version tag that has not finished, or null. Previews (branches) do not count. */
export const buildingRelease = (runs) => runs.find((run) => partsOf(run.headBranch ?? '') !== null && ACTIVE.has(run.status)) ?? null

export const RERUNS_MOST = 3

/**
 * Did this finished release fail only because no macOS runner took its build?
 * Then its jobs that did not pass are the Mac build, cancelled with no step run.
 * A run a person cancelled concludes `cancelled`, not `failure`: left alone.
 */
export function starved(run, jobs) {
  if (run.status !== 'completed' || run.conclusion !== 'failure' || (run.attempt ?? 1) > RERUNS_MOST) return false
  const bad = jobs.filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped')
  return bad.length > 0 && bad.every((job) => job.name.startsWith('build (macos') && job.conclusion === 'cancelled' && (job.steps ?? []).length === 0)
}

/**
 * Did every try of it end so? Ship's rerun builds on Intel, where the arm64 checks cannot run
 * (release.yml · build), so a try that reached them and went red is never followed by one.
 */
export const starvedEachTry = (run, tries) => tries.length > 0 && tries.every((jobs) => starved(run, jobs))

/** A bump on dev younger than this with no tag yet is a lane cutting by hand: its tag is on its way. */
export const HAND_CUT_GRACE_MS = 3 * 60 * 1000

/**
 * What to do now.
 *   wait   a release is building; its end starts this again
 *   rerun  the newest tag's release lost only its macOS runner: the same number again
 *   idle   dev holds nothing that ships and the newest tag does not
 *   hold   dev already names a version past the newest tag and the bump is fresh
 *   adopt  the same, but nobody tagged it: tag that version as it stands
 *   cut    bump dev to `version`, merge, tag
 */
export function decide({ building, lastStarved, tags, unreleased, devVersion, tipAgeMs }) {
  if (building !== null) return { act: 'wait', why: `${building.headBranch} is building` }
  const newest = newestTag(tags)
  if (lastStarved) return { act: 'rerun', why: `${newest} lost only its macOS runner` }
  if (unreleased === 0) return { act: 'idle', why: `dev holds nothing that ships past ${newest}` }
  const ahead = partsOf(`v${devVersion}`)
  if (ahead !== null && cmp(ahead, partsOf(newest)) > 0) {
    if (tipAgeMs < HAND_CUT_GRACE_MS) return { act: 'hold', why: `dev already says ${devVersion}, ${Math.round(tipAgeMs / 1000)} s ago` }
    return { act: 'adopt', version: devVersion, why: `dev says ${devVersion} and no tag names it` }
  }
  return { act: 'cut', version: nextVersion(tags), why: `${unreleased} commit(s) past ${newest}` }
}

// ── the job ─────────────────────────────────────────────────────────────

const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim()
const git = (...args) => sh('git', args)
/** The cutter's commits are CI's own; said per command, so no checkout's config is touched. */
const asBot = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com']
const gh = (...args) => sh('gh', args)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (line) => {
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`)
}

const releaseRuns = () => JSON.parse(gh('run', 'list', '--workflow', 'release.yml', '--limit', '40', '--json', 'databaseId,headBranch,status,conclusion,attempt'))

function facts() {
  git('fetch', '--quiet', '--tags', 'origin', 'dev', 'main')
  const tags = git('tag', '-l', 'v*').split('\n').filter(Boolean)
  const newest = newestTag(tags)
  const runs = releaseRuns()
  const last = runs.find((run) => run.headBranch === newest) ?? null
  const tries = last === null || last.status !== 'completed' || last.conclusion !== 'failure' ? 0 : (last.attempt ?? 1)
  const jobs = Array.from({ length: tries }, (_, i) => JSON.parse(gh('run', 'view', String(last.databaseId), '--attempt', String(i + 1), '--json', 'jobs')).jobs)
  // The tag is a merge of dev into main: its second parent is the dev commit it shipped.
  let shipped = newest
  try {
    shipped = git('rev-parse', '--verify', '--quiet', `${newest}^2`)
  } catch {
    /* an old tag that is no merge: count from the tag itself */
  }
  return {
    building: buildingRelease(runs),
    lastStarved: last !== null && starvedEachTry(last, jobs),
    last,
    tags,
    unreleased: Number(git('rev-list', '--count', `${shipped}..origin/dev`, '--', ...SHIPS)),
    devVersion: JSON.parse(git('show', 'origin/dev:package.json')).version,
    tipAgeMs: Date.now() - Number(git('log', '-1', '--format=%ct', 'origin/dev')) * 1000
  }
}

/** Bump (unless dev already names the version), merge into main, tag the merge. Fast-forward pushes only. */
function cut(version, bump) {
  git('checkout', '--quiet', '--detach', 'origin/dev')
  if (bump) {
    sh('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'])
    git(...asBot, 'commit', '--quiet', '-am', `chore: ${version}`)
    git('push', '--quiet', 'origin', 'HEAD:dev')
  }
  const dev = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', '--detach', 'origin/main')
  git(...asBot, 'merge', '--quiet', '--no-ff', dev, '-m', `Merge branch 'dev' into main: ${version}`)
  git('push', '--quiet', 'origin', 'HEAD:main')
  git('tag', `v${version}`)
  git('push', '--quiet', 'origin', `v${version}`)
}

/** `plan`: what the cut would do, for the workflow: `go` and the dev commit it would cut. Takes no number. */
async function planOnly() {
  const out = (line) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`)
  for (let round = 0; round < 3; round += 1) {
    const now = facts()
    const plan = decide(now)
    say(`ship: ${plan.act} — ${plan.why}`)
    if (plan.act === 'hold') {
      await sleep(HAND_CUT_GRACE_MS - now.tipAgeMs + 5_000)
      continue
    }
    if (plan.act === 'rerun' && !process.env.SHIP_DRY) gh('run', 'rerun', String(now.last.databaseId), '--failed')
    const go = plan.act === 'cut' || plan.act === 'adopt'
    out(`go=${go}`)
    if (go) out(`sha=${git('rev-parse', 'origin/dev')}`)
    return
  }
  out('go=false')
}

async function main() {
  for (let round = 0; round < 4; round += 1) {
    const now = facts()
    const plan = decide(now)
    say(`ship: ${plan.act} — ${plan.why}`)
    // SHIP_DRY=1: say what would be done, and do none of it.
    if (process.env.SHIP_DRY) return
    if (plan.act === 'wait' || plan.act === 'idle') return
    if (plan.act === 'rerun') {
      gh('run', 'rerun', String(now.last.databaseId), '--failed')
      return
    }
    if (plan.act === 'hold') {
      await sleep(HAND_CUT_GRACE_MS - now.tipAgeMs + 5_000)
      continue
    }
    try {
      cut(plan.version, plan.act === 'cut')
    } catch (error) {
      // dev or main moved under the push: look again from what is there now.
      say(`ship: could not push ${plan.version} (${error instanceof Error ? error.message.split('\n')[0] : 'unknown'}); looking again`)
      await sleep(5_000)
      continue
    }
    say(`ship: tagged v${plan.version}`)
    // The next run of this job must see this release building: wait for its run to be listed.
    for (let i = 0; i < 36; i += 1) {
      if (releaseRuns().some((run) => run.headBranch === `v${plan.version}`)) return
      await sleep(5_000)
    }
    say(`ship: v${plan.version}'s release run has not appeared after 3 minutes`)
    process.exitCode = 1
    return
  }
  say('ship: gave up after four rounds')
  process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await (process.argv[2] === 'plan' ? planOnly() : main())
