// THE MAIN TRANSCRIPT, READ FOR ITS SIGNALS (subagents.ts · mainSignalsOf).
//
// A session's transcript grows to hundreds of megabytes, and what a card needs
// of it is small: where this turn began, which subagents reported back, which
// monitors run. On a cold open the reader goes back from the end until the
// span holds the owner's last prompt and reaches the live process's start,
// within MAIN_MAX_BYTES; from then on it reads only what is appended.
//
// HOW THE COLD OPEN IS READ (2026-12-25). It doubled the span until the span
// was enough, and read and parsed the whole span again at every size: 63 MB
// for a 32 MB answer, in one hold of the thread. Now each doubling reads only
// the part the span did not hold yet and parses its lines once; what a larger
// span asks of the smaller one inside it (the times of its first ten lines,
// whether it holds a prompt) is kept. The span settled on is the one the
// doubling settled on, line for line: tests/subagent-main-scan.test.ts keeps
// the old loop to compare against.
//
// It also lets go of the thread: after every PACE_BYTES of lines the scan
// waits for the loop to turn, so a 32 MB scan is some hundred short holds and
// not one of a second.

import { open, type FileHandle } from 'node:fs/promises'
import { markAt } from './file-mark'
import { turnOfTheLoop, type Pause } from './paced'
import { isHumanPrompt, mainSignalsOf, mainSignalsOfRecs, NO_SIGNALS, parseLine, timeOf, type MainSignals, type Rec } from './subagents'

/** The first span tried: the file's last half megabyte. */
export const MAIN_TAIL_BYTES = 512 * 1024
/** Maximum history to scan on the first read for the last prompt and live tasks. */
export const MAIN_MAX_BYTES = 32 * 1024 * 1024
/** Bytes of lines parsed between two turns of the loop. */
const PACE_BYTES = 256 * 1024
/** Records folded between two turns of the loop. */
const PACE_RECS = 2000
/** What was appended is read in pieces of this size; a longer line extends its piece. */
const APPEND_PIECE_BYTES = 1024 * 1024
/** The sizes a read goes by. A test reads small files with small ones. */
export interface ScanSizes {
  /** The first span tried, doubled until it is enough. */
  readonly tail: number
  /** The span no cold open goes beyond. */
  readonly max: number
  /** The piece what was appended is read in. */
  readonly piece: number
}

export const SCAN_SIZES: ScanSizes = { tail: MAIN_TAIL_BYTES, max: MAIN_MAX_BYTES, piece: APPEND_PIECE_BYTES }

export interface MainRead {
  readonly signals: MainSignals
  /** Where the next read begins: after the last whole line read. */
  readonly end: number
  /** The mark of the file before `end` (file-mark.ts); null when no line was read. */
  readonly mark: string | null
}

/** Exactly the bytes [from, from + length); null when the file no longer holds them. */
async function bytesAt(handle: FileHandle, from: number, length: number): Promise<Buffer | null> {
  const buffer = Buffer.allocUnsafe(length)
  for (let got = 0; got < length; ) {
    const { bytesRead } = await handle.read(buffer, got, length - got, from + got)
    if (bytesRead === 0) return null
    got += bytesRead
  }
  return buffer
}

/** Whole lines (each ended by its newline) as records, in order; null for a line that is blank or no record. */
async function recordsOf(lines: Buffer, pause: Pause): Promise<(Rec | null)[]> {
  const out: (Rec | null)[] = []
  let since = 0
  let from = 0
  for (let at = lines.indexOf(0x0a); at >= 0; at = lines.indexOf(0x0a, from)) {
    out.push(parseLine(lines.toString('utf8', from, at)))
    since += at + 1 - from
    from = at + 1
    if (since >= PACE_BYTES) {
      since = 0
      await pause()
    }
  }
  return out
}

/** The first time said within the span's first ten lines: what the doubling asked of every span it tried. */
function firstTimeOf(batches: readonly (readonly (Rec | null)[])[]): number | undefined {
  let lines = 0
  for (let b = batches.length - 1; b >= 0; b -= 1) {
    for (const rec of batches[b]) {
      if (lines === 10) return undefined
      lines += 1
      const at = rec === null ? null : timeOf(rec)
      if (at !== null) return at
    }
  }
  return undefined
}

/** The span's records folded oldest first, a pause between pieces. */
async function foldPaced(batches: readonly (readonly (Rec | null)[])[], pause: Pause): Promise<MainSignals> {
  let signals = NO_SIGNALS
  let piece: Rec[] = []
  for (let b = batches.length - 1; b >= 0; b -= 1) {
    for (const rec of batches[b]) {
      if (rec === null) continue
      piece.push(rec)
      if (piece.length < PACE_RECS) continue
      signals = mainSignalsOfRecs(piece, signals)
      piece = []
      await pause()
    }
  }
  return piece.length > 0 || signals === NO_SIGNALS ? mainSignalsOfRecs(piece, signals) : signals
}

