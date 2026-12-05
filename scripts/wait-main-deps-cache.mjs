#!/usr/bin/env node
// Wait, before a release is tagged, until main's CI has saved the installed
// dependency trees the release restores (ci.yml "Save installed dependencies").
//
//   GH_TOKEN=... node scripts/wait-main-deps-cache.mjs <main-sha> [--timeout-min 10]
//
// A tag pushed with main races that save: v0.7.4's Windows build looked for
// the tree at 16:01, main's CI saved it at 16:02, and the release spent two
// minutes installing from scratch (2026-12-03). This never fails a release:
// past the timeout, or with no CI run to watch, it warns and lets the tag go,
// and the release installs on a miss as it always could.

import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const SAVE_STEP = 'Save installed dependencies'
const POLL_MS = 15_000
const NO_RUN_LIMIT_MS = 2 * 60_000

/**
 * True once every CI check job has reached its save step (saved, or skipped
 * because the tree was already there) or has ended. Jobs that never save
 * (other shards) skip the step too, so they settle at the same point.
 */
export function cacheSettled(jobs) {
  // The tree is saved by check's first shard, or, on a release's merge that CI
  // trusts (scripts/release-trust.mjs), by deps-cache alone.
  const checks = jobs.filter((job) => job.name.startsWith('check (') || job.name.startsWith('deps-cache ('))
    .filter((job) => job.conclusion !== 'skipped')
  if (checks.length === 0) return false
  return checks.every((job) => job.status === 'completed'
    || (job.steps ?? []).some((step) => step.name === SAVE_STEP && step.status === 'completed'))
}

function gh(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  } catch (error) {
    // A transient API error is one missed poll, not a reason to stop.
    process.stderr.write(`wait-main-deps-cache: ${path}: ${String(error.message).split('\n')[0]}\n`)
    return null
  }
}

function parseArgs(argv) {
  const [sha, ...rest] = argv
  if (!/^[0-9a-f]{7,40}$/.test(sha ?? '')) throw new Error('usage: wait-main-deps-cache.mjs <main-sha> [--timeout-min N]')
  const at = rest.indexOf('--timeout-min')
  const minutes = at >= 0 ? Number(rest[at + 1]) : 10
  if (!(minutes > 0)) throw new Error('--timeout-min takes a positive number')
  return { sha, timeoutMs: minutes * 60_000 }
}

async function main() {
  const { sha, timeoutMs } = parseArgs(process.argv.slice(2))
  const repo = process.env.GITHUB_REPOSITORY || 'cookrew/cookrew-app'
  const started = Date.now()
  let runId = null
  while (Date.now() - started < timeoutMs) {
    if (runId === null) {
      const runs = gh(`repos/${repo}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=5`)
      runId = runs?.workflow_runs?.[0]?.id ?? null
      if (runId === null && Date.now() - started > NO_RUN_LIMIT_MS) {
        process.stdout.write(`wait-main-deps-cache: no CI run on main for ${sha.slice(0, 8)}; tagging without waiting\n`)
        return
      }
    }
    if (runId !== null) {
      const jobs = gh(`repos/${repo}/actions/runs/${runId}/jobs?per_page=50`)?.jobs
      if (jobs && cacheSettled(jobs)) {
        process.stdout.write(`wait-main-deps-cache: main's CI saved its trees after ${Math.round((Date.now() - started) / 1000)} s\n`)
        return
      }
    }
    await sleep(POLL_MS)
  }
  process.stdout.write(`wait-main-deps-cache: still saving after ${timeoutMs / 60_000} min; tagging anyway, the release installs on a miss\n`)
}

// Run as a script, not when a test imports cacheSettled.
if (process.argv[1]?.endsWith('wait-main-deps-cache.mjs')) {
  main().catch((error) => {
    process.stderr.write(`wait-main-deps-cache: ${error.message}\n`)
    process.exit(2)
  })
}
