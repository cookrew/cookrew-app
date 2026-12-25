// THE MAIN TRANSCRIPTS' SIGNALS, KEPT ACROSS A RESTART (subagent-reader.ts).
//
// Every restart of the daemon scanned every card's transcript again from its
// end: 178 files, 3.5 s of the main thread at best and 15 s on a busy machine,
// in the two minutes where everything else starts too (measured 2026-12-25).
// What those scans yield is small (830 KB for all of them), so it is kept:
// one file under the state root, written whole at most once a minute while
// something changed (kept-file.ts).
//
// A kept entry is only as good as the file it was read from. The reader takes
// one back only when the transcript is the same file (inode), no shorter,
// read under the same live process, and still holds the same content before
// the offset (its mark, file-mark.ts); then it reads what was appended since.
// Anything else is a cold scan, as every restart was.

import { readFile } from 'node:fs/promises'
import type { MonitorEnd, MonitorInfo } from '../shared/monitors'
import { isMark } from './file-mark'
import { KeptFile } from './kept-file'
import { asRec, type MainSignals, type Notified, type PendingTask } from './subagents'

/** One main transcript's signals, and what they were read from. */
export interface KeptMain {
  readonly ino: number
  /** Where the next read begins. */
  readonly offset: number
  /** The live process the span was chosen for; null when none was alive. */
  readonly processStartedAt: number | null
  /** The mark of the file before `offset` (file-mark.ts); null when no line was read. */
  readonly mark: string | null
  readonly signals: MainSignals
}

const VERSION = 1
/** How long a kept entry nobody took stays in the file: a card gone since the last run. */
const UNTAKEN_FOR_MS = 10 * 60_000

export interface SignalsStoreOptions {
  readonly saveAfterMs?: number
  readonly untakenForMs?: number
  readonly now?: () => number
  /** Runs `fn` after `ms`; returns how to cancel it. */
  readonly schedule?: (fn: () => void, ms: number) => () => void
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isCount = (v: unknown): v is number => isNumber(v) && v >= 0
const isNotified = (v: unknown): v is Notified => v === 'completed' || v === 'failed' || v === 'killed'
const isEnd = (v: unknown): v is MonitorEnd => v === 'completed' || v === 'stopped' || v === 'failed' || v === 'killed'

/** A list of [id, value] pairs as a Map; null when any pair is not one. */
function pairsOf<T>(value: unknown, read: (v: unknown) => T | null): Map<string, T> | null {
  if (!Array.isArray(value)) return null
  const out = new Map<string, T>()
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') return null
    const item = read(pair[1])
    if (item === null) return null
    out.set(pair[0], item)
  }
  return out
}

function monitorOf(value: unknown): MonitorInfo | null {
  const rec = asRec(value)
  if (!rec || typeof rec.id !== 'string' || typeof rec.description !== 'string') return null
  if (rec.kind !== undefined && rec.kind !== 'shell') return null
  if (!isNumber(rec.startedAt) || !isNumber(rec.lastAt) || !isCount(rec.events)) return null
  if (rec.timeoutMs !== null && !isNumber(rec.timeoutMs)) return null
  if (rec.lastEvent !== null && typeof rec.lastEvent !== 'string') return null
  if (rec.ended !== null && !isEnd(rec.ended)) return null
  return {
    id: rec.id,
    ...(rec.kind === 'shell' ? { kind: 'shell' as const } : {}),
    description: rec.description,
    startedAt: rec.startedAt,
    timeoutMs: rec.timeoutMs,
    events: rec.events,
    lastEvent: rec.lastEvent,
    lastAt: rec.lastAt,
    ended: rec.ended
  }
}

function pendingOf(value: unknown): PendingTask | null {
  const rec = asRec(value)
  if (!rec || (rec.tool !== 'Monitor' && rec.tool !== 'Bash') || typeof rec.description !== 'string') return null
  if (rec.earlyEnd === undefined) return { tool: rec.tool, description: rec.description }
  const early = asRec(rec.earlyEnd)
  if (!early || typeof early.id !== 'string' || !isEnd(early.status)) return null
  return { tool: rec.tool, description: rec.description, earlyEnd: { id: early.id, status: early.status } }
}

