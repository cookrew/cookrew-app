// THE NAMES IN A FOLDER, KEPT WHILE THE FOLDER STANDS AS IT WAS.
//
// WHAT WAS MEASURED (2026-12-26, one Mac, 252 agents). A window that opens asks every agent at
// rest for its newest turn, 245 asks in a row, and each answer began by listing the agent's
// session folder again: 420 names, 0.25 ms, to learn whether a handful of them are there. Asking
// the folder whether it changed is 0.0013 ms. In a profile of the running daemon the listing was
// 275 ms of the 770 ms those asks held its thread.
//
// THE RULE. A folder's own times move when a name is added to it, taken out of it or changed, and
// not when a file in it grows. So the same folder (inode) with the same modification and change
// times holds the same names.
//
// THE TWO HOLES, AND HOW EACH IS CLOSED.
//   A coarse clock. A file system that keeps time by the second (two on FAT) gives two changes in
//   one tick one time. Names are kept only when the folder's last change is older than
//   FOLDER_SETTLED_MS by this machine's clock, so a later change falls in a later tick. A folder
//   changed just now is listed every time until it has been quiet that long.
//   A folder that does not say. Some file systems never move a folder's time for a new name, and
//   a clock can be wrong. So what is kept is listed again every FOLDER_RELIST_MS, and a folder
//   caught holding other names under the same times is never kept again.

import { readdirSync, statSync } from 'node:fs'

/** A folder's last change has to be this old before its names are kept. */
export const FOLDER_SETTLED_MS = 3_000
/** Names kept this long are listed again whatever the folder says. */
export const FOLDER_RELIST_MS = 60_000
/** Folders whose names are kept at once; the one kept longest goes first. */
export const FOLDERS_KEPT = 256

/** What a folder says of itself: which one it is, and when it last changed. */
export interface FolderStamp {
  readonly ino: number
  readonly mtimeMs: number
  readonly ctimeMs: number
}

export interface FolderNamesDeps {
  /** The folder's stamp; null when there is no such folder. */
  stamp?: (dir: string) => FolderStamp | null
  /** The folder's names. Throws when it cannot be read. */
  list?: (dir: string) => string[]
  now?: () => number
  settledMs?: number
  relistMs?: number
  keep?: number
}

interface KeptNames extends FolderStamp {
  readonly names: readonly string[]
  readonly at: number
}

const NO_NAMES: readonly string[] = Object.freeze([])

function stampOf(dir: string): FolderStamp | null {
  try {
    const { ino, mtimeMs, ctimeMs } = statSync(dir)
    return { ino, mtimeMs, ctimeMs }
  } catch {
    return null
  }
}

const sameStamp = (a: FolderStamp, b: FolderStamp): boolean =>
  a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs

/** The same names in any order: a folder that did not change may still list them in another. */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const have = new Set(a)
  return b.every((name) => have.has(name))
}

/** Adds `value` to a set of at most `most`, forgetting the one added longest ago. */
function addBounded<T>(set: Set<T>, value: T, most: number): void {
  set.add(value)
  for (const oldest of set) {
    if (set.size <= most) break
    set.delete(oldest)
  }
}

/**
 * A reader of folders' names that lists a folder once while it stands as it was. The names come
 * frozen, in the order the folder gave them, and empty for a folder that is not there or cannot
 * be read. One reader holds one memory: make it once and keep it.
 */
export function folderNames(deps: FolderNamesDeps = {}): (dir: string) => readonly string[] {
  const stamp = deps.stamp ?? stampOf
  const list = deps.list ?? ((dir: string) => readdirSync(dir))
  const now = deps.now ?? Date.now
  const settledMs = deps.settledMs ?? FOLDER_SETTLED_MS
  const relistMs = deps.relistMs ?? FOLDER_RELIST_MS
  const keep = deps.keep ?? FOLDERS_KEPT
  const kept = new Map<string, KeptNames>()
  /** Folders caught with other names under the same stamp: their stamp says nothing. */
  const silent = new Set<string>()

  return (dir) => {
    // The stamp BEFORE the names: a change between the two leaves names newer than their stamp,
    // which the next ask reads as a change. The other order would keep old names as new.
    const seen = stamp(dir)
    if (seen === null) {
      kept.delete(dir)
      return NO_NAMES
    }
    const held = kept.get(dir)
    const at = now()
    const fresh = held !== undefined && sameStamp(held, seen)
    if (held !== undefined && fresh && at >= held.at && at - held.at < relistMs) return held.names
    let names: readonly string[]
    try {
      names = Object.freeze(list(dir).slice())
    } catch {
      kept.delete(dir)
      return NO_NAMES
    }
    kept.delete(dir)
    if (held !== undefined && fresh && !sameNames(held.names, names)) addBounded(silent, dir, keep)
    const settled = at - Math.max(seen.mtimeMs, seen.ctimeMs) > settledMs
    if (settled && !silent.has(dir)) {
      kept.set(dir, { ...seen, names, at })
      for (const oldest of kept.keys()) {
        if (kept.size <= keep) break
        kept.delete(oldest)
      }
    }
    return names
  }
}
