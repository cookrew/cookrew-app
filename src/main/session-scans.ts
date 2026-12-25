// WHAT WAS READ OF CLAUDE'S SESSION FILES, KEPT ACROSS A RESTART (claude-fork.ts).
//
// Which session a card would resume is asked of every card each minute (the
// idle-sleep sweep) and at every recover. Two parts of the answer are read
// from session files: the last continuation marker of the card's own file,
// and the prompt keys of its project's newest files when its own is gone.
// Both were remembered per file and extended by what the file gained, but
// only in memory: the first sweep after every restart read them all again on
// the main thread, 16 MB backwards of each of 180 files (1.3 GB, 2 to 7.6 s)
// and 33 files of 419 MB whole (0.7 s), measured 2026-12-25. What those reads
// yield is 100 KB, so it is kept: one file under the state root, written
// whole at most once a minute while something changed (kept-file.ts).
//
// A kept entry is only as good as the file it was read from. The first ask
// after a restart takes one back only when the session file is the same file
// (inode), no shorter, and still holds the same content before the point the
// entry covers (its mark, file-mark.ts); from then on it is an entry like any
// other and only what the file gained is read. Anything else is read again,
// as it was.

import { readFileSync } from 'node:fs'
import { isSessionUuid } from '../shared/pane-agent.mjs'
import { isMark } from './file-mark'
import { KeptFile, type KeptFileOptions } from './kept-file'

/**
 * How many files' answers are held. A file past the cap is read again from
 * nothing at every ask (16 MB, or the whole of it), so the caps sit far above
 * the cards one machine runs: 256 was within reach of 218 cards.
 */
const CONTINUED_MAX = 4096
const PROMPTS_MAX = 1024
/** No prompt key is longer than a few dozen characters (promptMatchKey); a longer one was not written here. */
const KEY_MAX_CHARS = 256
/** How long what the last run left stays when nobody asks for it: the file of a card gone since, or asleep. */
const UNASKED_FOR_MS = 10 * 60_000

const VERSION = 1

export interface SessionScansOptions extends KeptFileOptions {
  readonly unaskedForMs?: number
  readonly now?: () => number
}

/** The last continuation marker of one session file, and how much of the file that covers. */
export interface ContinuedScan {
  readonly ino: number
  /** The file's size when it was searched. */
  readonly size: number
  /** The session the last marker named; null when there was none. */
  readonly found: string | null
  /** The mark of the file before `size` (file-mark.ts); null when there is nothing before it. */
  readonly mark: string | null
  /** From the last run, and not yet checked against the file. */
  readonly unchecked?: true
}

/** The prompt keys of one session file, and how much of the file they cover. */
export interface PromptScan {
  readonly ino: number
  /** Bytes consumed: every complete line before this offset has been read. */
  readonly offset: number
  /** Added to in place while a read goes on; an entry is only ever replaced by one that covers more. */
  readonly keys: Set<string>
  /** The mark of the file before `offset` (file-mark.ts); null when there is nothing before it. */
  readonly mark: string | null
  /** From the last run, and not yet checked against the file. */
  readonly unchecked?: true
}

const asRec = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
/** An inode number is compared, never counted with: a file system's large one need not be exact. */
const isIno = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isMarkOrNone = (v: unknown): v is string | null => v === null || isMark(v)
const isKey = (v: unknown): v is string => typeof v === 'string' && v.length <= KEY_MAX_CHARS

/** One marker entry of the file; null when anything in it is not what was written. */
function continuedOf(value: unknown): ContinuedScan | null {
  const rec = asRec(value)
  if (!rec || !isIno(rec.ino) || !isCount(rec.size) || !isMarkOrNone(rec.mark)) return null
  // The name goes into a file path and a resume command: only a session id is taken back.
  if (rec.found !== null && !isSessionUuid(rec.found)) return null
  return { ino: rec.ino, size: rec.size, found: rec.found as string | null, mark: rec.mark, unchecked: true }
}

/** One prompt-key entry of the file; null when anything in it is not what was written. */
function promptsOf(value: unknown): PromptScan | null {
  const rec = asRec(value)
  if (!rec || !isIno(rec.ino) || !isCount(rec.offset) || !isMarkOrNone(rec.mark)) return null
  if (!Array.isArray(rec.keys) || !rec.keys.every(isKey)) return null
  return { ino: rec.ino, offset: rec.offset, keys: new Set(rec.keys), mark: rec.mark, unchecked: true }
}

