#!/usr/bin/env node
// Did CI (ci.yml) pass on this exact commit? The publish gate asks before it
// runs the same work again on the owner's Mac.
//
//   GH_TOKEN=... node scripts/ci-verdict.mjs <sha> [--wait-min 45]
//   GH_TOKEN=... node scripts/ci-verdict.mjs <sha> --any-green
//   ... --since <ISO time>   judge only runs created at or after it (the
//                            release gate's own dispatch, not a related run)
//
// --any-green answers at once: did ANY finished run on <sha> other than this
// one ($GITHUB_RUN_ID) come out green? The commit a release lands on dev was
// gated on a gate/<sha> branch a moment before; its dev push need not run the
// same jobs again (release-trust.mjs).
//
// Prints one JSON line {verdict, run, url, failed} and exits
//   0 green   every gating job of the newest run on <sha> passed, or of a
//             successful run of another commit with the same tree (treeTwins)
//   1 red     a gating job failed: the same failure would fail the gate
//   3 absent  no usable run (none, cancelled, an older workflow without the
//             native jobs, or still running at the deadline): gate locally
//
// Gating jobs are what the publish gate ran locally, per OS where CI splits it:
// the web suite on ubuntu and macOS (every shard), the native suite and its
// -race run (every shard), and phone-core. Windows is issue #80, not the bar,
// as in copilot-daily-lib's releaseBar.

import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const FAMILIES = [
  { name: 'web suite on ubuntu', test: (n) => n.startsWith('check (ubuntu') },
  { name: 'web suite on macOS', test: (n) => n.startsWith('check (macos') },
  { name: 'native tests', test: (n) => n.startsWith('native (test') },
  { name: 'native -race', test: (n) => n.startsWith('native (race') },
  { name: 'phone-core', test: (n) => n === 'phone-core' }
]
const POLL_MS = 30_000
// A push starts its run within seconds; none after this means none is coming
// (dev's queue drops a waiting run when a newer push arrives).
const NO_RUN_LIMIT_MS = 3 * 60_000

/**
 * The verdict on one run's jobs: 'green', 'red', 'pending', or 'incomplete'
 * when a gating family has no job at all (a run of an older ci.yml).
 */
export function ciVerdict(jobs) {
  const gating = jobs.filter((job) => FAMILIES.some((f) => f.test(job.name)))
  const failed = gating.filter((job) => job.status === 'completed' && job.conclusion !== 'success' && job.conclusion !== 'skipped')
  // A failed job decides the run, but not before the run is over: at 12-06 02:36 one macOS shard
  // failed while others still ran, the gate read red and `gh run rerun --failed` answered "already
  // running", failing the release for nothing. Red once every gating job has come to rest.
  if (failed.length && gating.every((job) => job.status === 'completed')) return { verdict: 'red', failed: failed.map((job) => job.name) }
  if (failed.length) return { verdict: 'pending', failed: [] }
  const missing = FAMILIES.filter((f) => !gating.some((job) => f.test(job.name))).map((f) => f.name)
  if (missing.length) return { verdict: 'incomplete', failed: [], missing }
  if (gating.some((job) => job.status !== 'completed')) return { verdict: 'pending', failed: [] }
  return { verdict: 'green', failed: [] }
}

/** The run to judge: the newest on <sha> that nobody cancelled. */
export function pickRun(runs) {
  const live = runs.filter((run) => run.conclusion !== 'cancelled')
  return [...live].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] ?? null
}

function gh(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }))
  } catch (error) {
    process.stderr.write(`ci-verdict: ${path}: ${String(error.message).split('\n')[0]}\n`)
    return null
  }
}

function parseArgs(argv) {
  const [sha, ...rest] = argv
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('usage: ci-verdict.mjs <full 40-char sha> [--wait-min N | --any-green]')
  const at = rest.indexOf('--wait-min')
  const minutes = at >= 0 ? Number(rest[at + 1]) : 45
  if (!(minutes >= 0)) throw new Error('--wait-min takes a number')
  const si = rest.indexOf('--since')
  const since = si >= 0 ? rest[si + 1] : ''
  if (si >= 0 && Number.isNaN(Date.parse(since))) throw new Error('--since takes an ISO time')
  return { sha, waitMs: minutes * 60_000, anyGreen: rest.includes('--any-green'), since, failFast: rest.includes('--fail-fast') }
}

async function anyGreen(repo, sha) {
  const self = Number(process.env.GITHUB_RUN_ID || 0)
  const runs = gh(`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=20`)?.workflow_runs ?? []
  for (const run of runs.filter((r) => r.id !== self && r.status === 'completed')) {
    const jobs = gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)?.jobs
    if (jobs && ciVerdict(jobs).verdict === 'green') return run
  }
  return greenTwin(repo, sha, self)
}

/**
 * SAME TREE, SAME CODE (12-07). A commit whose tree a green run already
 * tested under another sha needs no run of its own: main's merge of a dev
 * commit a gate had passed (0.7.24's merge ran all six macOS jobs again in
 * the middle of a queue of five gates), a rebase or re-merge that changed
 * nothing. Only completed, successful runs count, and only green by the
 * families above.
 */
