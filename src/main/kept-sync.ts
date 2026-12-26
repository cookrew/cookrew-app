// WHAT THE SESSION SYNC MADE OF A TRANSCRIPT, KEPT FOR THE NEXT DAEMON.
//
// WHAT WAS MEASURED (2026-12-26, the owner's Mac). SessionTurnSync reads only
// what a session file gained while it follows it, and the whole file the first
// time it sees it. After a restart every file is seen for the first time: the
// nine transcripts written in the hour before, 524 MB, were parsed from their
// first byte, 1.3 s of the thread together and 0.52 s for the longest
// (186 MB). The app updates itself several times a day, and each update is a
// restart.
//
// WHAT IS KEPT. The state of Claude's turn accumulator
// (shared/session-turns.ts · SessionTurnAccumulatorState) with a note of what
// it was fed: the file, its identity, how far in the last whole line ended,
// and a digest of the bytes just before that. The next daemon's first read of
// that file goes on from there when the file still begins as it did: the same
// file, the same or longer (session-sync.ts · goesOn), and the same bytes
// before the offset. A transcript cut back and written on again while no
// daemon ran fails the last of these, and is read whole.
//
// ONLY A PARSER THAT CAN GO ON FROM A STATE (StreamingTurnParser ·
// resumeAccumulator): Claude's. The other harnesses' transcripts were under a
// hundredth of the bytes on that Mac, and a Codex rollout can carry on from
// another file (codex-lineage.ts).
//
// THE TRANSCRIPT STAYS THE ONLY AUTHORITY. A kept state is used whole or not
// at all, is never edited, and what goes on from it hands the tracker the
// whole of its records exactly as a first read does. Deleting the directory
// costs one whole read of each transcript and nothing else.
//
// A STATE KEPT BY OTHER PARSERS IS NOT READ: it carries the digest of the
// parsers it was made by (kept-turns.ts · KEPT_TURNS_PARSERS), the same one
// kept turns carry, since both are made by the same code.
//
// WRITTEN SELDOM, AND AT ONCE WHEN IT MATTERS. A file's state is written
// every KEPT_SYNC_EVERY_MS at most, however often the file is read and parked:
// the state of a long conversation is near a megabyte, and written after
// every turn it would be more than the transcript. It is written at once when
// the daemon stops, and when the sync lets go of the file for good. What a
// state lags behind is read again by the next daemon: minutes of lines, not
// the file. The writes are synchronous, as the sync's reads are, so that a
// daemon about to stop can make them: the longest one measured (889 KB, a
// transcript of 200 MB) took 6 ms.

import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SessionTurnAccumulator } from '../shared/session-turns'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import { KEPT_TURNS_PARSERS, sweepKeptTurns } from './kept-turns'

/** 1 (2026-12-26): a head line and the accumulator's state. */
export const KEPT_SYNC_VERSION = 1

/** How many bytes before the offset are digested: where what is read next must begin. */
export const KEPT_SYNC_EDGE_BYTES = 256

/** How often, at most, the state of a file that is being followed is written. */
export const KEPT_SYNC_EVERY_MS = 10 * 60_000

/** How long after the first write the old states are looked for (kept-turns.ts · sweepKeptTurns). */
const SWEEP_AFTER_MS = 10 * 60_000

/** The words that turn keeping off (the same four as kept turns'). */
const OFF_WORDS = /^(0|off|false|no)$/i

/** COOKREW_KEPT_SYNC=0 reads every session file from its first byte after a restart, as before. */
export function keptSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.COOKREW_KEPT_SYNC
  return raw === undefined || !OFF_WORDS.test(raw.trim())
}

/** A file as one stat sees it. */
export interface KeptSyncSight {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}

/** What the sync stands on for one file, as it hands it over to be kept. */
export interface KeptSyncSnapshot extends KeptSyncSight {
  file: string
  /** How far in the accumulator was fed: the end of the last whole line. */
  offset: number
  /** The last bytes before `offset`, KEPT_SYNC_EDGE_BYTES of them at most. */
  edge: Buffer
  /** The accumulator's own state(), as plain values. */
  state: unknown
}

/** What a first read goes on from. */
export interface KeptSyncRead {
  acc: SessionTurnAccumulator
  offset: number
  /** The bytes of the file just before `offset`, as they are now. */
  edge: Buffer
}

export interface KeptSyncStats {
  /** States a first read went on from, and how far into their files those reached. */
  readonly loads: number
  readonly loadBytes: number
  readonly writes: number
  readonly writeBytes: number
  /** States that were there and were not gone on from, by what refused them (KeptRefusal). */
  readonly refused: Readonly<Record<KeptRefusal, number>>
}

