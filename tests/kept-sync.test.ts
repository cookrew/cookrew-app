// WHAT THE SESSION SYNC MADE OF A TRANSCRIPT, KEPT FOR THE NEXT DAEMON (main/kept-sync.ts).
//
// The store alone: what it writes, when, and everything it refuses to hand
// back. What the sync does with it is in session-sync-kept.test.ts.

import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createKeptSync,
  KEPT_SYNC_EDGE_BYTES,
  KEPT_SYNC_EVERY_MS,
  KEPT_SYNC_VERSION,
  keptSyncEnabled,
  keptSyncFileFor,
  type KeptSyncSnapshot,
  type KeptSyncStore
} from '../src/main/kept-sync'
import { KEPT_MAX_AGE_MS } from '../src/main/kept-turns'
import { parseSessionTurns, type SessionTurnAccumulator } from '../src/shared/session-turns'

const user = (content: string, ts: string): string => JSON.stringify({ type: 'user', message: { role: 'user', content }, timestamp: ts })
const assistant = (text: string, ts: string): string =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: ts })
const TURN_1 = [user('turn one', '2026-12-26T07:00:00Z'), assistant('reply one', '2026-12-26T07:00:10Z')]
const TURN_2 = [user('turn two', '2026-12-26T07:01:00Z'), assistant('reply two', '2026-12-26T07:01:10Z')]

const resume = (state: unknown): SessionTurnAccumulator | null => parseSessionTurns.resumeAccumulator?.(state) ?? null
const always = (): boolean => true

/** Timers the test runs itself: every `schedule` call, with how long it asked for. */
function manual(): { schedule: (fn: () => void, ms: number) => () => void; due: (ms: number) => Array<() => void>; asked: number[] } {
  const waiting: Array<{ fn: () => void; ms: number; live: boolean }> = []
  return {
    schedule: (fn, ms) => {
      const one = { fn, ms, live: true }
      waiting.push(one)
      return () => {
        one.live = false
      }
    },
    due: (ms) => waiting.filter((one) => one.live && one.ms === ms).map((one) => one.fn),
    get asked() {
      return waiting.map((one) => one.ms)
    }
  }
}

function fixture(): { dir: string; file: string; store: KeptSyncStore; timers: ReturnType<typeof manual>; sweeps: Array<() => void> } {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-kept-sync-'))
  const timers = manual()
  const sweeps: Array<() => void> = []
  const dir = path.join(root, 'kept')
  const store = createKeptSync({ dir, schedule: timers.schedule, later: (sweep) => void sweeps.push(sweep) })
  return { dir, file: path.join(root, 'abc.jsonl'), store, timers, sweeps }
}

/** A transcript of these lines on disk, and what a sync that read all of it would hand over. */
function written(file: string, lines: string[]): KeptSyncSnapshot {
  const bytes = Buffer.from(lines.join('\n') + '\n', 'utf8')
  writeFileSync(file, bytes)
  const stat = statSync(file)
  const acc = parseSessionTurns.createAccumulator()
  acc.feed(lines)
  return {
    file,
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    offset: bytes.length,
    edge: bytes.subarray(Math.max(0, bytes.length - KEPT_SYNC_EDGE_BYTES)),
    state: acc.state?.()
  }
}

const headOf = (dir: string, terminalId: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path.join(dir, `${terminalId}.jsonl`), 'utf8').split('\n')[0]) as Record<string, unknown>

/** The kept file with its head or its state replaced. */
function rewrite(dir: string, terminalId: string, change: (head: Record<string, unknown>, state: string) => string): void {
  const file = path.join(dir, `${terminalId}.jsonl`)
  const text = readFileSync(file, 'utf8')
  const cut = text.indexOf('\n')
  writeFileSync(file, change(JSON.parse(text.slice(0, cut)) as Record<string, unknown>, text.slice(cut + 1)))
}

afterEach(() => vi.restoreAllMocks())

