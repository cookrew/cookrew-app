// The reader's two ways of not reading (src/main/subagent-reader.ts): a
// subagent too old to be shown, and a main transcript whose signals the run
// before kept (src/main/subagent-signals-store.ts).
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { SubagentInfo } from '../src/shared/subagents'
import { factsOf, infoOf, mainSignalsOf, turnSubagents, type MainSignals, type Notified } from '../src/main/subagents'
import { keptReturned, SubagentReader, tooOldToShow } from '../src/main/subagent-reader'
import { keptMainsOf, keptMainsText, SignalsStore, type KeptMain } from '../src/main/subagent-signals-store'

const roots: string[] = []
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

const T0 = Date.parse('2026-12-01T00:00:00.000Z')
const MIN = 60_000
const iso = (ms: number): string => new Date(ms).toISOString()
const j = (rec: object): string => JSON.stringify(rec)

const human = (ms: number, text = 'go'): string => j({ type: 'user', timestamp: iso(ms), origin: { kind: 'human' }, message: { role: 'user', content: text } })
const brief = (ms: number): string => j({ type: 'user', isSidechain: true, timestamp: iso(ms), message: { role: 'user', content: 'do it' } })
const working = (ms: number): string =>
  j({ type: 'assistant', isSidechain: true, timestamp: iso(ms), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { description: 'run' } }] } })
const reply = (ms: number): string =>
  j({ type: 'assistant', isSidechain: true, timestamp: iso(ms), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } })
const meta = (extra: object = {}): string => j({ agentType: 'Explore', description: 'look', toolUseId: 'toolu_1', requestShape: 'foreground', ...extra })
const returned = (ms: number, id: string, isError = false): string =>
  j({ type: 'user', timestamp: iso(ms), toolUseResult: { status: 'completed' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } })
const monitorCall = (ms: number, id: string): string =>
  j({ type: 'assistant', timestamp: iso(ms), message: { content: [{ type: 'tool_use', id, name: 'Monitor', input: { description: 'watch the build' } }] } })
const monitorStarted = (ms: number, id: string, taskId: string): string =>
  j({ type: 'user', timestamp: iso(ms), toolUseResult: { taskId, timeoutMs: null }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id }] } })
const filler = (ms: number): string => j({ type: 'system', timestamp: iso(ms), text: 'x'.repeat(4000) })

interface World {
  readonly root: string
  readonly transcript: string
  readonly dir: string
}