/**
 * Why a kept state was not gone on from, and its file read from the first byte instead.
 * - head: not written by these parsers, or by this version, or not whole;
 * - file: it is of another transcript than the terminal follows now;
 * - sight: the transcript is another file, or shorter than it was read;
 * - edge: the transcript does not hold, where the read ended, what was read there;
 * - state: the accumulator would not take what was kept of it.
 */
export type KeptRefusal = 'head' | 'file' | 'sight' | 'edge' | 'state'

export interface KeptSyncStore {
  /**
   * The kept state of a terminal's file, when the file still begins as it did.
   * `goesOn` is the sync's own rule about a file that is the same and no shorter;
   * `resume` makes an accumulator of a state, or refuses it. Synchronous, as
   * the reconcile that asks is. Never throws.
   */
  read(
    terminalId: string,
    file: string,
    goesOn: (held: KeptSyncSight) => boolean,
    resume: (state: unknown) => SessionTurnAccumulator | null
  ): KeptSyncRead | null
  /**
   * The sync read more of a terminal's file. What `snapshot` says when the
   * time comes is written then; `now` writes it before this returns. A
   * snapshot of null, or of what was written last, writes nothing.
   */
  changed(terminalId: string, snapshot: () => KeptSyncSnapshot | null, now?: boolean): void
  /** Every write still owed is made before this returns: a daemon about to stop. */
  flush(): void
  /** Nothing of the terminal is kept any more. */
  forget(terminalId: string): void
  /** Nothing more is written: what is still owed is let go. */
  stop(): void
  stats(): KeptSyncStats
}

export interface KeptSyncDeps {
  dir: string
  /** The parsers this daemon reads with. Default: the build's (KEPT_TURNS_PARSERS). */
  parsers?: string
  everyMs?: number
  now?: () => number
  /** Runs `fn` after `ms`; returns how to cancel it. Injected so a test decides when. */
  schedule?: (fn: () => void, ms: number) => () => void
  /** Runs `sweep` once, later (kept-turns.ts · sweepKeptTurns). Injected for the same reason. */
  later?: (sweep: () => void, ms: number) => void
}

/** The first line of a kept file: what the state on the second was fed. */
interface KeptSyncHead extends KeptSyncSight {
  version: number
  parsers: string
  file: string
  offset: number
  /** A digest of the bytes before `offset`. */
  edge: string
}

/** The kept file of a terminal, or null for an id that cannot safely name one (stream-state.ts · streamStateFileFor). */
export function keptSyncFileFor(terminalId: string, dir: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(terminalId)) return null
  return path.join(dir, `${terminalId}.jsonl`)
}

const digestOf = (bytes: Buffer): string => createHash('sha1').update(bytes).digest('hex')

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** A kept file's head, or null for anything these parsers did not write. */
function headOf(text: string, parsers: string): KeptSyncHead | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const head = raw as Partial<KeptSyncHead>
  if (head.version !== KEPT_SYNC_VERSION || head.parsers !== parsers) return null
  if (typeof head.file !== 'string' || typeof head.edge !== 'string') return null
  if (![head.dev, head.ino, head.size, head.mtimeMs, head.offset].every(isCount)) return null
  return (head.offset as number) <= (head.size as number) ? (head as KeptSyncHead) : null
}

