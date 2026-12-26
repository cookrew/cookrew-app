// THE NEWEST TURNS OF EVERY AGENT, KEPT BETWEEN STARTS.
//
// The board and the fleet draw one row an agent. Of its ledger a row reads the
// last turn, how many turns there are, and the newest prompt that names a task
// (shared/board.ts · mergeBoard, fleet/build.ts · agentRow). To hand them that,
// a start read every ledger whole with its marks and its annotations: 43 MB in
// 2,000 files, 0.43 s of the main thread in the loop's first turn, with the
// window's first requests waiting behind it (boot profile, 2026-12-26).
//
// A TAIL is an agent's newest turns down to the newest whose prompt names a
// task, at most LEDGER_TAIL_TURNS, each turn whole and hydrated. The tails are
// kept in one file, each beside the stat of the files it was read from, and a
// start reads that file and looks at the stats: an agent whose files moved is
// read again, alone. The whole ledger is still what a search reads
// (TurnStore.loadAll); it is no longer what a start pays for.
//
// ONE LINE AN AGENT, so a line that does not parse costs that agent a read of
// its ledger and nobody else anything.

import { promises as fsp, readFileSync } from 'node:fs'
import type { TurnRecord } from '../shared/turn'
import { PRIVATE_FILE_MODE } from './atomic-file'

/**
 * How many of an agent's newest turns a row may read: the fleet's task line
 * looks back this far for a prompt that is not noise (fleet/lines.ts ·
 * TASK_LOOKBACK), and the board's shown turn is looked for among the same.
 */
export const LEDGER_TAIL_TURNS = 24

/** The kept file's format. A file of another version is not read: every agent is read from its ledger once. */
export const KEPT_TAILS_VERSION = 1

/** What the board and the fleet read of the ledger. The same maps come back while nothing moved. */
export interface LedgerTails {
  /** Each agent's newest turns, oldest first. An agent with no turn is absent. */
  turns: ReadonlyMap<string, readonly TurnRecord[]>
  /** How many turns each agent's whole ledger holds. */
  counts: ReadonlyMap<string, number>
}

/** One agent's tail with what it was read from. */
export interface KeptTail {
  id: string
  /** The stat of its ledger and its annotation files, in TurnStore's words. */
  stamp: string
  /** The stat of its marks file: a read may be written there alone. */
  marks: string
  count: number
  turns: readonly TurnRecord[]
}

/** Shape check for records read back from disk (files are user-editable). */
export function isTurnRecord(value: unknown): value is TurnRecord {
  const r = value as TurnRecord
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.index === 'number' &&
    typeof r.prompt === 'string' &&
    typeof r.reply === 'string' &&
    typeof r.startedAt === 'number' &&
    typeof r.endedAt === 'number'
  )
}

/** Does this turn's prompt name a task? A tail stops at the newest that does. */
export type NamesTask = (record: TurnRecord) => boolean

/**
 * The newest turns down to the newest that names a task, at most
 * LEDGER_TAIL_TURNS. A reader walking prompts from the newest stops at that
 * turn or sooner, so it reads from the tail what it would read from all of it.
 */
export function tailOf(records: readonly TurnRecord[], namesTask: NamesTask): readonly TurnRecord[] {
  const oldest = Math.max(0, records.length - LEDGER_TAIL_TURNS)
  for (let i = records.length - 1; i >= oldest; i -= 1) {
    if (namesTask(records[i])) return records.slice(i)
  }
  return records.slice(oldest)
}

/**
 * Is a kept tail still the one `tailOf` cuts? One that stops short of the cap
 * and of the ledger's start stopped at a turn that named a task: under a rule
 * that no longer reads it so, the turn before it is wanted and is not here.
 */
export function tailHolds(tail: Pick<KeptTail, 'count' | 'turns'>, namesTask: NamesTask): boolean {
  const { count, turns } = tail
  if (turns.length > count) return false
  if (turns.length === Math.min(count, LEDGER_TAIL_TURNS)) return true
  return turns.length > 0 && namesTask(turns[0])
}

function keptTailOf(value: unknown): KeptTail | null {
  const t = value as KeptTail
  if (typeof t !== 'object' || t === null) return null
  if (typeof t.id !== 'string' || t.id.length === 0 || typeof t.stamp !== 'string' || typeof t.marks !== 'string') return null
  if (!Number.isSafeInteger(t.count) || t.count < 0 || !Array.isArray(t.turns)) return null
  // A ledger with no turn is kept too (no turns, count 0): it is not read again to learn that.
  if (t.turns.length > LEDGER_TAIL_TURNS || t.turns.length > t.count || (t.turns.length === 0 && t.count > 0)) return null
  return t.turns.every(isTurnRecord) ? { id: t.id, stamp: t.stamp, marks: t.marks, count: t.count, turns: t.turns } : null
}

/** The kept tails as the file's bytes say them; none when the first line is not this version's. */
export function parseKeptTails(bytes: Buffer): Map<string, KeptTail> {
  const kept = new Map<string, KeptTail>()
  const lines = bytes.toString('utf8').split('\n')
  try {
    const head = JSON.parse(lines[0] ?? '') as { v?: unknown; turns?: unknown }
    if (head?.v !== KEPT_TAILS_VERSION || head.turns !== LEDGER_TAIL_TURNS) return kept
  } catch {
    return kept
  }
  for (const line of lines.slice(1)) {
    if (line.length === 0) continue
    try {
      const tail = keptTailOf(JSON.parse(line))
      if (tail !== null) kept.set(tail.id, tail)
    } catch {
      // one agent's line, not the file: it is read from its ledger
    }
  }
  return kept
}

/** The kept tails off disk. A file that is missing or unreadable is no tails kept. */
export function readKeptTails(file: string): Map<string, KeptTail> {
  try {
    return parseKeptTails(readFileSync(file))
  } catch {
    return new Map()
  }
}

/** The file's text: the version, then one line an agent. */
export function keptTailsText(tails: Iterable<KeptTail>): string {
  const lines = [JSON.stringify({ v: KEPT_TAILS_VERSION, turns: LEDGER_TAIL_TURNS })]
  for (const tail of tails) lines.push(JSON.stringify(tail))
  return `${lines.join('\n')}\n`
}

/**
 * Write the file whole beside itself, then into place: a reader finds the old
 * one or the new one. One name beside it, so a write that died leaves one file
 * the next write replaces; two writers at once cost nothing either, every line
 * being taken only by the stat it carries.
 */
export async function writeKeptTails(file: string, text: string): Promise<void> {
  const temp = `${file}.tmp`
  try {
    await fsp.writeFile(temp, text, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
    await fsp.rename(temp, file)
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}
