// THE MARK A KEPT READ IS CHECKED BY.
//
// What was read of a file is kept across a restart together with the point it
// covers (subagent-signals-store.ts, session-scans.ts). Before it is believed
// again, the file must still be the one it was read from: the same inode, no
// shorter, and the same content before that point.
//
// "The same content" was at first the 32 bytes before the point. Measured on
// 12 170 lines of 40 transcripts (2026-12-25), 71% of lines end in the same
// 31 bytes as an earlier line of their file (`…"version":"…","gitBranch":"…"}`):
// those bytes say little more than "a line of this claude ends here". So the
// mark is a digest of the last MARK_SPAN_BYTES before the point: several whole
// lines, with their ids and their times.

import { createHash } from 'node:crypto'
import { readSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'

/** How much of the file before the point a mark is taken from. */
export const MARK_SPAN_BYTES = 4096
/** Half of a SHA-256: enough to tell two spans apart, short enough to keep by the hundred. */
const MARK_HEX_CHARS = 32
const MARK_RE = /^[0-9a-f]{32}$/

/** The mark of the bytes before a point. */
export function markOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, MARK_HEX_CHARS)
}

export const isMark = (value: unknown): value is string => typeof value === 'string' && MARK_RE.test(value)

/** The mark of what the file holds before `offset`. Null at the start of a file, and when those bytes cannot be read. */
export function markBefore(fd: number, offset: number): string | null {
  const length = Math.min(MARK_SPAN_BYTES, offset)
  if (length <= 0) return null
  const bytes = Buffer.alloc(length)
  try {
    for (let got = 0; got < length; ) {
      const read = readSync(fd, bytes, got, length - got, offset - length + got)
      if (read === 0) return null
      got += read
    }
  } catch {
    return null
  }
  return markOf(bytes)
}

/** The same, of a file opened for reading beside the thread. */
export async function markAt(handle: FileHandle, offset: number): Promise<string | null> {
  const length = Math.min(MARK_SPAN_BYTES, offset)
  if (length <= 0) return null
  const bytes = Buffer.alloc(length)
  try {
    for (let got = 0; got < length; ) {
      const { bytesRead } = await handle.read(bytes, got, length - got, offset - length + got)
      if (bytesRead === 0) return null
      got += bytesRead
    }
  } catch {
    return null
  }
  return markOf(bytes)
}

/**
 * True when the file holds, before `offset`, what `mark` was taken from. No
 * mark says nothing was read: true only of the start of a file.
 */
export function holdsMark(fd: number, offset: number, mark: string | null): boolean {
  return mark === null ? offset === 0 : markBefore(fd, offset) === mark
}
