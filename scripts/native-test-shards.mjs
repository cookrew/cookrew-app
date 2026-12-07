#!/usr/bin/env node
// Run one Go package's tests as several processes at once, from one test binary.
//
//   node scripts/native-test-shards.mjs [--pkg ./app] [--race] [--procs 4]
//        [--shard 1/3] [--weights native/app/test-times.json] [--times out.json]
//        [--retry-failed] [--timeout 30m] [--head-start 115,0]
//
// WHY. native/app is ~500 tests that `go test` runs one after another in one
// process: 260 s on an idle Mac, 21-44 min under -race, on one core of ten. Its
// tests share no port, home or temp path, so whole processes can run side by
// side. The binary is compiled once (go test -c) and each process gets a
// -test.run pattern of exact top-level names; subtests follow their parent.
//
// --shard i/n takes a slice first (one CI job of n), --procs splits that slice
// across processes on this machine. With --weights (name -> seconds, as
// --times writes it) slices are balanced by time; without, by count.
// --retry-failed runs the tests that failed once more, alone: the gate's rule
// that only a second failure counts. A panic, a timeout or a build error has
// no test to retry and fails at once.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const NATIVE = path.join(ROOT, 'native')
const RUNNABLE = /^(Test|Fuzz|Example)[A-Za-z0-9_]*$/

/**
 * Split names into `count` lists, heaviest first onto the lightest list (LPT).
 * `headStart[i]` is load list i carries before any name (CI's first race job
 * also tests every other package first): the lists then finish together.
 */
export function partition(names, count, weights = {}, headStart = []) {
  const known = Object.values(weights).filter((w) => w > 0).sort((a, b) => a - b)
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1
  const weight = (name) => (weights[name] > 0 ? weights[name] : fallback)
  const bins = Array.from({ length: Math.max(1, count) }, (_, i) => ({ load: headStart[i] > 0 ? headStart[i] : 0, names: [] }))
  const order = [...names].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))
  for (const name of order) {
    const bin = bins.reduce((min, b) => (b.load < min.load ? b : min), bins[0])
    bin.load += weight(name)
    bin.names.push(name)
  }
  return bins.map((b) => b.names.sort())
}

/** The i-th of n slices (1-based), as CI's matrix names it. */
export function pickShard(names, index, total, weights = {}, headStart = []) {
  if (!(index >= 1 && index <= total)) throw new Error(`shard ${index}/${total} is out of range`)
  return partition(names, total, weights, headStart)[index - 1]
}

/**
 * --head-start "115,0": wall seconds each CI job spends before this package
 * (job 1 tests every other package first). A job runs `procs` processes, so
 * its head start in test-seconds is that many times the wall time. Every job
 * of a run must pass the same list, or their slices would not agree.
 */
export function parseHeadStart(text, procs) {
  if (!text) return []
  return text.split(',').map((part) => {
    const seconds = Number(part)
    if (!(seconds >= 0)) throw new Error(`--head-start takes wall seconds per shard, like 115,0 (got ${text})`)
    return seconds * procs
  })
}

/** A -test.run pattern for exactly these top-level names. */
export const runPattern = (names) => `^(${names.join('|')})$`

/** Top-level results of a -test.v run: seconds per passed test, and the failed names. */
export function parseResults(text) {
  const passed = {}
  const failed = new Set()
  for (const line of text.split('\n')) {
    const m = /^--- (PASS|FAIL|SKIP): ([A-Za-z0-9_]+) \(([\d.]+)s\)/.exec(line)
    if (!m) continue
    if (m[1] === 'FAIL') failed.add(m[2])
    else passed[m[2]] = Number(m[3])
  }
  return { passed, failed: [...failed].sort() }
}

function parseArgs(argv) {
  const opts = { pkg: './app', race: false, procs: Math.min(4, availableParallelism()), shard: [1, 1], weights: null, times: null, retry: false, timeout: '30m', headStart: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '--pkg') opts.pkg = value()
    else if (a === '--race') opts.race = true
    else if (a === '--procs') opts.procs = Number(value())
    else if (a === '--shard') opts.shard = value().split('/').map(Number)
    else if (a === '--weights') opts.weights = value()
    else if (a === '--times') opts.times = value()
    else if (a === '--retry-failed') opts.retry = true
    else if (a === '--timeout') opts.timeout = value()
    else if (a === '--head-start') opts.headStart = value()
    else throw new Error(`unknown argument ${a}`)
  }
  if (!(opts.procs >= 1)) throw new Error('--procs takes a positive number')
  if (!/^\.\/[\w./-]+$/.test(opts.pkg)) throw new Error('--pkg takes a package path inside native/, like ./app')
  return opts
}

function compile(pkg, race, dir) {
  const bin = path.join(dir, 'pkg.test')
  const args = ['test', '-c', '-o', bin, ...(race ? ['-race'] : []), pkg]
  const built = spawnSync('go', args, { cwd: NATIVE, stdio: 'inherit' })
  if (built.status !== 0) throw new Error(`go ${args.join(' ')} failed`)
  return bin
}