export function treeTwins(runs, tree, self = 0) {
  if (!tree) return []
  return runs.filter((r) => r.id !== self && r.status === 'completed' && r.conclusion === 'success' && r.head_commit?.tree_id === tree)
}

function treeOf(repo, sha) {
  try {
    return execFileSync('git', ['rev-parse', `${sha}^{tree}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return gh(`repos/${repo}/git/commits/${sha}`)?.tree?.sha ?? null
  }
}

function greenTwin(repo, sha, self = 0) {
  const tree = treeOf(repo, sha)
  if (!tree) return null
  const runs = gh(`repos/${repo}/actions/workflows/ci.yml/runs?status=success&per_page=100`)?.workflow_runs ?? []
  for (const run of treeTwins(runs, tree, self)) {
    const jobs = gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)?.jobs
    if (jobs && ciVerdict(jobs).verdict === 'green') return run
  }
  return null
}

/** A gating job that has already failed while its run is still going. */
export function earlyFailure(jobs) {
  const gating = jobs.filter((job) => FAMILIES.some((f) => f.test(job.name)))
  const failed = gating.some((job) => job.status === 'completed' && job.conclusion !== 'success' && job.conclusion !== 'skipped')
  return failed && gating.some((job) => job.status !== 'completed')
}

const CANCEL_WAIT_MS = Number(process.env.COOKREW_CI_CANCEL_WAIT_MS || 150_000)

async function main() {
  const { sha, waitMs, anyGreen: any, since, failFast } = parseArgs(process.argv.slice(2))
  const repo = process.env.GITHUB_REPOSITORY || 'cookrew/cookrew-app'
  if (any) {
    const run = await anyGreen(repo, sha)
    process.stdout.write(JSON.stringify({ verdict: run ? 'green' : 'absent', failed: [], run: run?.id ?? null, url: run?.html_url ?? null }) + '\n')
    process.exit(run ? 0 : 3)
  }
  const started = Date.now()
  const deadline = started + waitMs
  const say = (result) => process.stdout.write(JSON.stringify(result) + '\n')
  // The release gate's own dispatch (--since) is judged alone; otherwise a
  // green run of the same tree answers before any run of this sha is waited on.
  if (!since) {
    const twin = greenTwin(repo, sha)
    if (twin) return say({ verdict: 'green', failed: [], run: twin.id, url: twin.html_url, tree: twin.head_sha === sha ? undefined : `same tree as ${twin.head_sha}` })
  }
  for (;;) {
    const runs = gh(`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=20`)?.workflow_runs ?? []
    const run = pickRun(since ? runs.filter((r) => Date.parse(r.created_at) >= Date.parse(since)) : runs)
    if (run) {
      const jobs = gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)?.jobs
      if (jobs) {
        const v = ciVerdict(jobs)
        if (v.verdict === 'green') return say({ ...v, run: run.id, url: run.html_url })
        if (v.verdict === 'red') {
          say({ ...v, run: run.id, url: run.html_url })
          process.exit(1)
        }
        // FAIL FAST (12-06): one shard has failed while the rest still run, and the slowest
        // (native -race) is 15-20 minutes away. GitHub refuses `rerun --failed` on a run that
        // is still going, so waiting is the only way to retry it — unless the run is cancelled,
        // which is seconds. A real failure costs the retry; a flake costs nothing.
        if (failFast && earlyFailure(jobs)) {
          process.stderr.write(`ci-verdict: ${run.id} has a failed job; cancelling so a retry can run\n`)
          try {
            execFileSync('gh', ['run', 'cancel', String(run.id), '-R', repo], { env: process.env, stdio: 'ignore' })
          } catch {
            // Already finished or already cancelled: the next poll sees the end.
          }
          const until = Date.now() + CANCEL_WAIT_MS
          while (Date.now() < until) {
            const now = gh(`repos/${repo}/actions/runs/${run.id}`)
            if (!now || now.status === 'completed') break
            await sleep(POLL_MS)
          }
          const settled = gh(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)?.jobs ?? jobs
          const after = ciVerdict(settled)
          say({ ...after, run: run.id, url: run.html_url, cancelled: true })
          process.exit(after.verdict === 'green' ? 0 : 1)
        }
        // A finished run without the native jobs never gets them (an older ci.yml),
        // and a related-scope run (ci-scope.mjs) never runs the full set: say so
        // now, so the release gate dispatches a full run instead of waiting.
        if (v.verdict === 'incomplete' && (run.status === 'completed' || jobs.some((job) => job.name === 'related'))) {
          say({ ...v, run: run.id, url: run.html_url })
          process.exit(3)
        }
      }
    }
    if (Date.now() >= deadline || (!run && Date.now() - started >= NO_RUN_LIMIT_MS)) {
      say({ verdict: 'absent', failed: [], run: run?.id ?? null, url: run?.html_url ?? null })
      process.exit(3)
    }
    await sleep(POLL_MS)
  }
}

// Run as a script, not when a test imports the helpers.
if (process.argv[1]?.endsWith('ci-verdict.mjs')) {
  main().catch((error) => {
    process.stderr.write(`ci-verdict: ${error.message}\n`)
    process.exit(2)
  })
}
