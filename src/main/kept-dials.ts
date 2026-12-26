// EVERY CARD'S DIALS, KEPT BETWEEN STARTS.
//
// A card's model and effort are read off its session file: the newest record
// that states each, looked for from the file's end through wider and wider
// windows (tuning-scan.ts). A harness that stamps once a turn has its last
// stamp megabytes back, and a start read all of that for every card, in the
// loop's first turn: 124 ms of the first fleet build, 97 of them reading
// (boot profile, 2026-12-26).
//
// A session file that stands as it was says what it said. So each reading is
// kept beside the file it was read from and that file's stat, and a start
// takes it when the stat is the same; a file that grew is read from where it
// was (agent-tuning.ts · TuningCache), any other is read cold.
//
// A READING KEPT BY OTHER READERS IS NOT TAKEN. A file at rest is not read
// again, so its reading would say what an older build made of it for as long
// as it rests. The build puts a digest of the readers into the daemon
// (scripts/turn-parsers-digest.mjs · DIAL_READERS), the file carries the one
// it was written under, and one written under another is not read. Deleting
// the file costs one read of each session file and nothing else.

import { readFileSync } from 'node:fs'
import type { AgentTuning } from '../shared/agent-tuning'
import { writeFileAtomicAsync } from './atomic-file'

/** The file's format; one of another version is not read. */
export const KEPT_DIALS_VERSION = 1

/** The file's name in Cookrew's home. */
export const KEPT_DIALS_FILE = 'dials.json'

declare const __COOKREW_DIAL_READERS__: string | undefined

/** The digest of the readers this daemon was built with, or 'source' where nothing was built (a test, a daemon run from its sources). */
export const KEPT_DIALS_READERS: string = typeof __COOKREW_DIAL_READERS__ === 'string' ? __COOKREW_DIAL_READERS__ : 'source'

/** One card's reading with the file it was read from, as that file stood. */
export interface KeptDial {
  file: string
  size: number
  mtimeMs: number
  ino: number
  /** Null: the file states no dial. That is a reading too, and costs the widest read to learn. */
  tuning: AgentTuning | null
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isWord = (value: unknown): value is string | null => value === null || typeof value === 'string'

function tuningOf(value: unknown): AgentTuning | null | undefined {
  if (value === null) return null
  const t = value as AgentTuning
  if (typeof t !== 'object' || !isWord(t.model) || !isWord(t.effort) || !(t.at === null || isNumber(t.at))) return undefined
  return { model: t.model, effort: t.effort, at: t.at }
}

function keptDialOf(value: unknown): KeptDial | null {
  const d = value as KeptDial
  if (typeof d !== 'object' || d === null || typeof d.file !== 'string' || d.file.length === 0) return null
  if (!isNumber(d.size) || !isNumber(d.mtimeMs) || !isNumber(d.ino)) return null
  const tuning = tuningOf(d.tuning)
  return tuning === undefined ? null : { file: d.file, size: d.size, mtimeMs: d.mtimeMs, ino: d.ino, tuning }
}

/** The kept readings as the text says them: none when it is another version's or other readers'. */
export function parseKeptDials(text: string, readers: string = KEPT_DIALS_READERS): Map<string, KeptDial> {
  const kept = new Map<string, KeptDial>()
  let parsed: { v?: unknown; readers?: unknown; dials?: unknown }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    return kept
  }
  if (typeof parsed !== 'object' || parsed === null || parsed.v !== KEPT_DIALS_VERSION || parsed.readers !== readers) return kept
  if (typeof parsed.dials !== 'object' || parsed.dials === null) return kept
  for (const [id, value] of Object.entries(parsed.dials)) {
    const dial = keptDialOf(value)
    if (dial !== null) kept.set(id, dial)
  }
  return kept
}

/** The kept readings off disk. A file that is missing or unreadable is none kept. */
export function readKeptDials(file: string, readers: string = KEPT_DIALS_READERS): Map<string, KeptDial> {
  try {
    return parseKeptDials(readFileSync(file, 'utf8'), readers)
  } catch {
    return new Map()
  }
}

export function keptDialsText(dials: ReadonlyMap<string, KeptDial>, readers: string = KEPT_DIALS_READERS): string {
  return `${JSON.stringify({ v: KEPT_DIALS_VERSION, readers, dials: Object.fromEntries(dials) })}\n`
}

export function writeKeptDials(file: string, text: string): Promise<void> {
  return writeFileAtomicAsync(file, text)
}