/**
 * A cold open: the signals of the file's last lines, back to the owner's last
 * prompt and the live process's start, within MAIN_MAX_BYTES of `size`. Null
 * when the file cannot be read as it was when its size was taken.
 */
export async function scanMain(
  file: string,
  size: number,
  processStartedAt: number | null,
  pause: Pause = turnOfTheLoop,
  sizes: ScanSizes = SCAN_SIZES
): Promise<MainRead | null> {
  let handle: FileHandle
  try {
    handle = await open(file, 'r')
  } catch {
    return null
  }
  try {
    /** The span's lines as records, one batch per doubling: the newest part of the file first. */
    const batches: (Rec | null)[][] = []
    /**
     * From the span's start through its first newline: the line the cut fell
     * in, which is whole once the span grows. All of the span while it holds
     * no newline at all.
     */
    let head: Buffer = Buffer.alloc(0)
    /** After the span's last newline; null while it holds none. */
    let end: number | null = null
    let prompted = false
    let upto = size
    for (let chunk = sizes.tail; ; chunk *= 2) {
      const from = Math.max(0, size - chunk)
      const part = await bytesAt(handle, from, upto - from)
      if (part === null) return null
      upto = from
      const data = head.length === 0 ? part : Buffer.concat([part, head])
      const first = data.indexOf(0x0a)
      const last = data.lastIndexOf(0x0a)
      if (end === null && last >= 0) end = from + last + 1
      // A span that does not start the file drops its first line, cut or not, as the doubling did.
      const linesFrom = first < 0 ? data.length : from > 0 ? first + 1 : 0
      head = first < 0 ? data : from > 0 ? Buffer.from(data.subarray(0, first + 1)) : Buffer.alloc(0)
      const batch = last >= linesFrom ? await recordsOf(data.subarray(linesFrom, last + 1), pause) : []
      batches.push(batch)
      prompted = prompted || batch.some((rec) => rec !== null && isHumanPrompt(rec) && timeOf(rec) !== null)
      const lastChunk = from === 0 || chunk >= sizes.max
      if (processStartedAt !== null && !lastChunk) {
        const firstAt = firstTimeOf(batches)
        if (firstAt === undefined || firstAt > processStartedAt) continue
      }
      if (!lastChunk && !prompted) continue
      const stop = end ?? from
      return { signals: await foldPaced(batches, pause), end: stop, mark: await markAt(handle, stop) }
    }
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * What was appended in [from, to), folded onto `before`, a piece at a time. A
 * line not ended yet is left for the next read (`end` stops before it), and so
 * is whatever could not be read.
 */
export async function readAppended(
  file: string,
  from: number,
  to: number,
  before: MainSignals,
  pause: Pause = turnOfTheLoop,
  sizes: ScanSizes = SCAN_SIZES
): Promise<MainRead> {
  let signals = before
  let at = from
  let handle: FileHandle
  try {
    handle = await open(file, 'r')
  } catch {
    return { signals, end: at, mark: null }
  }
  try {
    for (let want = sizes.piece; at < to; ) {
      const length = Math.min(want, to - at)
      const bytes = await bytesAt(handle, at, length)
      if (bytes === null) break
      const last = bytes.lastIndexOf(0x0a)
      if (last < 0) {
        // A line longer than the piece, or the last one still being written.
        if (at + length >= to) break
        want *= 2
        continue
      }
      signals = mainSignalsOf(bytes.toString('utf8', 0, last).split('\n'), signals)
      at += last + 1
      want = sizes.piece
      if (at < to) await pause()
    }
  } catch {
    // What was read stands; the rest is read next time.
  }
  // Of where this read stopped; none when it read no line (the one held before it stands).
  const mark = at > from ? await markAt(handle, at) : null
  await handle.close().catch(() => undefined)
  return { signals, end: at, mark }
}

/** True when the file holds, before `offset`, what `mark` was taken from (file-mark.ts). */
export async function holdsMark(file: string, offset: number, mark: string | null): Promise<boolean> {
  if (mark === null) return offset === 0
  let handle: FileHandle
  try {
    handle = await open(file, 'r')
  } catch {
    return false
  }
  try {
    return (await markAt(handle, offset)) === mark
  } finally {
    await handle.close().catch(() => undefined)
  }
}
