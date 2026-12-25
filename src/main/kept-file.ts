// A FILE THAT KEEPS, ACROSS A RESTART, WHAT WAS EXPENSIVE TO READ.
//
// The writer half that such files share (subagent-signals-store.ts,
// session-scans.ts): told of a change, it writes the whole text once after a
// while, however often it is told; the write is atomic (a reader never sees
// half a file) and never rejects, because what is kept is only ever a faster
// way to an answer the files it was read from still hold.

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'

export interface KeptFileOptions {
  /** How long after a change the file is written: a restart reads at most this much again. */
  readonly afterMs?: number
  /** Runs `fn` after `ms`; returns how to cancel it. */
  readonly schedule?: (fn: () => void, ms: number) => () => void
  /** What the file holds, for the line a failed write leaves in the log. */
  readonly what?: string
}

/** One write a minute at most: what a restart then reads again is a minute of appended lines. */
const AFTER_MS = 60_000

const scheduleUnref = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

export class KeptFile {
  private cancel: (() => void) | null = null
  private text: (() => string | Promise<string>) | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly options: KeptFileOptions = {}
  ) {}

  /** Something changed: what `text` says then is written after a while. */
  changed(text: () => string | Promise<string>): void {
    this.text = text
    if (this.cancel !== null) return
    this.cancel = (this.options.schedule ?? scheduleUnref)(() => {
      this.cancel = null
      void this.save()
    }, this.options.afterMs ?? AFTER_MS)
  }

  /** Write now what the last change said. Never rejects: a failed write is said, and the next change tries again. */
  save(): Promise<void> {
    this.writing = this.writing.then(async () => {
      if (this.text === null) return
      const tmp = `${this.file}.tmp`
      try {
        const text = await this.text()
        await mkdir(path.dirname(this.file), { recursive: true, mode: PRIVATE_DIR_MODE })
        await writeFile(tmp, text, { mode: PRIVATE_FILE_MODE })
        await rename(tmp, this.file)
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined)
        console.error(`${this.options.what ?? this.file} could not be kept:`, error)
      }
    })
    return this.writing
  }

  /** Nothing more is written: a change still waiting is let go. */
  stop(): void {
    this.cancel?.()
    this.cancel = null
    this.text = null
  }
}
