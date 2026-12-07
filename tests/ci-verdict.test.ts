// THE GATE TRUSTS CI ONLY WHEN CI RAN ALL OF WHAT THE GATE WOULD.
import { describe, expect, it } from 'vitest'
import { ciVerdict, earlyFailure, pickRun, treeTwins } from '../scripts/ci-verdict.mjs'

const done = (name: string, conclusion = 'success') => ({ name, status: 'completed', conclusion })
const running = (name: string) => ({ name, status: 'in_progress', conclusion: null })
const full = () => [
  ...[1, 2, 3].flatMap((i) => [done(`check (ubuntu-latest, ${i}/3)`), done(`check (macos-latest, ${i}/3)`)]),
  done('check (windows-2022, 1/3)', 'failure'),
  done('native (test, 1/1)'),
  ...[1, 2, 3].map((i) => done(`native (race, ${i}/3)`)),
  done('phone-core')
]

describe('ciVerdict', () => {
  it('is green when every gating job passed, Windows aside (issue #80)', () => {
    expect(ciVerdict(full()).verdict).toBe('green')
  })

  it('is red on any failed gating job, and names it', () => {
    const jobs = full().map((j) => (j.name === 'native (race, 2/3)' ? done(j.name, 'failure') : j))
    expect(ciVerdict(jobs)).toEqual({ verdict: 'red', failed: ['native (race, 2/3)'] })
  })

  it('waits while another gating job is still running, then red', () => {
    const jobs = [
      { name: 'check (macos-latest, 1/3)', status: 'completed', conclusion: 'failure' },
      { name: 'native (test, 1/1)', status: 'in_progress', conclusion: null }
    ]
    expect(ciVerdict(jobs).verdict).toBe('pending')
  })

  it('counts a cancelled gating job as red, never as passed', () => {
    const jobs = full().map((j) => (j.name === 'check (macos-latest, 2/3)' ? done(j.name, 'cancelled') : j))
    expect(ciVerdict(jobs).verdict).toBe('red')
  })

  // A release's bump and merge skip the tests CI already ran on the commit before
  // the bump (scripts/release-trust.mjs): skipped is not a failure.
  it('is green when the gating jobs were skipped as trusted', () => {
    const jobs = full().map((j) => (j.name === 'phone-core' ? j : { ...j, conclusion: 'skipped' }))
    expect(ciVerdict(jobs).verdict).toBe('green')
  })

  it('is pending while a gating job runs', () => {
    const jobs = full().map((j) => (j.name === 'native (test, 1/1)' ? running(j.name) : j))
    expect(ciVerdict(jobs).verdict).toBe('pending')
  })

  it('is incomplete for a run of a ci.yml without the native jobs', () => {
    const v = ciVerdict(full().filter((j) => !j.name.startsWith('native')))
    expect(v.verdict).toBe('incomplete')
    expect(v.missing).toEqual(['native tests', 'native -race'])
  })
})

describe('pickRun', () => {
  it('takes the newest run that nobody cancelled', () => {
    const runs = [
      { id: 1, conclusion: 'success', created_at: '2026-12-05T01:00:00Z' },
      { id: 2, conclusion: 'cancelled', created_at: '2026-12-05T03:00:00Z' },
      { id: 3, conclusion: null, created_at: '2026-12-05T02:00:00Z' }
    ]
    expect(pickRun(runs)?.id).toBe(3)
    expect(pickRun([runs[1]])).toBeNull()
  })
})

describe('earlyFailure', () => {
  it('is true when a shard has failed while the run still has jobs going', () => {
    expect(earlyFailure([
      { name: 'check (macos-latest, 1/3)', status: 'completed', conclusion: 'failure' },
      { name: 'native (race, 1/1)', status: 'in_progress', conclusion: null }
    ])).toBe(true)
  })
  it('is false once every job has come to rest, and when nothing failed', () => {
    expect(earlyFailure([
      { name: 'check (macos-latest, 1/3)', status: 'completed', conclusion: 'failure' },
      { name: 'native (race, 1/1)', status: 'completed', conclusion: 'success' }
    ])).toBe(false)
    expect(earlyFailure([
      { name: 'check (macos-latest, 1/3)', status: 'completed', conclusion: 'success' },
      { name: 'native (race, 1/1)', status: 'in_progress', conclusion: null }
    ])).toBe(false)
  })
})

// 12-07: main's merge of 0.7.24 had the very tree of 534d5a2af, which a gate
// had passed minutes before, and still ran all six macOS jobs.
describe('treeTwins', () => {
  const run = (id: number, tree: string, conclusion: string | null = 'success', status = 'completed') => ({ id, status, conclusion, head_commit: { tree_id: tree } })

  it('finds a successful run of another commit with the same tree', () => {
    expect(treeTwins([run(1, 'aaa'), run(2, 'bbb')], 'aaa').map((r) => r.id)).toEqual([1])
  })

  it('never counts a failed, cancelled or unfinished run, nor the run asking', () => {
    const runs = [run(1, 'aaa', 'failure'), run(2, 'aaa', 'cancelled'), run(3, 'aaa', null, 'in_progress'), run(4, 'aaa')]
    expect(treeTwins(runs, 'aaa', 4)).toEqual([])
  })

  it('finds nothing without a tree to match', () => {
    expect(treeTwins([run(1, 'aaa')], null)).toEqual([])
    expect(treeTwins([{ id: 1, status: 'completed', conclusion: 'success', head_commit: null }], 'aaa')).toEqual([])
  })
})
