#!/usr/bin/env node
// WHICH TESTS WENT RED JUST NOW, AND BETWEEN WHICH COMMITS. CI reports beside a
// release and holds nothing, so a red nobody is told about stays: one type error
// stood on dev for five runs, through three releases (2026-12-24), and a new red
// among old ones looks like yesterday's.
//
//   node scripts/ci-new-red.mjs [--branch dev] [--runs 12]
//
// prints, for the newest finished run, every red, and which of them are new. Needs
// `gh`, signed in. The rules:
//   - a red ends only when a run shows the test PASSING. dev runs the tests of what
//     changed: a test that did not run says nothing, green or red;
//   - a red is "new" when the run before it that ran the test had it green; it is
//     "first seen" when no run looked at ever ran it green, and its range is wider;
//   - a job no runner took, or a cancelled one, is no result;
//   - a native/app process that ended before the end of its tests (its time ran
//     out, a test panicked) leaves the package not run: a test it never reached
//     was not green that night.

import { execFileSync } from 'node:child_process'

/** The system a job's tests ran on: a test can be red on one and green on another. */
export function platformOf(job) {
  const os = /\((ubuntu|macos|windows)/.exec(job)?.[1]
  if (os) return os
  if (job === 'related') return 'ubuntu'
  // native-race.yml's two jobs are one try each at the same run.
  if (job === 'race' || job === 'again') return 'race'
  return job.startsWith('native') ? 'native' : job
}

/** Names every type error may quote, which point at no commit. */
const BUILT_IN = new Set(['string', 'number', 'boolean', 'unknown', 'never', 'object', 'undefined', 'null', 'void', 'symbol', 'bigint', 'Promise', 'Array', 'Record'])

const plain = (log) => log.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').trimEnd())

/**
 * What one job's log shows: `ran`, the units that came to an answer (a test file,
 * a Go package, the typecheck), and `failed`, each red with its unit and, where the
 * log names them, the file to look in and, of a type error, the names it quotes.
 */
export function readLog(log) {
  const ran = new Set()
  const failed = new Map()
  const red = (key, unit, file = null, names = []) => failed.has(key) || failed.set(key, { key, unit, file, ...(names.length ? { names } : {}) })
  let goTests = []
  let cut = false
  for (const line of plain(log)) {
    let m
    if ((m = /^\s*(?:✓|❯)\s+(\S+\.test\.tsx?)\s+\(\d+ tests?\b/.exec(line))) ran.add(m[1])
    else if ((m = /^\s*FAIL\s+(\S+\.test\.tsx?)(?:\s+>\s+(.+))?$/.exec(line))) {
      ran.add(m[1])
      red(m[2] ? `${m[1]} > ${m[2]}` : m[1], m[1], m[1])
    } else if ((m = /(?:##\[error\]|^)(\S+\.[cm]?tsx?)\(\d+,\d+\): error (TS\d+)(.*)/.exec(line))) red(`typecheck: ${m[1]} ${m[2]}`, 'typecheck', m[1], [...m[3].matchAll(/'([A-Za-z_$][\w$]{3,})'/g)].map((q) => q[1]).filter((name) => !BUILT_IN.has(name)))
    else if ((m = /^--- FAIL: (Test\w+)/.exec(line))) goTests.push({ name: m[1], file: null })
    else if (goTests.length > 0 && (m = /^\s+(\w+_test\.go):\d+:/.exec(line))) goTests.at(-1).file ??= m[1]
    else if ((m = /^(ok|FAIL)\s+\S+?\/(native\S*|phone\S*)\s/.exec(line))) {
      ran.add(m[2])
      if (m[1] === 'FAIL') {
        for (const t of goTests) red(`${m[2]} ${t.name}`, m[2], t.file && `${m[2]}/${t.file}`)
        if (goTests.length === 0) red(`${m[2]} did not finish`, m[2])
      }
      goTests = []
    } else if ((m = /^\s*\w+ process: (\d+) tests \((\d+) done, (\d+) failed\)/.exec(line))) {
      // native-test-shards.mjs, of each process: how many of its tests came to an answer.
      if (Number(m[2]) + Number(m[3]) < Number(m[1])) cut = true
    } else if ((m = /^FAIL (Test\w+(?: Test\w+)*)$/.exec(line))) {
      // native-test-shards.mjs's last line: what failed twice.
      if (!cut) ran.add('native/app')
      for (const name of m[1].split(' ')) red(`native/app ${name}`, 'native/app')
    } else if (/^FAIL \(a process died/.test(line)) red('native/app a test process died', 'native/app process')
    else if (/^wall \d+ s \(incl\. compile\)/.test(line)) ran.add('native/app process')
  }
  return { ran, failed: [...failed.values()] }
}

/** One run as the fold takes it: per platform, what ran, what failed, and whether everything ran and passed. */
export function readRun(run, jobs, logOf) {
  const platforms = new Map()
  const of = (name) => {
    if (!platforms.has(name)) platforms.set(name, { ran: new Set(), failed: new Map(), whole: true, judged: 0 })
    return platforms.get(name)
  }
  const counted = jobs.filter((job) => job.name !== 'scope' && job.name !== 'trust' && job.conclusion !== 'skipped')
  // Everything ran and passed on a system: that is all its logs would say, and they are megabytes.
  const clean = (name) => counted.filter((job) => platformOf(job.name) === name).every((job) => job.name !== 'related' && job.conclusion === 'success' && (job.steps ?? []).length > 0)
  for (const job of counted) {
    const p = of(platformOf(job.name))
    if (clean(platformOf(job.name))) {
      p.judged += 1
      continue
    }
    // `related` runs some tests; a shard of `check` all of its own.
    if (job.name === 'related' || job.conclusion === 'cancelled' || (job.steps ?? []).length === 0) p.whole = false
    if (job.conclusion !== 'success' && job.conclusion !== 'failure') continue
    p.judged += 1
    const { ran, failed } = readLog(logOf(job))
    for (const unit of ran) p.ran.add(unit)
    for (const one of failed) p.failed.set(one.key, one)
    for (const step of job.steps ?? []) {
      if (step.name.includes('typecheck') && step.conclusion === 'success') p.ran.add('typecheck')
    }
    if (job.conclusion === 'failure') {
      p.whole = false
      // A step that failed with no test named (gofmt, a guard, an install).
      const step = (job.steps ?? []).find((s) => s.conclusion === 'failure')
      if (failed.length === 0) p.failed.set(`${job.name}: ${step?.name ?? 'the job'}`, { key: `${job.name}: ${step?.name ?? 'the job'}`, unit: `step ${step?.name ?? ''}`, file: null })
    }
    for (const step of job.steps ?? []) if (step.conclusion === 'success') p.ran.add(`step ${step.name}`)
  }
  return { id: run.id, sha: run.sha, at: run.at, url: run.url, platforms }
}

export const emptyBook = () => ({ red: {}, green: {} })

/**
 * The book after one more run, oldest first: `red` holds every standing red with
 * the last run that had its test green, `green` the last sha each unit was green
 * at (`<system> *`: the last at which everything on that system was), `last` the newest run read and `judged` the newest with a result. Answers
 * what is new in this run.
 */
export function foldRun(book, run) {
  const red = { ...book.red }
  const green = { ...book.green }
  const fresh = []
  for (const [platform, p] of run.platforms) {
    if (p.judged === 0) continue
    for (const [id, was] of Object.entries(red)) {
      if (was.platform !== platform || p.failed.has(was.key)) continue
      if (p.whole || p.ran.has(was.unit)) delete red[id]
    }
    for (const one of p.failed.values()) {
      const id = `${platform} ${one.key}`
      const failing = { run: run.id, sha: run.sha, url: run.url }
      if (red[id]) {
        red[id] = { ...red[id], failing }
        continue
      }
      const unit = `${platform} ${one.unit}`
      const [own, all] = [green[unit], green[`${platform} *`]]
      const after = (own && all ? (all.run > own.run ? all : own) : (own ?? all)) ?? null
      red[id] = { id, platform, key: one.key, unit: one.unit, file: one.file, ...(one.names ? { names: one.names } : {}), after, sha: run.sha, at: run.at, failing, seen: after === null || after.run !== book.judged ? 'first seen' : 'new' }
      fresh.push(red[id])
    }
    // A unit with a red in it was still green for its other tests: the range of the next red starts here.
    for (const unit of p.ran) green[`${platform} ${unit}`] = { sha: run.sha, run: run.id }
    if (p.whole) green[`${platform} *`] = { sha: run.sha, run: run.id }
  }
  return { book: { red, green, last: run.id, judged: run.id }, fresh }
}

// ── GitHub ──────────────────────────────────────────────────────────────

/** One read of GitHub's API; a dropped connection is tried again, a refusal is not. `token`: not gh's own account. */
export function gh(path, options = {}) {
  for (let tries = 1; ; tries += 1) {
    try {
      return execFileSync('gh', ['api', ...(options.log ? ['--allow-escape-sequences'] : []), path], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...(options.token ? { env: { ...process.env, GH_TOKEN: options.token } } : {}) })
    } catch (error) {
      if (tries >= 4 || /HTTP 4\d\d/.test(String(error.stderr))) throw error
    }
  }
}

/** Finished runs of a branch after run `after`, oldest first; stops before one still going. CI's pushes, or another workflow's. */
export function finishedRuns(repo, branch, count, after = 0, api = gh, { workflow = 'ci.yml', event = 'push' } = {}) {
  const raw = JSON.parse(api(`repos/${repo}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&event=${event}&per_page=${count}`)).workflow_runs
  const rows = raw.map((r) => ({ id: r.id, sha: r.head_sha, at: r.created_at, url: r.html_url, status: r.status, conclusion: r.conclusion })).filter((r) => r.id > after).sort((a, b) => a.id - b.id)
  const going = rows.findIndex((r) => r.status !== 'completed')
  return (going < 0 ? rows : rows.slice(0, going)).filter((r) => r.conclusion !== 'skipped')
}

export function fetchRun(repo, run, api = gh) {
  const jobs = JSON.parse(api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs
  return readRun(run, jobs, (job) => {
    try {
      return api(`repos/${repo}/actions/jobs/${job.id}/logs`, { log: true })
    } catch (error) {
      if (/HTTP 4(04|10)/.test(String(error.stderr))) return '' // too old: its job says only whether it failed
      throw error
    }
  })
}

function main(argv) {
  const flag = (name, otherwise) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : otherwise)
  const repo = flag('repo', 'cookrew/cookrew-app')
  const branch = flag('branch', 'dev')
  let book = emptyBook()
  let fresh = []
  let last = null
  for (const run of finishedRuns(repo, branch, Number(flag('runs', '12')))) {
    const read = fetchRun(repo, run)
    if ([...read.platforms.values()].every((p) => p.judged === 0)) continue
    ;({ book, fresh } = foldRun(book, read))
    last = read
    if (argv.includes('--each')) console.log(`${run.at} ${run.sha.slice(0, 9)} red ${Object.keys(book.red).length}${fresh.map((r) => `\n    ${r.seen}: ${r.id}`).join('')}`)
  }
  if (last === null) return console.log(`${branch}: no finished run`)
  const standing = Object.values(book.red)
  console.log(`${branch} at ${last.sha.slice(0, 9)} (${last.url}): ${standing.length} red, ${fresh.length} of them since the run before`)
  for (const r of standing) console.log(`  ${fresh.includes(r) ? r.seen : 'standing'}  ${r.id}  ${r.after ? `${r.after.sha.slice(0, 9)}..` : 'up to '}${r.sha.slice(0, 9)}`)
}

if (process.argv[1]?.endsWith('ci-new-red.mjs')) main(process.argv.slice(2))
