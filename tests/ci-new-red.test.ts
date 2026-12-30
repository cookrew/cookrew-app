// WHICH RED IS NEW. dev runs the tests of what changed, so most runs say nothing about most tests.
import { describe, expect, it } from 'vitest'
import { emptyBook, finishedRuns, foldRun, platformOf, readLog, readRun, type CiJob, type RedBook, type StandingRed } from '../scripts/ci-new-red.mjs'

const T = '2026-12-24T20:35:19.4021870Z '
const log = (...lines: string[]): string => lines.map((line) => T + line).join('\n')
const vitest = (files: Record<string, string[]>): string =>
  log(...Object.entries(files).flatMap(([file, reds]) => (reds.length ? [` ❯ ${file} (9 tests | ${reds.length} failed) 80ms`, ...reds.map((red) => ` FAIL  ${file} > ${red}`)] : [` ✓ ${file} (9 tests) 80ms`])))
const shards = (reds: string[], tail = 'wall 100 s (incl. compile), test time 90 s; slowest:'): string => log(tail, ...(reds.length ? [`FAIL ${reds.join(' ')}`] : []))

const job = (name: string, conclusion: string, steps: CiJob['steps'] = [{ name: 'Run it', conclusion: conclusion === 'failure' ? 'failure' : 'success' }]): CiJob => ({ name, conclusion, steps })
let n = 0
const run = (...jobs: [CiJob, string][]) => {
  n += 1
  return readRun({ id: n, sha: `sha${n}`, at: '', url: '' }, jobs.map(([j]) => j), (j) => jobs.find(([one]) => one === j)![1])
}
const play = (runs: ReturnType<typeof run>[]): { fresh: StandingRed[][]; book: RedBook } =>
  runs.reduce<{ fresh: StandingRed[][]; book: RedBook }>((at, one) => {
    const next = foldRun(at.book, one)
    return { fresh: [...at.fresh, next.fresh], book: next.book }
  }, { fresh: [], book: emptyBook() })
const words = (reds: StandingRed[]): string[] => reds.map((r) => `${r.seen}: ${r.id}`)

describe('readLog', () => {
  it('reads vitest by its file lines and its FAIL lines', () => {
    const { ran, failed } = readLog(vitest({ 'tests/a.test.ts': [], 'tests/b.test.ts': ['a door > opens'] }))
    expect([...ran]).toEqual(['tests/a.test.ts', 'tests/b.test.ts'])
    expect(failed).toEqual([{ key: 'tests/b.test.ts > a door > opens', unit: 'tests/b.test.ts', file: 'tests/b.test.ts' }])
  })

  it('reads a type error without its line, which moves', () => {
    expect(readLog(log("##[error]tests/host.test.ts(151,25): error TS2488: Type 'unknown'")).failed).toEqual([{ key: 'typecheck: tests/host.test.ts TS2488', unit: 'typecheck', file: 'tests/host.test.ts' }])
    expect(readLog(log("##[error]src/a.ts(1,5): error TS2353: 'gitGlance' does not exist in type 'string'.")).failed[0].names).toEqual(['gitGlance'])
  })

  it('reads Go packages, and native/app from the shard script’s last line, not from its excerpts', () => {
    const got = readLog(log('--- FAIL: TestLine (15.54s)', '    line_test.go:40: no', 'FAIL', 'FAIL\tgithub.com/x/y/native/core/console\t26.7s', 'ok  \tgithub.com/x/y/native/core/crash\t1.5s', '    | --- FAIL: TestOnlyOnce (1s)', 'wall 9 s (incl. compile), test time 8 s; slowest:', 'FAIL TestA TestB'))
    expect([...got.ran]).toEqual(['native/core/console', 'native/core/crash', 'native/app process', 'native/app'])
    expect(got.failed.map((r) => r.key)).toEqual(['native/core/console TestLine', 'native/app TestA', 'native/app TestB'])
    expect(got.failed[0].file).toBe('native/core/console/line_test.go')
  })

  it('does not take native/app for run when a process ended before the end of its tests', () => {
    const tail = ['wall 3700 s (incl. compile), test time 9000 s; slowest:', 'FAIL TestA TestB']
    const cut = readLog(log('  run process: 410 tests (251 done, 0 failed), 3601 s, exit 2', '  run process: 409 tests (407 done, 2 failed), 3559 s, exit 1', ...tail))
    expect([...cut.ran]).toEqual(['native/app process'])
    expect(cut.failed.map((r) => r.key)).toEqual(['native/app TestA', 'native/app TestB'])
    const whole = readLog(log('  run process: 410 tests (410 done, 0 failed), 5221 s, exit 0', '  run process: 409 tests (407 done, 2 failed), 4647 s, exit 1', '  retry process: 2 tests (0 done, 2 failed), 81 s, exit 1', ...tail))
    expect([...whole.ran]).toEqual(['native/app process', 'native/app'])
  })
})

