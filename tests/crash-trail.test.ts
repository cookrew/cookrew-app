import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CRASH_DIR, type CrashReportFile } from '../src/shared/crash-report'
import {
  TRAIL_AGE_MS,
  TRAIL_DIR,
  TRAIL_ENTRIES,
  TRAIL_EVENTS,
  TRAIL_FILES,
  trailBreadcrumbs,
  trailLine,
  type TrailSource
} from '../src/shared/crash-trail'
import { USAGE_EVENTS } from '../src/shared/usage-events'
import { createCrashTrail } from '../src/main/crash-trail'
import { createCrashReporter } from '../src/main/crash-report'
import { createUsage } from '../src/main/usage'

/**
 * THE STEPS BEFORE A CRASH (breadcrumbs), the daemon's half: each process keeps
 * its last steps on disk, a line at a time, so they outlive it; a report carries
 * both processes' steps. The same cases hold native/core/crash/trail.go.
 */

interface Fixture {
  limits: { entries: number; ageMs: number }
  events: Record<TrailSource, Record<string, string[]>>
  cases: { name: string; until: number | null; daemon: string; app: string; breadcrumbs: unknown[] }[]
}

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'crash-trail-cases.json'), 'utf8')) as Fixture

describe('trailBreadcrumbs (shared/crash-trail.ts) — the cases native/core/crash is held to as well', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(trailBreadcrumbs({ daemon: c.daemon, app: c.app }, c.until)).toEqual(c.breadcrumbs)
  })

  it('keeps the limits and the lists the Go half keeps', () => {
    expect(TRAIL_ENTRIES).toBe(fixture.limits.entries)
    expect(TRAIL_AGE_MS).toBe(fixture.limits.ageMs)
    expect(TRAIL_EVENTS).toEqual(fixture.events)
  })

  it("the daemon's steps are its usage counts' events, and carry nothing else", () => {
    expect(Object.keys(TRAIL_EVENTS.daemon).sort()).toEqual([...USAGE_EVENTS].sort())
    expect(Object.values(TRAIL_EVENTS.daemon).every((fields) => fields.length === 0)).toBe(true)
  })

  it('a longer trail keeps its newest steps, at most the cap', () => {
    const until = 1_796_344_200_000
    const lines = Array.from({ length: TRAIL_ENTRIES + 30 }, (_, i) => trailLine({ t: until - 1_000_000 + i * 1_000, e: 'terminal_opened' })).join('')
    const out = trailBreadcrumbs({ daemon: lines }, until)
    expect(out).toHaveLength(TRAIL_ENTRIES)
    expect(out[0]?.timestamp).toBe((until - 1_000_000 + 30 * 1_000) / 1000)
    expect(out.at(-1)?.timestamp).toBe((until - 1_000_000 + (TRAIL_ENTRIES + 29) * 1_000) / 1000)
  })
})

describe("the daemon's trail on disk (main/crash-trail.ts)", () => {
  let base = ''
  let clock = 0
  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'crash-trail-'))
    clock = 1_796_344_000_000
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const fileOf = (source: TrailSource): string => path.join(base, CRASH_DIR, TRAIL_DIR, TRAIL_FILES[source])
  const trail = (env: Record<string, string> = {}) => createCrashTrail({ base, env, now: () => clock })
  const linesOf = (source: TrailSource): string[] => readFileSync(fileOf(source), 'utf8').split('\n').filter(Boolean)

  it("starts each run empty: a last run's steps are not this run's", () => {
    mkdirSync(path.dirname(fileOf('daemon')), { recursive: true })
    writeFileSync(fileOf('daemon'), trailLine({ t: clock - 5_000, e: 'pair_done' }))
    trail()
    expect(readFileSync(fileOf('daemon'), 'utf8')).toBe('')
  })

  it('writes each step at once, a line, so a process that dies the next moment leaves it behind', () => {
    const t = trail()
    t.note('terminal_opened')
    clock += 1_500
    t.note('agent_started')
    // Read straight from the disk: nothing waits for a flush.
    expect(linesOf('daemon').map((line) => JSON.parse(line))).toEqual([
      { t: 1_796_344_000_000, e: 'terminal_opened' },
      { t: 1_796_344_001_500, e: 'agent_started' }
    ])
  })

  it('takes only the names on its list', () => {
    const t = trail()
    t.note('prompt_sent')
    t.note('__proto__')
    t.note('terminal_opened')
    expect(linesOf('daemon').map((line) => JSON.parse(line).e)).toEqual(['terminal_opened'])
  })

  it('stays small: a burst is cut back to the newest steps, and the report still has the cap', () => {
    const t = trail()
    for (let i = 0; i < TRAIL_ENTRIES * 2 + 50; i++) {
      clock += 10
      t.note(i % 2 === 0 ? 'terminal_opened' : 'agent_started')
    }
    expect(linesOf('daemon').length).toBeLessThanOrEqual(TRAIL_ENTRIES * 2)
    const crumbs = t.breadcrumbs()
    expect(crumbs).toHaveLength(TRAIL_ENTRIES)
    expect(crumbs.at(-1)?.timestamp).toBe(clock / 1000)
  })

  it("carries the app's steps too (its trail beside this one), in time order", () => {
    const t = trail()
    mkdirSync(path.dirname(fileOf('app')), { recursive: true })
    writeFileSync(fileOf('app'), trailLine({ t: clock - 2_000, e: 'daemon_started' }) + trailLine({ t: clock + 500, e: 'power', d: { state: 'resume' } }))
    t.note('terminal_opened')
    clock += 1_000
    expect(t.breadcrumbs().map((b) => `${b.category}:${b.message}`)).toEqual(['app:daemon_started', 'daemon:terminal_opened', 'app:power'])
  })

  it('a served session or a sandbox keeps no trail at all', () => {
    const runs: Record<string, string>[] = [{ COOKREW_SERVED: '1' }, { COOKREW_SESSION: 's1' }]
    for (const env of runs) {
      const t = trail(env)
      t.note('terminal_opened')
      expect(t.breadcrumbs()).toEqual([])
    }
    expect(existsSync(path.join(base, CRASH_DIR))).toBe(false)
  })
})

