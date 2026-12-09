#!/usr/bin/env node
// How much CI a push or a pull request gets (owner 12-05: a PR runs lint and
// the tests of what it changed, not the whole suite).
//
//   node scripts/ci-scope.mjs           outputs full, wide, native-matrix to $GITHUB_OUTPUT
//   node scripts/ci-scope.mjs --files   prints the changed files that still exist, one a line
//
// FULL (every OS, every shard, native -race) is what a release trusts:
//   - workflow_dispatch: the release gate's own run on gate/<sha>,
//   - a push to main, and a pull request into main,
//   - and whenever the changed files cannot be told (a new branch, a bad base).
// RELATED, for every other pull request and push to dev: typecheck, the guards
// and `vitest related` on ubuntu, plus the plain native suite on macOS when
// native/ or src/ changed (the native oracle tests bundle the renderer's src).
// WIDE: a change to what every test runs under (dependencies, configs, scripts,
// fixtures, workflows) runs the whole web suite, on ubuntu, instead.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const WIDE = [
  /^package(-lock)?\.json$/,
  /^vitest[^/]*\.config\.[cm]?[jt]s$/,
  /^tsconfig[^/]*\.json$/,
  /^electron\.vite\.config\./,
  /^scripts\//,
  /^tests\/(fixtures|helpers|setup)/,
  /^\.github\//
]

/**
 * The native jobs: the shipped set when full, the plain suite when related code changed.
 * -race is one job, not two: the plan runs five macOS jobs at once, and full CI's
 * six (three web shards, test, two -race) left the release's Mac build queued behind
 * them (12-09). A longer run is fine, as tests never hold a release; a free slot is not.
 */
export const FULL_NATIVE = [
  { os: 'macos-latest', mode: 'test', shard: 1, of: 1 },
  { os: 'macos-latest', mode: 'race', shard: 1, of: 1 }
]

export function ciScope({ event, ref, baseRef, changed }) {
  const full = event === 'workflow_dispatch' || ref === 'refs/heads/main' || baseRef === 'main' || changed === null
  const files = changed ?? []
  const native = full ? FULL_NATIVE : files.some((f) => f.startsWith('native/') || f.startsWith('src/')) ? FULL_NATIVE.slice(0, 1) : []
  return { full, wide: files.some((f) => WIDE.some((re) => re.test(f))), nativeMatrix: native }
}

const ZERO = /^0+$/

function changedFiles() {
  const event = process.env.GITHUB_EVENT_PATH && existsSync(process.env.GITHUB_EVENT_PATH)
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : {}
  const base = event.pull_request?.base?.sha ?? event.before
  const head = process.env.GITHUB_SHA || 'HEAD'
  if (!base || ZERO.test(base)) return null
  try {
    return execFileSync('git', ['diff', '--name-only', base, head], { encoding: 'utf8' }).split('\n').filter(Boolean)
  } catch {
    return null
  }
}

if (process.argv[1]?.endsWith('ci-scope.mjs')) {
  const changed = changedFiles()
  if (process.argv.includes('--files')) {
    process.stdout.write((changed ?? []).filter((f) => existsSync(f)).join('\n') + '\n')
  } else {
    const scope = ciScope({ event: process.env.GITHUB_EVENT_NAME, ref: process.env.GITHUB_REF, baseRef: process.env.GITHUB_BASE_REF, changed })
    const lines = `full=${scope.full}\nwide=${scope.wide}\nnative-matrix=${JSON.stringify(scope.nativeMatrix)}\n`
    process.stdout.write(`ci-scope: ${changed === null ? 'changes unknown' : `${changed.length} files changed`}\n${lines}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines)
  }
}