describe('foldRun', () => {
  const green = (): [CiJob, string] => [job('related', 'success'), vitest({ 'tests/a.test.ts': [] })]
  const red = (): [CiJob, string] => [job('related', 'failure'), vitest({ 'tests/a.test.ts': ['works'] })]
  const elsewhere = (): [CiJob, string] => [job('related', 'success'), vitest({ 'tests/z.test.ts': [] })]

  it('says a red once: new after a green run, with the commits between', () => {
    const { fresh } = play([run(green()), run(red()), run(red())])
    expect(fresh.map(words)).toEqual([[], ['new: ubuntu tests/a.test.ts > works'], []])
    expect(fresh[1][0].after?.sha).not.toBe(fresh[1][0].sha)
  })

  it('a run that did not run the test ends nothing: the red is not told again when it is picked next', () => {
    const { fresh, book } = play([run(green()), run(red()), run(elsewhere()), run(red())])
    expect(fresh.map((f) => f.length)).toEqual([0, 1, 0, 0])
    expect(Object.keys(book.red)).toHaveLength(1)
  })

  it('a red that passed and comes back is told again', () => {
    expect(play([run(red()), run(green()), run(red())]).fresh.map(words)).toEqual([['first seen: ubuntu tests/a.test.ts > works'], [], ['new: ubuntu tests/a.test.ts > works']])
  })

  it('is "first seen", from the last run that ran it, when runs between did not', () => {
    const first = run(green())
    const { fresh } = play([first, run(elsewhere()), run(red())])
    expect(words(fresh[2])).toEqual(['first seen: ubuntu tests/a.test.ts > works'])
    expect(fresh[2][0].after?.sha).toBe(first.sha)
  })

  // 12-30: a test the night before never reached, cut at its hour, was told as green in that night.
  it('a race night cut before the end of its tests is no green night for the ones it never reached', () => {
    const night = (ended: string, ...reds: string[]): [CiJob, string] => [job('race', 'failure'), log(ended, 'wall 9 s (incl. compile), test time 8 s; slowest:', `FAIL ${reds.join(' ')}`)]
    const whole = run(night('  run process: 3 tests (2 done, 1 failed), 9 s, exit 1', 'TestOld'))
    const cut = run(night('  run process: 3 tests (0 done, 1 failed), 9 s, exit 2', 'TestOld'))
    const { fresh } = play([whole, cut, run(night('  run process: 3 tests (1 done, 2 failed), 9 s, exit 1', 'TestNeverReached', 'TestOld'))])
    expect(words(fresh[2])).toEqual(['first seen: race native/app TestNeverReached'])
    expect(fresh[2][0].after?.sha).toBe(whole.sha)
  })

  // 12-24: a type error stood five runs and hid the tests behind it.
  it('a typecheck that stops the job ends no test’s red, and a passing one ends the type error', () => {
    const typed: [CiJob, string] = [job('related', 'failure', [{ name: 'Run npm run typecheck', conclusion: 'failure' }]), log('##[error]tests/h.test.ts(1,2): error TS2488: x')]
    const passing: [CiJob, string] = [job('related', 'failure', [{ name: 'Run npm run typecheck', conclusion: 'success' }, { name: 'The tests', conclusion: 'failure' }]), vitest({ 'tests/a.test.ts': ['works'] })]
    const { book, fresh } = play([run(red()), run(typed), run(passing)])
    expect(Object.keys(book.red)).toEqual(['ubuntu tests/a.test.ts > works'])
    expect(fresh.map((f) => f.length)).toEqual([1, 1, 0])
  })

  it('a job no runner took, or a cancelled one, is no result', () => {
    const taken: [CiJob, string] = [job('native (test, 1/1)', 'failure'), shards(['TestA'])]
    const starved: [CiJob, string] = [job('native (test, 1/1)', 'cancelled', []), '']
    const { book, fresh } = play([run(taken), run(starved), run(taken)])
    expect(fresh.map((f) => f.length)).toEqual([1, 0, 0])
    expect(Object.keys(book.red)).toEqual(['native native/app TestA'])
  })

  it('every shard green ends every red of that system, and of no other', () => {
    const win: [CiJob, string] = [job('check (windows-2022, 1/2)', 'failure'), vitest({ 'tests/a.test.ts': ['works'] })]
    const whole: [CiJob, string][] = [[job('check (ubuntu-latest, 1/2)', 'success'), ''], [job('check (ubuntu-latest, 2/2)', 'success'), '']]
    expect(Object.keys(play([run(red()), run(win, ...whole)]).book.red)).toEqual(['windows tests/a.test.ts > works'])
  })

  it('reads no log of a system where everything passed, and still knows the range of its next red', () => {
    const read: string[] = []
    const jobs = [job('check (ubuntu-latest, 1/2)', 'success'), job('check (ubuntu-latest, 2/2)', 'success')]
    const whole = readRun({ id: 900, sha: 'whole', at: '', url: '' }, jobs, (j) => { read.push(j.name); return '' })
    expect(read).toEqual([])
    const next = readRun({ id: 901, sha: 'next', at: '', url: '' }, [job('check (ubuntu-latest, 1/2)', 'failure')], () => vitest({ 'tests/a.test.ts': ['works'] }))
    const { fresh } = play([whole, next])
    expect(fresh[1][0]).toMatchObject({ seen: 'new', after: { sha: 'whole', run: 900 } })
  })

  it('names the step when a job failed with no test named', () => {
    const { fresh } = play([run([job('native (test, 1/1)', 'failure', [{ name: 'gofmt, go vet, WebAssembly vet', conclusion: 'failure' }]), ''])])
    expect(fresh[0][0].key).toBe('native (test, 1/1): gofmt, go vet, WebAssembly vet')
    const mended = foldRun(play([run([job('native (test, 1/1)', 'failure', [{ name: 'gofmt', conclusion: 'failure' }]), ''])]).book, run([job('native (test, 1/1)', 'failure', [{ name: 'gofmt', conclusion: 'success' }, { name: 'native/app', conclusion: 'failure' }]), shards(['TestA'])]))
    expect(Object.keys(mended.book.red)).toEqual(['native native/app TestA'])
  })
})

it('reads runs in order and stops before one that is still going', () => {
  const row = (id: number, status = 'completed', conclusion = 'success') => ({ id, head_sha: `s${id}`, created_at: '', html_url: '', status, conclusion })
  const api = (): string => JSON.stringify({ workflow_runs: [row(5), row(4, 'in_progress'), row(3), row(2, 'completed', 'skipped'), row(1)] })
  expect(finishedRuns('o/r', 'dev', 9, 0, api).map((r) => r.id)).toEqual([1, 3])
  expect(finishedRuns('o/r', 'dev', 9, 1, api).map((r) => r.id)).toEqual([3])
})

it('knows a job’s system by its name', () => {
  expect(['related', 'check (windows-2022, 1/3)', 'native (test, 1/1)', 'race'].map(platformOf)).toEqual(['ubuntu', 'windows', 'native', 'race'])
})