function world(lines: readonly string[]): World {
  const root = mkdtempSync(path.join(tmpdir(), 'srk-'))
  roots.push(root)
  const transcript = path.join(root, 'sess.jsonl')
  const dir = path.join(root, 'sess', 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(transcript, lines.map((line) => `${line}\n`).join(''))
  return { root, transcript, dir }
}

/** A subagent's two files, last written at `writtenAt`. */
function subagent(dir: string, id: string, metaText: string, lines: readonly string[], writtenAt: number): void {
  const file = path.join(dir, `agent-${id}.jsonl`)
  writeFileSync(path.join(dir, `agent-${id}.meta.json`), metaText)
  writeFileSync(file, lines.map((line) => `${line}\n`).join(''))
  utimesSync(file, writtenAt / 1000, writtenAt / 1000)
}

/** What the reader holds, for the tests that ask what it did not read. */
const held = (reader: SubagentReader): { subs: Map<string, unknown>; mains: Map<string, KeptMain> } => reader as unknown as { subs: Map<string, unknown>; mains: Map<string, KeptMain> }

describe('tooOldToShow', () => {
  it('is true only of what was last written before this turn and before the live process', () => {
    const window = { turnStart: T0 + 60 * MIN, processStartedAt: T0 + 30 * MIN }
    expect(tooOldToShow(T0, window)).toBe(true)
    // Written under the live process: it may be running.
    expect(tooOldToShow(T0 + 40 * MIN, window)).toBe(false)
    // Written in this turn.
    expect(tooOldToShow(T0 + 61 * MIN, window)).toBe(false)
    // Within the margin of the process's start: read, to be sure.
    expect(tooOldToShow(T0 + 26 * MIN, window)).toBe(false)
  })

  it('with no prompt and no live process nothing can be shown', () => {
    expect(tooOldToShow(T0, { turnStart: null, processStartedAt: null })).toBe(true)
    expect(tooOldToShow(T0, { turnStart: null, processStartedAt: T0 - MIN })).toBe(false)
    expect(tooOldToShow(T0, { turnStart: T0 - MIN, processStartedAt: null })).toBe(false)
  })
})

describe('a subagent too old to be shown', () => {
  it('is not read, and the card shows what it showed', async () => {
    const { transcript, dir } = world([human(T0 + 100 * MIN)])
    subagent(dir, 'old', meta({ finished: true }), [brief(T0 + MIN), reply(T0 + 2 * MIN)], T0 + 2 * MIN)
    subagent(dir, 'now', meta(), [brief(T0 + 101 * MIN), working(T0 + 102 * MIN)], T0 + 102 * MIN)
    const reader = new SubagentReader()
    const shown = await reader.read(transcript, T0 + 50 * MIN)
    expect(shown.map((s) => [s.id, s.state])).toEqual([['now', 'running']])
    expect([...held(reader).subs.keys()].map((file) => path.basename(file))).toEqual(['agent-now.jsonl'])
  })

  it('is read again once its parent sends it back to work', async () => {
    const resumed = j({ type: 'user', timestamp: iso(T0 + 101 * MIN), toolUseResult: { resumedAgentId: 'old' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_send' }] } })
    const { transcript, dir } = world([human(T0 + 100 * MIN), resumed])
    subagent(dir, 'old', meta({ finished: true, requestShape: 'background' }), [brief(T0 + MIN), reply(T0 + 2 * MIN)], T0 + 2 * MIN)
    const shown = await new SubagentReader().read(transcript, T0 + 50 * MIN)
    expect(shown.map((s) => [s.id, s.state, s.startedAt])).toEqual([['old', 'running', T0 + 101 * MIN]])
  })

  it('shows what reading every subagent showed, whatever their ages', async () => {
    let state = 99
    const random = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 0x100000000
    }
    for (let round = 0; round < 60; round += 1) {
      const turnStart = random() < 0.15 ? null : T0 + Math.floor(random() * 200) * MIN
      const processStartedAt = random() < 0.3 ? null : T0 + Math.floor(random() * 200) * MIN
      const { transcript, dir } = world(turnStart === null ? [filler(T0)] : [human(turnStart)])
      const expected: SubagentInfo[] = []
      for (let n = 0; n < 12; n += 1) {
        const startedAt = T0 + Math.floor(random() * 200) * MIN
        const lastAt = startedAt + Math.floor(random() * 20) * MIN
        const metaText = meta(random() < 0.4 ? { finished: true } : {})
        const lines = random() < 0.5 ? [brief(startedAt), reply(lastAt)] : [brief(startedAt), working(lastAt)]
        // A file is last written when its last record is, or later (a copy, a touch).
        subagent(dir, `s${n}`, metaText, lines, lastAt + (random() < 0.2 ? Math.floor(random() * 300) * MIN : 0))
        const facts = factsOf(metaText, lines)
        if (facts) expected.push(infoOf(`s${n}`, facts, { processStartedAt }))
      }
      const shown = await new SubagentReader().read(transcript, processStartedAt)
      expect(shown, `round ${round}`).toEqual(turnSubagents(expected, turnStart))
    }
  })

  it('goes for a workflow run too: one last journaled before this turn is not opened', async () => {
    const { root, transcript, dir } = world([human(T0 + 100 * MIN)])
    const run = (id: string, writtenAt: number): void => {
      const runDir = path.join(dir, 'workflows', id)
      mkdirSync(runDir, { recursive: true })
      const journal = path.join(runDir, 'journal.jsonl')
      writeFileSync(journal, `${j({ type: 'started', agentId: 'w1', label: 'search', phase: 'Search' })}\n`)
      subagent(runDir, 'w1', meta(), [brief(writtenAt - MIN), working(writtenAt)], writtenAt)
      utimesSync(journal, writtenAt / 1000, writtenAt / 1000)
    }
    run('wf-old', T0 + 3 * MIN)
    run('wf-now', T0 + 103 * MIN)
    const reader = new SubagentReader()
    const shown = await reader.read(transcript, T0 + 50 * MIN)
    expect(shown.map((s) => [s.id, s.state])).toEqual([['wf-now', 'running']])
    expect([...held(reader).subs.keys()].map((file) => path.relative(root, file))).toEqual([path.join('sess', 'subagents', 'workflows', 'wf-now', 'agent-w1.jsonl')])
  })
})

describe('keptReturned', () => {
  it('keeps the results a known subagent can ask for and the newest ones', () => {
    const all = new Map<string, Notified>(Array.from({ length: 300 }, (_, n) => [`r${n}`, 'completed']))
    const kept = keptReturned(all, new Set(['r5', 'r299', 'never-returned']))
    expect(kept.size).toBe(257)
    expect(kept.has('r5')).toBe(true)
    expect(kept.has('r43')).toBe(false)
    expect(kept.has('r44')).toBe(true)
    expect(keptReturned(all, undefined).size).toBe(256)
    const few = new Map<string, Notified>([['a', 'failed']])
    expect([...keptReturned(few, undefined)]).toEqual([['a', 'failed']])
  })
})

const signalsOf = (lines: readonly string[]): MainSignals => mainSignalsOf(lines)

describe('the signals file', () => {
  const sample = (): Map<string, KeptMain> =>
    new Map([
      [
        '/sessions/a.jsonl',
        {
          ino: 42,
          offset: 9000,
          processStartedAt: T0,
          mark: 'ab'.repeat(16),
          signals: signalsOf([
            human(T0 + MIN),
            monitorCall(T0 + 2 * MIN, 'toolu_m'),
            monitorStarted(T0 + 3 * MIN, 'toolu_m', 'mon1'),
            returned(T0 + 4 * MIN, 'toolu_x'),
            j({ type: 'assistant', timestamp: iso(T0 + 5 * MIN), message: { content: [{ type: 'tool_use', id: 'toolu_p', name: 'Bash', input: { description: 'build' } }] } }),
            j({ type: 'user', timestamp: iso(T0 + 6 * MIN), toolUseResult: { resumedAgentId: 'agent7' }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_s' }] } }),
            j({ type: 'user', timestamp: iso(T0 + 7 * MIN), message: { content: '<task-notification><task-id>agent9</task-id><status>failed</status></task-notification>' } })
          ])
        }
      ],
      ['/sessions/b.jsonl', { ino: 7, offset: 0, processStartedAt: null, mark: null, signals: signalsOf([]) }]
    ])

  it('reads back what it wrote', () => {
    const before = sample()
    const after = keptMainsOf(keptMainsText(before))
    expect(after).toEqual(before)
    const a = after.get('/sessions/a.jsonl')?.signals
    expect(a?.turnStart).toBe(T0 + MIN)
    expect([...(a?.monitors.keys() ?? [])]).toEqual(['mon1'])
    expect(a?.returned.get('toolu_x')).toBe('completed')
    expect(a?.pendingTasks.get('toolu_p')).toEqual({ tool: 'Bash', description: 'build' })
    expect(a?.resumed.get('agent7')).toBe(T0 + 6 * MIN)
    expect(a?.notified.get('agent9')).toBe('failed')
  })

  it('leaves out an entry that is not what it writes, and reads nothing of another file', () => {
    const text = keptMainsText(sample())
    const file = JSON.parse(text) as { version: number; mains: [string, Record<string, unknown>][] }
    const broken = (change: (main: Record<string, unknown>) => void): number => {
      const copy = JSON.parse(text) as typeof file
      change(copy.mains[0][1])
      return keptMainsOf(JSON.stringify(copy)).size
    }
    expect(broken(() => undefined)).toBe(2)
    expect(broken((main) => (main.offset = -1))).toBe(1)
    expect(broken((main) => (main.ino = 'x'))).toBe(1)
    expect(broken((main) => (main.mark = 'not hex'))).toBe(1)
    expect(broken((main) => delete main.processStartedAt)).toBe(1)
    expect(broken((main) => (main.turnStart = 'now'))).toBe(1)
    expect(broken((main) => (main.returned = [['id', 'maybe']]))).toBe(1)
    expect(broken((main) => (main.notified = { id: 'failed' }))).toBe(1)
    expect(broken((main) => (main.resumed = [['id', null]]))).toBe(1)
    expect(broken((main) => (main.pendingTasks = [['id', { tool: 'Read', description: '' }]]))).toBe(1)
    expect(broken((main) => ((main.monitors as Record<string, unknown>[])[0].startedAt = null))).toBe(1)
    expect(broken((main) => ((main.monitors as Record<string, unknown>[])[0].ended = 'gone'))).toBe(1)
    expect(keptMainsOf(JSON.stringify({ ...file, version: 2 })).size).toBe(0)
    expect(keptMainsOf('not json').size).toBe(0)
    expect(keptMainsOf('[]').size).toBe(0)
  })

  it('writes once after a while however often it is told, and gives each kept entry once', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'srk-store-'))
    roots.push(root)
    const file = path.join(root, 'deep', 'signals.json')
    const due: (() => void)[] = []
    const store = new SignalsStore(file, { schedule: (fn) => (due.push(fn), () => undefined) })
    expect(await store.take('/sessions/a.jsonl')).toBeNull()
    const current = sample()
    store.changed(() => current)
    store.changed(() => current)
    expect(due).toHaveLength(1)
    expect(existsSync(file)).toBe(false)
    due[0]()
    await store.save()
    expect(keptMainsOf(readFileSync(file, 'utf8'))).toEqual(current)

    const next = new SignalsStore(file)
    expect((await next.take('/sessions/a.jsonl'))?.offset).toBe(9000)
    expect(await next.take('/sessions/a.jsonl')).toBeNull()
  })

  it('keeps for a while what the last run kept and nobody asked for, then lets it go', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'srk-store-'))
    roots.push(root)
    const file = path.join(root, 'signals.json')
    writeFileSync(file, keptMainsText(sample()))
    let now = T0
    const store = new SignalsStore(file, { now: () => now, schedule: () => () => undefined })
    const taken = await store.take('/sessions/a.jsonl')
    const mine = new Map<string, KeptMain>([['/sessions/a.jsonl', { ...(taken as KeptMain), offset: 9500 }]])
    store.changed(() => mine)
    await store.save()
    const early = keptMainsOf(readFileSync(file, 'utf8'))
    expect([...early.keys()].sort()).toEqual(['/sessions/a.jsonl', '/sessions/b.jsonl'])
    expect(early.get('/sessions/a.jsonl')?.offset).toBe(9500)
    now += 11 * MIN
    await store.save()
    expect([...keptMainsOf(readFileSync(file, 'utf8')).keys()]).toEqual(['/sessions/a.jsonl'])
  })

  it('says a write that failed and goes on', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'srk-store-'))
    roots.push(root)
    // The state root's place is taken by a file: nothing can be written under it.
    writeFileSync(path.join(root, 'taken'), 'x')
    const said: unknown[][] = []
    const error = console.error
    console.error = (...args: unknown[]) => void said.push(args)
    try {
      const store = new SignalsStore(path.join(root, 'taken', 'signals.json'), { schedule: () => () => undefined })
      store.changed(() => sample())
      await expect(store.save()).resolves.toBeUndefined()
    } finally {
      console.error = error
    }
    expect(said).toHaveLength(1)
  })
})