describe('a kept state of the session sync', () => {
  it('is written privately and read back as an accumulator that goes on', () => {
    const { dir, file, store } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)

    // Windows keeps no such bits: a folder there reads 0o666 whatever it was made with.
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(path.join(dir, 't1.jsonl')).mode & 0o777).toBe(0o600)
    }
    expect(readdirSync(dir)).toEqual(['t1.jsonl'])
    expect(headOf(dir, 't1')).toMatchObject({ version: KEPT_SYNC_VERSION, parsers: 'source', file, offset: snapshot.offset, size: snapshot.size })

    const read = store.read('t1', file, always, resume)
    expect(read?.offset).toBe(snapshot.offset)
    expect(read?.edge.equals(snapshot.edge)).toBe(true)
    read?.acc.feed(TURN_2)
    expect(read?.acc.records()).toEqual(parseSessionTurns([...TURN_1, ...TURN_2]))
    expect(store.stats()).toMatchObject({ loads: 1, loadBytes: snapshot.offset, writes: 1 })
  })

  it('hands the sync what it kept of the file to judge, and nothing when the sync says no', () => {
    const { file, store } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)
    const seen: unknown[] = []
    expect(
      store.read('t1', file, (held) => {
        seen.push(held)
        return false
      }, resume)
    ).toBeNull()
    expect(seen).toEqual([expect.objectContaining({ dev: snapshot.dev, ino: snapshot.ino, size: snapshot.size, mtimeMs: snapshot.mtimeMs })])
    expect(store.stats().loads).toBe(0)
  })

  it('is not read for another file, nor when the bytes before its offset are no longer what they were', () => {
    const { file, store } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)
    // The same words to the byte under another name are still another file.
    writeFileSync(`${file}.other`, readFileSync(file))
    expect(store.read('t1', `${file}.other`, always, resume)).toBeNull()
    expect(store.read('t1', file, always, resume)).not.toBeNull()

    // Cut back and written on again, longer than it was: the same file to a stat, other words before the offset.
    writeFileSync(file, [user('another start', '2026-12-26T08:00:00Z'), ...TURN_1, ...TURN_2].join('\n') + '\n')
    expect(store.read('t1', file, always, resume)).toBeNull()
    // Shorter than the offset: the bytes are not there to compare.
    writeFileSync(file, 'short\n')
    expect(store.read('t1', file, always, resume)).toBeNull()
    expect(store.read('nothing-kept', file, always, resume)).toBeNull()
  })

  it('is not read when other parsers, another version, or nobody at all wrote it', () => {
    const { dir, file, store } = fixture()
    const snapshot = written(file, TURN_1)
    const other = createKeptSync({ dir, parsers: 'other-build' })
    store.changed('t1', () => snapshot, true)
    expect(other.read('t1', file, always, resume)).toBeNull()
    expect(store.read('t1', file, always, resume)).not.toBeNull()

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broken: Array<(head: Record<string, unknown>, state: string) => string> = [
      (head, state) => `${JSON.stringify({ ...head, version: KEPT_SYNC_VERSION + 1 })}\n${state}`,
      (head, state) => `${JSON.stringify({ ...head, offset: 'far' })}\n${state}`,
      (head, state) => `${JSON.stringify({ ...head, offset: (head.size as number) + 1 })}\n${state}`,
      (head, state) => `${JSON.stringify({ ...head, edge: 7 })}\n${state}`,
      (_head, state) => `not json\n${state}`,
      (head) => JSON.stringify(head),
      (head) => `${JSON.stringify(head)}\n{"turns":[`,
      (head) => `${JSON.stringify(head)}\n{"turns":"none"}`,
      () => ''
    ]
    for (const change of broken) {
      store.forget('t1')
      store.changed('t1', () => snapshot, true)
      rewrite(dir, 't1', change)
      expect(store.read('t1', file, always, resume), change.toString()).toBeNull()
    }
    // A state cut short is said; the rest are simply not this parser's.
    expect(errors).toHaveBeenCalledTimes(1)
  })

  it('keeps nothing under an id that cannot safely name a file', () => {
    const { dir, file, store } = fixture()
    const snapshot = written(file, TURN_1)
    for (const id of ['../escape', 'a/b', '', '.hidden']) {
      expect(keptSyncFileFor(id, dir)).toBeNull()
      store.changed(id, () => snapshot, true)
      expect(store.read(id, file, always, resume)).toBeNull()
    }
    expect(existsSync(dir)).toBe(false)
  })
})

