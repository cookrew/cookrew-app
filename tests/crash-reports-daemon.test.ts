import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { redact, redactDeep } from '../src/shared/crash-redact'
import { CRASH_DIR, isEventId, type CrashReportFile } from '../src/shared/crash-report'
import { createCrashReporter, pendingReports, REJECTIONS_PER_RUN } from '../src/main/crash-report'
import { installProcessGuards } from '../src/main/process-guards'

/**
 * CRASH REPORTS, the daemon's half: redacted before they touch the disk (the
 * same cases the Go half is held to), written as Sentry events, never sent.
 */

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'crash-redact-cases.json'), 'utf8')) as {
  home: string
  cases: { name: string; in: string; out: string }[]
}

describe('redact (shared/crash-redact.ts) — the cases native/core/crash is held to as well', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(redact(c.in, fixture.home)).toBe(c.out)
  })

  it('reaches every string in a value, keys included, and keeps the shape', () => {
    const out = redactDeep(
      { message: 'at /Users/alice/x', nested: [{ 'alice@example.com': 3, token: 'Bearer abcdefghijkl' }], n: 1, ok: true, none: null },
      '/Users/alice'
    )
    expect(out).toEqual({ message: 'at ~/x', nested: [{ '[email]': 3, token: 'Bearer [token]' }], n: 1, ok: true, none: null })
  })
})

describe('the daemon writes reports (main/crash-report.ts)', () => {
  let base = ''
  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'crash-'))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const reporter = (env: Record<string, string> = { COOKREW_SHELL: 'native' }) =>
    createCrashReporter({
      appVersion: '0.7.1',
      base,
      env,
      home: '/Users/alice',
      now: () => Date.UTC(2026, 11, 2, 13, 0, 0),
      pid: 4242,
      platform: 'darwin',
      osRelease: '25.1.0'
    })

  const read = (id: string): CrashReportFile => JSON.parse(readFileSync(path.join(base, CRASH_DIR, `${id}.json`), 'utf8'))

  it('an uncaught exception becomes a redacted Sentry event on disk, and nothing goes out', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const error = new TypeError('cannot open /Users/alice/.cookrew/x for alice@example.com with sk-ant-api03-AbCdEfGhIjKlMnOp')
    error.stack = [
      `TypeError: ${error.message}`,
      '    at openStore (/Users/alice/Applications/Cookrew.app/Contents/Resources/app.asar/out/daemon/index.js:10:5)',
      '    at async boot (/Users/alice/src/main/index.ts:20:3)',
      '    at node:internal/process/task_queues:95:5'
    ].join('\n')
    const id = reporter().capture('js-exception', error)
    expect(isEventId(id)).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    const report = read(id as string)
    expect(report).toMatchObject({ schema: 1, id, kind: 'js-exception', pid: 4242, attachments: [] })
    const event = report.event as Record<string, any>
    expect(event).toMatchObject({
      event_id: id,
      platform: 'node',
      level: 'fatal',
      release: 'cookrew@0.7.1',
      environment: 'mygo',
      tags: { kind: 'js-exception', shell: 'mygo', process: 'cookrewd' },
      contexts: { os: { name: 'macOS', version: '25.1.0' } }
    })
    const exception = event.exception.values[0]
    expect(exception.type).toBe('TypeError')
    expect(exception.value).toBe('cannot open ~/.cookrew/x for [email] with [token]')
    const frames = exception.stacktrace.frames as { filename: string; function: string; in_app: boolean }[]
    // Sentry orders frames oldest first.
    expect(frames.map((f) => f.function)).toEqual(['?', 'boot', 'openStore'])
    expect(frames[2].filename).toBe('~/Applications/Cookrew.app/Contents/Resources/app.asar/out/daemon/index.js')
    expect(frames[0].in_app).toBe(false)
    const raw = readFileSync(path.join(base, CRASH_DIR, `${id}.json`), 'utf8')
    for (const secret of ['/Users/alice', 'alice@example.com', 'sk-ant-']) expect(raw).not.toContain(secret)
    expect(raw).not.toMatch(/server_name|hostname/)
  })

  it("an async frame with no function's name is still the runtime's own, not ours (seen on a real GlitchTip)", () => {
    const error = new Error('boom')
    error.stack = [
      'Error: boom',
      '    at openStore (file:///Users/alice/app/out/daemon/index.js:10:5)',
      '    at async node:internal/modules/esm/loader:650:26',
      '    at async boot (/Users/alice/src/main/index.ts:20:3)'
    ].join('\n')
    const id = reporter().capture('js-exception', error)
    const event = read(id as string).event as Record<string, any>
    const frames = event.exception.values[0].stacktrace.frames as { filename: string; function: string; in_app: boolean }[]
    expect(frames.map((f) => [f.function, f.filename, f.in_app])).toEqual([
      ['boot', '~/src/main/index.ts', true],
      ['?', 'node:internal/modules/esm/loader', false],
      ['openStore', 'file://~/app/out/daemon/index.js', true]
    ])
  })

  it('beforeSend always answers null: the SDK is never handed something to send', () => {
    expect(reporter().beforeSend({ event_id: 'a'.repeat(32), message: 'x' }, 'js-exception')).toBeNull()
    expect(pendingReports(base)).toEqual([`${'a'.repeat(32)}.json`])
  })

  it('a rejection is written once per kind, and only a few a run', () => {
    const r = reporter({})
    const same = (): Error => {
      const e = new Error('same')
      e.stack = 'Error: same\n    at loop (/x/a.js:1:1)'
      return e
    }
    expect(r.capture('js-rejection', same())).not.toBeNull()
    expect(r.capture('js-rejection', same())).toBeNull()
    for (let i = 0; i < 10; i += 1) {
      const e = new Error(`other ${i}`)
      e.stack = `Error: other\n    at f${i} (/x/b.js:${i + 1}:1)`
      r.capture('js-rejection', e)
    }
    expect(pendingReports(base)).toHaveLength(REJECTIONS_PER_RUN)
    const one = read(pendingReports(base)[0].replace('.json', ''))
    expect(one.event.environment).toBe('electron')
    expect(one.event.level).toBe('error')
  })

  it("a SyntaxError's message is omitted: JSON.parse quotes the text it was given", () => {
    let thrown: unknown
    try {
      JSON.parse('fix the secret login bug for my client')
    } catch (error) {
      thrown = error
    }
    const id = reporter().capture('js-exception', thrown) as string
    const exception = (read(id).event as any).exception.values[0]
    expect(exception.type).toBe('SyntaxError')
    expect(exception.value).toBe('message omitted (a SyntaxError can quote its input)')
    expect(readFileSync(path.join(base, CRASH_DIR, `${id}.json`), 'utf8')).not.toContain('fix the sec')
  })

  it('a non-Error rejection still makes a report', () => {
    const id = reporter().capture('js-rejection', { code: 42 })
    expect((read(id as string).event as any).exception.values[0].value).toContain('Non-Error rejection')
  })

  it('a served session writes nothing', () => {
    expect(reporter({ COOKREW_SERVED: '1' }).capture('js-exception', new Error('x'))).toBeNull()
    expect(readdirSync(base)).toEqual([])
  })
})