/** The bytes of a file just before `offset`, or null when they cannot all be read. */
function edgeBefore(file: string, offset: number): Buffer | null {
  const length = Math.min(KEPT_SYNC_EDGE_BYTES, offset)
  if (length === 0) return Buffer.alloc(0)
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const bytes = Buffer.alloc(length)
    let read = 0
    while (read < length) {
      const n = readSync(fd, bytes, read, length - read, offset - length + read)
      if (n === 0) break
      read += n
    }
    return read === length ? bytes : null
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** What tells one snapshot of a file from the next: the file, and how far it was read. */
const sightKey = (file: string, sight: KeptSyncSight & { offset: number }): string =>
  [file, sight.dev, sight.ino, sight.offset, sight.size, sight.mtimeMs].join('\u0000')

const scheduleUnref = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

interface Owed {
  snapshot: () => KeptSyncSnapshot | null
  cancel: () => void
}

export function createKeptSync(deps: KeptSyncDeps): KeptSyncStore {
  const parsers = deps.parsers ?? KEPT_TURNS_PARSERS
  const everyMs = deps.everyMs ?? KEPT_SYNC_EVERY_MS
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? scheduleUnref
  const later = deps.later ?? ((sweep: () => void, ms: number): void => void scheduleUnref(sweep, ms))
  /** A write waiting for its time, by terminal. */
  const owed = new Map<string, Owed>()
  /** What each terminal's file on disk was written from (sightKey). */
  const written = new Map<string, string>()
  let counts: KeptSyncStats = {
    loads: 0,
    loadBytes: 0,
    writes: 0,
    writeBytes: 0,
    refused: { head: 0, file: 0, sight: 0, edge: 0, state: 0 }
  }
  let sweepAsked = false
  const refuse = (why: KeptRefusal): null => {
    counts = { ...counts, refused: { ...counts.refused, [why]: counts.refused[why] + 1 } }
    return null
  }

  /** Written beside the file and moved over it, so a reader never sees half of one. */
  const write = (terminalId: string, snapshot: KeptSyncSnapshot): void => {
    const file = keptSyncFileFor(terminalId, deps.dir)
    if (file === null) return
    const key = sightKey(snapshot.file, snapshot)
    if (written.get(terminalId) === key) return
    const head: KeptSyncHead = {
      version: KEPT_SYNC_VERSION,
      parsers,
      file: snapshot.file,
      dev: snapshot.dev,
      ino: snapshot.ino,
      size: snapshot.size,
      mtimeMs: snapshot.mtimeMs,
      offset: snapshot.offset,
      edge: digestOf(snapshot.edge)
    }
    // JSON has no line break of its own: the first one in the file parts the two.
    const text = `${JSON.stringify(head)}\n${JSON.stringify(snapshot.state)}`
    const tmp = `${file}.${process.pid}.tmp`
    try {
      mkdirSync(deps.dir, { recursive: true, mode: PRIVATE_DIR_MODE })
      writeFileSync(tmp, text, { mode: PRIVATE_FILE_MODE })
      renameSync(tmp, file)
    } catch (error) {
      rmSync(tmp, { force: true })
      throw error
    }
    written.set(terminalId, key)
    counts = { ...counts, writes: counts.writes + 1, writeBytes: counts.writeBytes + Buffer.byteLength(text) }
    if (!sweepAsked) {
      sweepAsked = true
      later(() => void sweepKeptTurns(deps.dir, now()), SWEEP_AFTER_MS)
    }
  }

  /** Never throws: a state that was not kept costs the next daemon one whole read, as before. */
  const writeNow = (terminalId: string, snapshot: () => KeptSyncSnapshot | null): void => {
    try {
      const said = snapshot()
      if (said !== null) write(terminalId, said)
    } catch (error) {
      console.error('kept sync: could not keep a state:', error)
    }
  }

  return {
    read(terminalId, file, goesOn, resume) {
      const kept = keptSyncFileFor(terminalId, deps.dir)
      if (kept === null) return null
      try {
        let text: string
        try {
          text = readFileSync(kept, 'utf8')
        } catch {
          // Nothing kept yet is the usual first answer, not a failure.
          return null
        }
        const cut = text.indexOf('\n')
        const head = cut < 0 ? null : headOf(text.slice(0, cut), parsers)
        if (head === null) return refuse('head')
        if (head.file !== file) return refuse('file')
        if (!goesOn(head)) return refuse('sight')
        // The end it was fed to is still there: it was not cut back and written on again.
        const edge = edgeBefore(file, head.offset)
        if (edge === null || digestOf(edge) !== head.edge) return refuse('edge')
        const acc = resume(JSON.parse(text.slice(cut + 1)))
        if (acc === null) return refuse('state')
        // What is on disk is this: an unchanged file is not written again.
        written.set(terminalId, sightKey(file, head))
        counts = { ...counts, loads: counts.loads + 1, loadBytes: counts.loadBytes + head.offset }
        return { acc, offset: head.offset, edge }
      } catch (error) {
        console.error('kept sync: could not read a kept state, reading the transcript:', error)
        return refuse('state')
      }
    },

    changed(terminalId, snapshot, immediately = false) {
      const waiting = owed.get(terminalId)
      if (immediately) {
        waiting?.cancel()
        owed.delete(terminalId)
        writeNow(terminalId, snapshot)
        return
      }
      if (waiting !== undefined) {
        owed.set(terminalId, { ...waiting, snapshot })
        return
      }
      const cancel = schedule(() => {
        const due = owed.get(terminalId)
        owed.delete(terminalId)
        if (due !== undefined) writeNow(terminalId, due.snapshot)
      }, everyMs)
      owed.set(terminalId, { snapshot, cancel })
    },

    flush() {
      for (const [terminalId, due] of [...owed]) {
        due.cancel()
        owed.delete(terminalId)
        writeNow(terminalId, due.snapshot)
      }
    },

    forget(terminalId) {
      owed.get(terminalId)?.cancel()
      owed.delete(terminalId)
      written.delete(terminalId)
      const file = keptSyncFileFor(terminalId, deps.dir)
      if (file === null) return
      try {
        rmSync(file, { force: true })
      } catch (error) {
        console.error('kept sync: could not remove a kept state:', error)
      }
    },

    stop() {
      for (const due of owed.values()) due.cancel()
      owed.clear()
    },

    stats: () => counts
  }
}