/** The pairs of a list that read, by file; the newest `max` of them. */
function entriesOf<T>(value: unknown, read: (v: unknown) => T | null, max: number): Map<string, T> {
  const out = new Map<string, T>()
  if (!Array.isArray(value)) return out
  for (const pair of value.slice(-max)) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') continue
    const entry = read(pair[1])
    if (entry !== null) out.set(pair[0], entry)
  }
  return out
}

export interface KeptScans {
  readonly continued: Map<string, ContinuedScan>
  readonly prompts: Map<string, PromptScan>
}

/** The file's text as entries; an entry that does not read is left out, a file that does not is empty. */
export function keptScansOf(text: string): KeptScans {
  let file: Record<string, unknown> | null
  try {
    file = asRec(JSON.parse(text))
  } catch {
    file = null
  }
  if (!file || file.version !== VERSION) return { continued: new Map(), prompts: new Map() }
  return {
    continued: entriesOf(file.continued, continuedOf, CONTINUED_MAX),
    prompts: entriesOf(file.prompts, promptsOf, PROMPTS_MAX)
  }
}

/** The entries as the file's text. */
export function keptScansText(scans: KeptScans): string {
  return `${JSON.stringify({
    version: VERSION,
    continued: [...scans.continued].map(([file, s]) => [file, { ino: s.ino, size: s.size, found: s.found, mark: s.mark }]),
    prompts: [...scans.prompts].map(([file, s]) => [file, { ino: s.ino, offset: s.offset, mark: s.mark, keys: [...s.keys] }])
  })}\n`
}

/** Hold `entry` as the newest; the oldest go once there are more than `max`. */
function hold<T>(entries: Map<string, T>, file: string, entry: T, max: number): void {
  entries.delete(file)
  entries.set(file, entry)
  while (entries.size > max) entries.delete(entries.keys().next().value as string)
}

/** What is remembered of session files: in memory, and in a file once told where. */
export class SessionScans {
  private readonly continued = new Map<string, ContinuedScan>()
  private readonly prompts = new Map<string, PromptScan>()
  private kept: KeptFile | null = null
  private options: SessionScansOptions = {}
  private keptSince = 0

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /**
   * From here on what is remembered is kept in `file`, beginning with what the
   * last run left there. Read at once: the asks that follow are synchronous,
   * and the file is small.
   */
  keepIn(file: string, options: SessionScansOptions = {}): void {
    this.kept?.stop()
    this.options = options
    this.kept = new KeptFile(file, { what: 'Session scans', ...options })
    this.keptSince = this.now()
    let last: KeptScans
    try {
      last = keptScansOf(readFileSync(file, 'utf8'))
    } catch {
      // No file yet, or one that cannot be read: every session file is read as it always was.
      return
    }
    // What this run already read is newer than anything the last one left.
    for (const [name, scan] of last.continued) if (!this.continued.has(name)) hold(this.continued, name, scan, CONTINUED_MAX)
    for (const [name, scan] of last.prompts) if (!this.prompts.has(name)) hold(this.prompts, name, scan, PROMPTS_MAX)
  }

  continuedOf(file: string): ContinuedScan | undefined {
    return this.continued.get(file)
  }

  holdContinued(file: string, scan: ContinuedScan): void {
    const before = this.continued.get(file)
    hold(this.continued, file, scan, CONTINUED_MAX)
    if (before?.ino !== scan.ino || before.size !== scan.size || before.found !== scan.found) this.changed()
  }

  promptsOf(file: string): PromptScan | undefined {
    return this.prompts.get(file)
  }

  holdPrompts(file: string, scan: PromptScan): void {
    const before = this.prompts.get(file)
    hold(this.prompts, file, scan, PROMPTS_MAX)
    if (before?.ino !== scan.ino || before.offset !== scan.offset) this.changed()
  }

  private changed(): void {
    this.kept?.changed(() => this.text())
  }

  /** What is remembered, as the file's text; what the last run left and nobody asked for is let go after a while. */
  private text(): string {
    if (this.now() - this.keptSince > (this.options.unaskedForMs ?? UNASKED_FOR_MS)) {
      for (const [file, scan] of this.continued) if (scan.unchecked) this.continued.delete(file)
      for (const [file, scan] of this.prompts) if (scan.unchecked) this.prompts.delete(file)
    }
    return keptScansText({ continued: this.continued, prompts: this.prompts })
  }

  /** Write now what is remembered. Never rejects; nothing is written before keepIn. */
  save(): Promise<void> {
    return this.kept?.save() ?? Promise.resolve()
  }

  /** Forget everything, and keep nothing from here on: the file stays as it is. */
  clear(): void {
    this.continued.clear()
    this.prompts.clear()
    this.kept?.stop()
    this.kept = null
  }
}