describe('when a kept state is written', () => {
  it('is after a while, once, with what the sync says then', () => {
    const { dir, file, store, timers } = fixture()
    const first = written(file, TURN_1)
    let says: KeptSyncSnapshot | null = first
    store.changed('t1', () => says)
    store.changed('t1', () => says)
    expect(existsSync(dir)).toBe(false)
    expect(timers.asked).toEqual([KEPT_SYNC_EVERY_MS])

    says = written(file, [...TURN_1, ...TURN_2])
    for (const run of timers.due(KEPT_SYNC_EVERY_MS)) run()
    expect(headOf(dir, 't1')).toMatchObject({ offset: says.offset })
    expect(store.stats().writes).toBe(1)

    // The next change waits for its own time.
    store.changed('t1', () => says)
    expect(timers.asked.filter((ms) => ms === KEPT_SYNC_EVERY_MS)).toHaveLength(2)
  })

  it('is at once for a file at rest, and never twice for the same read of it', () => {
    const { dir, file, store, timers } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot)
    store.changed('t1', () => snapshot, true)
    expect(headOf(dir, 't1')).toMatchObject({ offset: snapshot.offset })
    // What was waiting went with it.
    expect(timers.due(KEPT_SYNC_EVERY_MS)).toEqual([])

    store.changed('t1', () => snapshot, true)
    store.changed('t1', () => ({ ...snapshot }))
    for (const run of timers.due(KEPT_SYNC_EVERY_MS)) run()
    expect(store.stats().writes).toBe(1)
  })

  it('is not again for a file that says what the state read from disk says', () => {
    const { dir, file, store } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)
    const next = createKeptSync({ dir })
    expect(next.read('t1', file, always, resume)).not.toBeNull()
    next.changed('t1', () => snapshot, true)
    expect(next.stats().writes).toBe(0)
    const more = written(file, [...TURN_1, ...TURN_2])
    next.changed('t1', () => more, true)
    expect(next.stats().writes).toBe(1)
  })

  it('is before a daemon stops, for everything still owed; after that nothing is', () => {
    const { dir, file, store, timers } = fixture()
    const one = written(file, TURN_1)
    const two = written(`${file}.two`, TURN_2)
    store.changed('t1', () => one)
    store.changed('t2', () => two)
    store.flush()
    expect(readdirSync(dir).sort()).toEqual(['t1.jsonl', 't2.jsonl'])
    expect(timers.due(KEPT_SYNC_EVERY_MS)).toEqual([])

    const more = written(file, [...TURN_1, ...TURN_2])
    store.changed('t1', () => more)
    store.stop()
    expect(timers.due(KEPT_SYNC_EVERY_MS)).toEqual([])
    store.flush()
    expect(headOf(dir, 't1')).toMatchObject({ offset: one.offset })
  })

  it('is never for a sync that has nothing to say, and a failure is said and costs nothing else', () => {
    const { dir, file, store } = fixture()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    store.changed('t1', () => null, true)
    expect(existsSync(dir)).toBe(false)
    store.changed('t1', () => {
      throw new Error('made up')
    }, true)
    expect(errors).toHaveBeenCalledTimes(1)
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)
    expect(store.read('t1', file, always, resume)).not.toBeNull()
  })

  it('is undone by forget, with what was owed', () => {
    const { dir, file, store, timers } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('t1', () => snapshot, true)
    store.changed('t1', () => written(file, [...TURN_1, ...TURN_2]))
    store.forget('t1')
    expect(readdirSync(dir)).toEqual([])
    expect(timers.due(KEPT_SYNC_EVERY_MS)).toEqual([])
    // Forgotten is not "written last": the same read of the file is kept again when asked.
    store.changed('t1', () => snapshot, true)
    expect(readdirSync(dir)).toEqual(['t1.jsonl'])
  })

  it('asks once for the states nobody wrote in a month to be removed', async () => {
    const { dir, file, store, sweeps } = fixture()
    const snapshot = written(file, TURN_1)
    store.changed('old', () => snapshot, true)
    store.changed('new', () => snapshot, true)
    expect(sweeps).toHaveLength(1)
    const long = new Date(Date.now() - KEPT_MAX_AGE_MS - 60_000)
    utimesSync(path.join(dir, 'old.jsonl'), long, long)
    sweeps[0]()
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual(['new.jsonl']))
  })
})

describe('COOKREW_KEPT_SYNC', () => {
  it('turns keeping off with the words the other kept stores take', () => {
    expect(keptSyncEnabled({})).toBe(true)
    expect(keptSyncEnabled({ COOKREW_KEPT_SYNC: '1' })).toBe(true)
    for (const off of ['0', 'off', 'false', 'no', ' OFF ']) expect(keptSyncEnabled({ COOKREW_KEPT_SYNC: off })).toBe(false)
  })
})
