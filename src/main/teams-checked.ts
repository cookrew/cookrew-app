// WHICH SAVED TEAMS A START HAS LOOKED AT, KEPT BETWEEN STARTS.
//
// A start brings the saved teams onto the entry-agent field (teams.ts ·
// migrateEntryAgents). To find the ones saved before that field, it read and
// parsed every snapshot, and a snapshot holds its agents' whole conversations:
// 71 ms of a 646 ms start for 22 teams of 16 MB (the owner's Mac, 2026-12-26,
// a profile of the start), at every start, to find none.
//
// A snapshot is written whole when it changes. So the one that is the same
// file, of the same length and time of change, as when a start last found
// nothing to do to it has nothing to do to it still, and is not read. What is
// kept is that stamp of each such file, in the teams' own directory: it goes
// with the directory, and a directory copied elsewhere holds other files (the
// stamp carries which file it is), so each is read once there.
//
// The snapshots stay the only authority: a kept stamp saves a read and decides
// nothing, and deleting the file costs one read of each snapshot.

import { readFileSync, statSync } from 'node:fs'
import { writeFileAtomic } from './atomic-file'

/** 1 (2026-12-26): a stamp for each snapshot file that needed nothing. */
export const TEAMS_CHECKED_VERSION = 1

/** In the teams' directory, and no `.json`: never taken for a snapshot. */
export const TEAMS_CHECKED_FILE = '.entry-checked'

/** A file's length, its time of change and which file it is; null when it cannot be looked at. */
export function fileStamp(file: string): string | null {
  try {
    const stat = statSync(file)
    return `${stat.size}:${stat.mtimeMs}:${stat.ino}`
  } catch {
    return null
  }
}

/** The stamps a kept text holds, by snapshot file name: none for a text of another version or no such text. */
export function parseChecked(text: string): Map<string, string> {
  const stamps = new Map<string, string>()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return stamps
  }
  if (typeof parsed !== 'object' || parsed === null) return stamps
  const { v, files } = parsed as { v?: unknown; files?: unknown }
  if (v !== TEAMS_CHECKED_VERSION || typeof files !== 'object' || files === null || Array.isArray(files)) return stamps
  for (const [name, stamp] of Object.entries(files)) {
    if (typeof stamp === 'string' && stamp.length > 0) stamps.set(name, stamp)
  }
  return stamps
}

export function readChecked(file: string): Map<string, string> {
  try {
    return parseChecked(readFileSync(file, 'utf8'))
  } catch {
    return new Map()
  }
}

export function checkedText(stamps: ReadonlyMap<string, string>): string {
  const files = Object.fromEntries([...stamps].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return `${JSON.stringify({ v: TEAMS_CHECKED_VERSION, files })}\n`
}

export function sameStamps(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false
  for (const [name, stamp] of a) if (b.get(name) !== stamp) return false
  return true
}

/** Keep the stamps. A write that fails is said and costs the next start its reads, nothing else. */
export function writeChecked(file: string, stamps: ReadonlyMap<string, string>): void {
  try {
    writeFileAtomic(file, checkedText(stamps))
  } catch (error) {
    console.error('Could not keep which saved teams were looked at:', error)
  }
}