describe('a reader that follows another run', () => {
  /** A monitor launched early, a prompt, then more than the first span of a cold open: only what was kept still knows the monitor. */
  function longSession(): { w: World; store: string } {
    const w = world([monitorCall(T0 + MIN, 'toolu_m'), monitorStarted(T0 + 2 * MIN, 'toolu_m', 'mon1'), human(T0 + 3 * MIN)])
    return { w, store: path.join(w.root, 'signals.json') }
  }
  const grow = (transcript: string): void =>
    appendFileSync(transcript, [...Array.from({ length: 200 }, (_, n) => filler(T0 + 4 * MIN + n)), human(T0 + 10 * MIN, 'next')].map((line) => `${line}\n`).join(''))
  const firstRun = async (w: World, store: string, processStartedAt: number | null): Promise<void> => {
    const kept = new SignalsStore(store, { schedule: () => () => undefined })
    const reader = new SubagentReader({ store: kept })
    expect((await reader.monitors(w.transcript, processStartedAt)).map((m) => m.id)).toEqual(['mon1'])
    await kept.save()
  }
  const secondRun = (store: string): SubagentReader => new SubagentReader({ store: new SignalsStore(store, { schedule: () => () => undefined }) })

  it('reads on from where that run stopped', async () => {
    const { w, store } = longSession()
    await firstRun(w, store, null)
    grow(w.transcript)
    // A cold open of the grown file stops at the last prompt, 800 KB after the monitor.
    expect(await new SubagentReader().monitors(w.transcript, null)).toEqual([])
    const reader = secondRun(store)
    expect((await reader.monitors(w.transcript, null)).map((m) => m.id)).toEqual(['mon1'])
    expect(held(reader).mains.get(w.transcript)?.signals.turnStart).toBe(T0 + 10 * MIN)
  })

  it('takes back what a run read after the file grew', async () => {
    const { w, store } = longSession()
    const kept = new SignalsStore(store, { schedule: () => () => undefined })
    const first = new SubagentReader({ store: kept })
    expect((await first.monitors(w.transcript, null)).map((m) => m.id)).toEqual(['mon1'])
    grow(w.transcript)
    expect((await first.monitors(w.transcript, null)).map((m) => m.id)).toEqual(['mon1'])
    await kept.save()
    // The kept point is the end of the second read: the file is checked there, not where the first read ended.
    const reader = secondRun(store)
    expect((await reader.monitors(w.transcript, null)).map((m) => m.id)).toEqual(['mon1'])
    expect(held(reader).mains.get(w.transcript)?.signals.turnStart).toBe(T0 + 10 * MIN)
  })

  it('scans again when the live process is another', async () => {
    const { w, store } = longSession()
    await firstRun(w, store, null)
    grow(w.transcript)
    expect(await secondRun(store).monitors(w.transcript, T0 + 9 * MIN)).toEqual([])
  })

  it('scans again when the file no longer holds what was read', async () => {
    const { w, store } = longSession()
    await firstRun(w, store, null)
    // The same file by name and inode, another by content: the prompt's text differs.
    writeFileSync(w.transcript, readFileSync(w.transcript, 'utf8').replace('"go"', '"GO"'))
    grow(w.transcript)
    expect(await secondRun(store).monitors(w.transcript, null)).toEqual([])
  })

  it('scans again when the file is shorter than what was read', async () => {
    const { w, store } = longSession()
    await firstRun(w, store, null)
    writeFileSync(w.transcript, `${human(T0 + 3 * MIN)}\n`)
    const reader = secondRun(store)
    expect(await reader.monitors(w.transcript, null)).toEqual([])
    expect(held(reader).mains.get(w.transcript)?.signals.turnStart).toBe(T0 + 3 * MIN)
  })

  it('keeps, of the results it met, the ones a subagent of this session can still ask for', async () => {
    const results = Array.from({ length: 300 }, (_, n) => returned(T0 + MIN + n, `r${n}`))
    const w = world([human(T0), ...results])
    // A foreground subagent whose files never said it ended: only its call coming back (r5) does.
    subagent(w.dir, 'fg', meta({ toolUseId: 'r5' }), [brief(T0 + 10), working(T0 + 20)], T0 + 20)
    const store = path.join(w.root, 'signals.json')
    const kept = new SignalsStore(store, { schedule: () => () => undefined })
    const first = new SubagentReader({ store: kept })
    // Before its subagents were looked at, every result is kept.
    await first.monitors(w.transcript, T0 - MIN)
    await kept.save()
    expect(keptMainsOf(readFileSync(store, 'utf8')).get(w.transcript)?.signals.returned.size).toBe(300)
    expect((await first.read(w.transcript, T0 - MIN)).map((s) => [s.id, s.state])).toEqual([['fg', 'done']])
    appendFileSync(w.transcript, `${returned(T0 + 2 * MIN, 'r300')}\n`)
    await first.monitors(w.transcript, T0 - MIN)
    await kept.save()
    const written = keptMainsOf(readFileSync(store, 'utf8')).get(w.transcript)?.signals.returned
    expect(written?.size).toBe(257)
    expect(written?.get('r5')).toBe('completed')
    // The run after reads the subagent as the run before did.
    expect((await secondRun(store).read(w.transcript, T0 - MIN)).map((s) => [s.id, s.state])).toEqual([['fg', 'done']])
  })

  it('forgets a transcript in the file too', async () => {
    const { w, store } = longSession()
    const due: (() => void)[] = []
    const kept = new SignalsStore(store, { schedule: (fn) => (due.push(fn), () => undefined) })
    const reader = new SubagentReader({ store: kept })
    await reader.monitors(w.transcript, null)
    expect(due).toHaveLength(1)
    due[0]()
    await kept.save()
    expect(keptMainsOf(readFileSync(store, 'utf8')).size).toBe(1)
    // Nothing new to read: nothing more to write.
    await reader.monitors(w.transcript, null)
    expect(due).toHaveLength(1)
    reader.forget(w.transcript)
    expect(due).toHaveLength(2)
    due[1]()
    await kept.save()
    expect(keptMainsOf(readFileSync(store, 'utf8')).size).toBe(0)
  })
})