describe('what the trail is fed, and where it goes', () => {
  let base = ''
  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'crash-trail-'))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('every usage count is a step (main/usage.ts): the start, an update, and what the person did', () => {
    const steps: string[] = []
    writeFileSync(path.join(base, 'usage.json'), JSON.stringify({ days: {}, local: {}, counted: [], lastVersion: '0.7.4' }))
    const usage = createUsage({
      appVersion: '0.7.5',
      base,
      env: {},
      now: () => Date.UTC(2026, 11, 4, 2, 0, 0),
      isOn: () => false,
      installId: () => null,
      schedule: () => {},
      trail: (event) => steps.push(event)
    })
    usage.count('terminal_opened')
    usage.count('agent_started')
    expect(steps).toEqual(['update_installed', 'app_started', 'terminal_opened', 'agent_started'])
  })

  it("a report carries both processes' last steps as Sentry breadcrumbs, redacted like the rest", () => {
    const now = 1_796_344_200_000
    const trail = createCrashTrail({ base, env: {}, now: () => now })
    trail.note('terminal_opened')
    const appFile = path.join(base, CRASH_DIR, TRAIL_DIR, TRAIL_FILES.app)
    mkdirSync(path.dirname(appFile), { recursive: true })
    // A value shaped like a key passes the field's shape: the redaction still takes it out.
    writeFileSync(appFile, trailLine({ t: now - 60_000, e: 'power', d: { state: 'AKIAABCDEFGHIJKLMNOP' } }))
    const reporter = createCrashReporter({
      appVersion: '0.7.5',
      base,
      env: { COOKREW_SHELL: 'native' },
      home: '/Users/alice',
      now: () => now,
      pid: 4242,
      platform: 'darwin',
      osRelease: '25.1.0',
      breadcrumbs: trail.breadcrumbs
    })
    const id = reporter.capture('js-exception', new TypeError('boom'))
    expect(id).not.toBeNull()
    const report = JSON.parse(readFileSync(path.join(base, CRASH_DIR, `${id}.json`), 'utf8')) as CrashReportFile
    expect(report.event.breadcrumbs).toEqual([
      { timestamp: (now - 60_000) / 1000, type: 'default', category: 'app', level: 'info', message: 'power', data: { state: '[token]' } },
      { timestamp: now / 1000, type: 'default', category: 'daemon', level: 'info', message: 'terminal_opened' }
    ])
  })

  it('a trail that cannot be read is a report without steps, never no report', () => {
    const reporter = createCrashReporter({
      appVersion: '0.7.5',
      base,
      env: {},
      home: '/Users/alice',
      breadcrumbs: () => {
        throw new Error('disk gone')
      }
    })
    const id = reporter.capture('js-exception', new Error('boom'))
    expect(id).not.toBeNull()
    const report = JSON.parse(readFileSync(path.join(base, CRASH_DIR, `${id}.json`), 'utf8')) as CrashReportFile
    expect(report.event.breadcrumbs).toBeUndefined()
  })
})
