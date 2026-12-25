// CLAUDE'S CONTINUATION MARKER: finding the last one in a session file.
//
// Split from claude-fork.ts, which asks this of every card's file
// (followContinuedIn) and remembers the answer per file (session-scans.ts).
// Here is only the reading: what a line says, and the search of a span of
// bytes for the last line that says something.

import { readSync } from 'node:fs'
import { isSessionUuid } from '../shared/pane-agent.mjs'

/** The piece a span is read in, from its end backwards. */
const CONTINUED_IN_CHUNK_BYTES = 256 * 1024

const MARKER_TEXT = '"continued-in"'
/** Every marker holds these bytes: a line without them is never decoded. */
const MARKER_NEEDLE = Buffer.from(MARKER_TEXT)

/**
 * Claude's OWN statement that a conversation moved to another file.
 *
 * `{"type":"continued-in","continuedInSessionId":"…"}` is appended to a
 * session file when claude carries the conversation on in a new one (the
 * continuation after a compaction). From that line on, the old file is
 * history and every new turn lands in the named successor.
 *
 * The rotation scan in claude-rotation.ts could not see this shape: it looks
 * for a NEWER file whose head names the old one, and a continuation file was
 * created hours earlier (at the compaction) with a head that names nothing —
 * so the node stayed bound to the old id, and a recover resumed a
 * conversation that had ended at the marker (Conductor, 2026-09-02 21:36:
 * 74 minutes of turns "disappeared" into a file nothing was reading).
 */
export function continuedInOf(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const said = continuedInLine(lines[i])
    if (said !== undefined) return said
  }
  return null
}

/**
 * What one line says of a continuation: the session it names, null when it is
 * a marker that names none, undefined when it is no marker.
 */
function continuedInLine(line: string): string | null | undefined {
  if (!line.includes(MARKER_TEXT)) return undefined
  try {
    const entry = JSON.parse(line) as { type?: unknown; continuedInSessionId?: unknown }
    if (entry.type !== 'continued-in') return undefined
    const next = entry.continuedInSessionId
    // The name goes into a file path: only a session id is one.
    return typeof next === 'string' && isSessionUuid(next) ? next : null
  } catch {
    return undefined
  }
}

/** What the last marker among the lines of `bytes` says (continuedInLine); undefined when none of them is one. */
function lastMarkerSaid(bytes: Buffer): string | null | undefined {
  const hits: number[] = []
  for (let at = bytes.indexOf(MARKER_NEEDLE); at !== -1; at = bytes.indexOf(MARKER_NEEDLE, at + MARKER_NEEDLE.length)) hits.push(at)
  // Lines from here on have been read.
  let read = bytes.length
  for (let i = hits.length - 1; i >= 0; i -= 1) {
    const hit = hits[i]
    if (hit >= read) continue
    const start = bytes.lastIndexOf(0x0a, hit) + 1
    const newline = bytes.indexOf(0x0a, hit)
    const said = continuedInLine(bytes.toString('utf8', start, newline === -1 ? bytes.length : newline))
    if (said !== undefined) return said
    read = start
  }
  return undefined
}

/**
 * The last marker in [floor, size), read backwards in chunks and stopping at
 * the first chunk that holds one.
 *
 * BY BYTES (perf, 2026-12-25). Every chunk was decoded and split into lines
 * to ask each line whether it holds the marker's text: 1.3 GB/s, and 1.3 GB
 * of strings for the 180 files of one cold sweep. The text is looked for in
 * the bytes instead (4.5 GB/s) and only a line that holds it is decoded. What
 * is found is what was found: the same chunks, a line that crosses a chunk's
 * start read with the chunk before, and a marker that names no session ending
 * the search of its chunk alone.
 */
export function scanContinuedIn(fd: number, floor: number, size: number, chunkBytes = CONTINUED_IN_CHUNK_BYTES): string | null {
  let end = size
  /** The rest of the line that crosses `end`, in the file's order: it holds no newline. */
  let rest: Buffer[] = []
  while (end > floor) {
    const start = Math.max(floor, end - chunkBytes)
    const chunk = Buffer.alloc(end - start)
    readSync(fd, chunk, 0, end - start, start)
    end = start
    const last = chunk.lastIndexOf(0x0a)
    if (last === -1 && start > floor) {
      // No line begins here: all of it is the middle of one that began before.
      rest = [chunk, ...rest]
      continue
    }
    const lastLine = rest.length === 0 ? chunk.subarray(last + 1) : Buffer.concat([chunk.subarray(last + 1), ...rest])
    // The first piece may be the end of a line that began in the chunk before:
    // it is carried into that chunk's read rather than read here.
    const first = start > floor ? chunk.indexOf(0x0a) : -1
    rest = start > floor ? [chunk.subarray(0, first)] : []
    let said = lastMarkerSaid(lastLine)
    if (said === undefined && last > first) said = lastMarkerSaid(chunk.subarray(first + 1, last))
    if (said) return said
  }
  return null
}