describe('process-guards hands faults to the crash writer', () => {
  const handlersOf = () => {
    const handlers = new Map<string, (value: unknown) => void>()
    const target = { on: (event: string, fn: (value: unknown) => void) => handlers.set(event, fn) } as unknown as Pick<NodeJS.Process, 'on'>
    return { handlers, target }
  }

  it('writes the report before exit, for an exception and for a rejection', () => {
    const order: string[] = []
    const { handlers, target } = handlersOf()
    installProcessGuards({
      target,
      append: () => undefined,
      workspace: () => ({ id: 'w', name: 'w' }),
      flush: () => void order.push('flush'),
      exit: () => void order.push('exit'),
      log: () => undefined,
      crash: (kind) => void order.push(kind)
    })
    handlers.get('unhandledRejection')?.(new Error('later'))
    handlers.get('uncaughtException')?.(new Error('now'))
    expect(order).toEqual(['js-rejection', 'js-exception', 'flush', 'exit'])
  })

  it('a writer that throws does not stop the exit', () => {
    const exits: number[] = []
    const { handlers, target } = handlersOf()
    installProcessGuards({
      target,
      append: () => undefined,
      workspace: () => ({ id: 'w', name: 'w' }),
      flush: () => undefined,
      exit: (code) => void exits.push(code),
      log: () => undefined,
      crash: () => {
        throw new Error('disk full')
      }
    })
    handlers.get('uncaughtException')?.(new Error('now'))
    expect(exits).toEqual([1])
  })
})