/** One entry of the file; null when anything in it is not what was written. */
function mainOf(value: unknown): KeptMain | null {
  const rec = asRec(value)
  if (!rec || !isCount(rec.ino) || !isCount(rec.offset)) return null
  if (rec.processStartedAt !== null && !isNumber(rec.processStartedAt)) return null
  if (rec.mark !== null && !isMark(rec.mark)) return null
  if (rec.turnStart !== null && !isNumber(rec.turnStart)) return null
  const notified = pairsOf(rec.notified, (v) => (isNotified(v) ? v : null))
  const returned = pairsOf(rec.returned, (v) => (isNotified(v) ? v : null))
  const pendingTasks = pairsOf(rec.pendingTasks, pendingOf)
  const resumed = pairsOf(rec.resumed, (v) => (isNumber(v) ? v : null))
  if (!notified || !returned || !pendingTasks || !resumed || !Array.isArray(rec.monitors)) return null
  const monitors = new Map<string, MonitorInfo>()
  for (const item of rec.monitors) {
    const monitor = monitorOf(item)
    if (monitor === null) return null
    monitors.set(monitor.id, monitor)
  }
  return {
    ino: rec.ino,
    offset: rec.offset,
    processStartedAt: rec.processStartedAt,
    mark: rec.mark,
    signals: { turnStart: rec.turnStart, notified, returned, monitors, pendingTasks, resumed }
  }
}

/** The file's text as entries by transcript; an entry that does not read is left out, a file that does not is empty. */
export function keptMainsOf(text: string): Map<string, KeptMain> {
  const out = new Map<string, KeptMain>()
  let file: Record<string, unknown> | null
  try {
    file = asRec(JSON.parse(text))
  } catch {
    return out
  }
  if (!file || file.version !== VERSION || !Array.isArray(file.mains)) return out
  for (const pair of file.mains) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') continue
    const main = mainOf(pair[1])
    if (main) out.set(pair[0], main)
  }
  return out
}

/** The entries as the file's text. */
export function keptMainsText(mains: ReadonlyMap<string, KeptMain>): string {
  const rows = [...mains].map(([transcript, main]) => [
    transcript,
    {
      ino: main.ino,
      offset: main.offset,
      processStartedAt: main.processStartedAt,
      mark: main.mark,
      turnStart: main.signals.turnStart,
      notified: [...main.signals.notified],
      returned: [...main.signals.returned],
      monitors: [...main.signals.monitors.values()],
      pendingTasks: [...main.signals.pendingTasks],
      resumed: [...main.signals.resumed]
    }
  ])
  return `${JSON.stringify({ version: VERSION, mains: rows })}\n`
}

export class SignalsStore {
  private loading: Promise<Map<string, KeptMain>> | null = null
  private loadedAt = 0
  private current: (() => ReadonlyMap<string, KeptMain>) | null = null
  private readonly kept: KeptFile

  constructor(
    private readonly file: string,
    private readonly options: SignalsStoreOptions = {}
  ) {
    this.kept = new KeptFile(file, { afterMs: options.saveAfterMs, schedule: options.schedule, what: 'Subagent signals' })
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** What the last run kept, read once; nothing when there is no file or it does not read. */
  private load(): Promise<Map<string, KeptMain>> {
    if (this.loading === null) {
      this.loading = readFile(this.file, 'utf8').then(keptMainsOf, () => new Map<string, KeptMain>())
      void this.loading.then(() => {
        this.loadedAt = this.now()
      })
    }
    return this.loading
  }

  /** What the last run kept for this transcript. Given once: the reader holds it from here, or lets it go. */
  async take(transcript: string): Promise<KeptMain | null> {
    const kept = await this.load()
    const main = kept.get(transcript) ?? null
    kept.delete(transcript)
    return main
  }

  /** The reader holds something new: all it holds (`current`) is written after a while. */
  changed(current: () => ReadonlyMap<string, KeptMain>): void {
    this.current = current
    this.kept.changed(() => this.text())
  }

  /** What the reader holds now, beside what the last run kept and nobody has asked for yet. */
  private async text(): Promise<string> {
    const untaken = await this.load()
    if (untaken.size > 0 && this.now() - this.loadedAt > (this.options.untakenForMs ?? UNTAKEN_FOR_MS)) untaken.clear()
    return keptMainsText(new Map<string, KeptMain>([...untaken, ...(this.current?.() ?? [])]))
  }

  /** Write now. Never rejects: a write that failed is said and tried again at the next change. */
  save(): Promise<void> {
    return this.kept.save()
  }
}