function list(bin, cwd) {
  const out = spawnSync(bin, ['-test.list', '.*'], { cwd, encoding: 'utf8', maxBuffer: 1 << 26 })
  if (out.status !== 0) throw new Error(`listing tests failed: ${out.stderr}`)
  return out.stdout.split('\n').map((l) => l.trim()).filter((l) => RUNNABLE.test(l))
}

function runProcess(bin, cwd, names, timeout, logFile) {
  return new Promise((resolve) => {
    const started = Date.now()
    const log = createWriteStream(logFile)
    const child = spawn(bin, ['-test.run', runPattern(names), '-test.count=1', '-test.v', '-test.paniconexit0', '-test.timeout', timeout], { cwd })
    child.stdout.pipe(log, { end: false })
    child.stderr.pipe(log, { end: false })
    child.on('close', (code) => {
      log.end(() => resolve({ code, seconds: (Date.now() - started) / 1000, logFile, names }))
    })
  })
}

/** The lines worth showing from a failed process: its failures and what they logged, not the RUN noise. */
function failureExcerpt(text) {
  const keep = text.split('\n').filter((l) => l && !/^(=== (RUN|PAUSE|CONT|NAME)|\s*--- (PASS|SKIP)|PASS$|ok\s)/.test(l))
  return keep.slice(-80).join('\n')
}

async function runAll(bin, cwd, groups, timeout, dir, label) {
  const runs = await Promise.all(groups.filter((g) => g.length).map((g, i) => runProcess(bin, cwd, g, timeout, path.join(dir, `${label}-${i + 1}.log`))))
  const passed = {}
  const failed = []
  let broken = false
  for (const r of runs) {
    const text = readFileSync(r.logFile, 'utf8')
    const res = parseResults(text)
    Object.assign(passed, res.passed)
    failed.push(...res.failed)
    process.stdout.write(`  ${label} process: ${r.names.length} tests, ${r.seconds.toFixed(0)} s, exit ${r.code}\n`)
    if (r.code !== 0) {
      process.stdout.write(failureExcerpt(text).replace(/^/gm, '    | ') + '\n')
      // Exit non-zero with no failed test named: a panic, a timeout, a crash.
      if (res.failed.length === 0) broken = true
    }
  }
  return { passed, failed: failed.sort(), broken }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const cwd = path.join(NATIVE, opts.pkg)
  const dir = mkdtempSync(path.join(tmpdir(), 'native-shards-'))
  const weights = opts.weights && existsSync(opts.weights) ? JSON.parse(readFileSync(opts.weights, 'utf8')) : {}
  const started = Date.now()
  const bin = compile(opts.pkg, opts.race, dir)
  const all = list(bin, cwd)
  const mine = pickShard(all, opts.shard[0], opts.shard[1], weights, parseHeadStart(opts.headStart, opts.procs))
  const groups = partition(mine, opts.procs, weights)
  process.stdout.write(`${opts.pkg}${opts.race ? ' -race' : ''}: ${mine.length} of ${all.length} tests (shard ${opts.shard.join('/')}) in ${groups.length} processes; logs in ${dir}\n`)
  const first = await runAll(bin, cwd, groups, opts.timeout, dir, 'run')
  let { passed, failed, broken } = first
  if (failed.length && !broken && opts.retry) {
    process.stdout.write(`once more, alone: ${failed.join(' ')}\n`)
    const again = await runAll(bin, cwd, [failed], opts.timeout, dir, 'retry')
    Object.assign(passed, again.passed)
    if (again.failed.length === 0 && !again.broken) process.stdout.write(`GREEN on the second run; flaky under load: ${failed.join(' ')}\n`)
    failed = again.failed
    broken = again.broken
  }
  if (opts.times) writeFileSync(opts.times, JSON.stringify(passed, null, 1) + '\n')
  const slowest = Object.entries(passed).sort((a, b) => b[1] - a[1]).slice(0, 12)
  const sum = Object.values(passed).reduce((s, v) => s + v, 0)
  process.stdout.write(`wall ${((Date.now() - started) / 1000).toFixed(0)} s (incl. compile), test time ${sum.toFixed(0)} s; slowest:\n`)
  for (const [name, s] of slowest) process.stdout.write(`  ${s.toFixed(1).padStart(7)} s  ${name}\n`)
  if (broken || failed.length) {
    process.stdout.write(`FAIL ${failed.join(' ') || '(a process died with no failed test named: panic, timeout or crash)'}\n`)
    process.exit(1)
  }
}

// Run as a script, not when a test imports the helpers.
if (process.argv[1]?.endsWith('native-test-shards.mjs')) {
  main().catch((error) => {
    process.stderr.write(`native-test-shards: ${error.message}\n`)
    process.exit(2)
  })
}
