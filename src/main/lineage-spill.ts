// THE DURABLE LINEAGE — one small append-only file per card.
//
// THE INCIDENT (2026-09-06, the fourth "I lost my checkpoints"). The chain of
// session ids a card has passed through lived in exactly one place: the
// `sessionLineage` array inside workspace.json, capped at 20 by
// `slice(len - CAP)`. Conductor was at 20. The next rebind would have dropped
// its oldest id, and a dropped id is a transcript — every checkpoint in it —
// that no rail, no rewind and no recovery can reach again, with nothing
// logged and nothing to notice.
//
// The array is append-only now (session-lineage.ts). This file is the second
// copy, because a single mutable blob is a single point of loss: preset-scrub
// clears sessionLineage, a team copy drops it, a workspace write can lose it,
// and none of those paths know they are destroying history. The rail reads
// node lineage ∪ spill, so either side alone is enough.
//
// GUARANTEES
//   append-only  ids are only ever added; nothing here removes one
//   idempotent   recording an id already present writes nothing at all
//   atomic       tmp + rename, so a crash leaves the previous chain intact
//   single-writer the merge re-reads INSIDE an O_EXCL lock, so two appends
//                cannot lose each other (atomic-file.ts)
//   never fatal  a failed spill is reported, never thrown at a rebind — a
//                mint that fails because a cache write failed is the mistake
//                this codebase has already made once (PR #65)

import { readFileSync, statSync, type Stats } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { writeFileAtomic, withFileLock } from './atomic-file'
import {
  SPILL_DIR_NAME,
  emptySpill,
  mergeSpill,
  parseSpill,
  serializeSpill,
  spillFileName,
  unionLineage
} from '../shared/lineage-spill-format.mjs'
import type { SpillRecord } from '../shared/lineage-spill-format.d.mts'

export type { SpillRecord }

export function defaultSpillDir(): string {
  return path.join(cookrewHome(), SPILL_DIR_NAME)
}

export interface SpillResult {
  ok: boolean
  /** Ids this call added. Empty on a no-op — the idempotent case. */
  appended: string[]
  error?: string
}

/** Test seams for the two gates that cannot be provoked from outside. */
export interface SpillHooks {
  /** Injected rename — the crash-between-temp-and-rename gate (L2). */
  rename?: (from: string, to: string) => void
  /** Runs inside the lock, before the re-read — the interleave gate (L2). */
  beforeMerge?: (terminalId: string) => void
  /** Runs after a read has read the file, before its record is kept — the write-in-between gate (L5). */
  afterRead?: (terminalId: string) => void
  now?: () => Date
}

/** A node's lineage as the app holds it, reduced to what this needs. */
export interface LineageBearingNode {
  claudeSessionId?: string | null
  sessionLineage?: string[]
}

/** Cards whose record is kept at once; the one kept longest goes first. A record is a few hundred bytes. */
export const SPILLS_KEPT = 2048

/** A record as it was parsed, with what its file said of itself then. */
interface KeptSpill {
  ino: number
  size: number
  mtimeMs: number
  record: SpillRecord
}

const sameSpillFile = (held: KeptSpill, stat: Stats): boolean =>
  held.ino === stat.ino && held.size === stat.size && held.mtimeMs === stat.mtimeMs

/** A record every reader shares cannot be written into: a reader that tries fails loudly. */
function frozenSpill(record: SpillRecord): SpillRecord {
  Object.freeze(record.ids)
  Object.freeze(record.boundAt)
  return Object.freeze(record)
}

export class LineageSpill {
  /**
   * A RECORD IS PARSED ONCE WHILE ITS FILE STANDS AS IT WAS (2026-12-26). The rail asks for a
   * card's reachable chain with every answer, and each ask read and parsed the file twice: 245
   * asks in a row, one for every agent at rest as a window opens, were 104 ms of the daemon's
   * thread. Every writer here replaces the file by a rename and only ever adds ids, so the same
   * inode, size and time is the same record.
   */
  private readonly kept = new Map<string, KeptSpill>()

  constructor(
    private readonly dir: string = defaultSpillDir(),
    private readonly hooks: SpillHooks = {}
  ) {}

  private fileFor(terminalId: string): string | null {
    const name = spillFileName(terminalId)
    return name === null ? null : path.join(this.dir, name)
  }

  /** The record on disk, or null when there is none / the id is not usable. Shared and frozen. */
  read(terminalId: string): SpillRecord | null {
    const file = this.fileFor(terminalId)
    if (file === null) return null
    // The stat BEFORE the read: a write between the two leaves a record newer than its stamp,
    // which the next read takes for a change. The other order would keep an old record as new.
    let stat: Stats
    try {
      stat = statSync(file)
    } catch {
      // Absent is the common case (a card that never rotated): the caller merges on top.
      this.kept.delete(file)
      return null
    }
    const held = this.kept.get(file)
    if (held !== undefined && sameSpillFile(held, stat)) return held.record
    this.kept.delete(file)
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      return null
    }
    this.hooks.afterRead?.(terminalId)
    // Unreadable is handled by parseSpill: the empty record, which the next write repairs.
    const record = frozenSpill(parseSpill(text, terminalId))
    this.kept.set(file, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, record })
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= SPILLS_KEPT) break
      this.kept.delete(oldest)
    }
    return record
  }

  idsOf(terminalId: string): string[] {
    return this.read(terminalId)?.ids ?? []
  }

  /**
   * Append `ids` to this node's durable chain. Idempotent, atomic, locked.
   * Never throws: the caller is a session rebind, and a rebind must not fail
   * because a disk write did.
   */
  record(terminalId: string, ids: readonly string[]): SpillResult {
    const file = this.fileFor(terminalId)
    if (file === null) {
      return { ok: false, appended: [], error: `refusing unusable terminal id: ${terminalId}` }
    }
    const wanted = unionLineage(ids)
    if (wanted.length === 0) return { ok: true, appended: [] }
    // Fast path: nothing to add means no lock and no write. The rail asks for
    // the reachable chain on every expansion, and the steady state is that
    // every id is already recorded — taking a file lock to decide that would
    // put a filesystem round trip on a UI path for no reason. Skipping when
    // there is nothing to append is safe under any interleaving: a concurrent
    // writer can only ADD ids, never remove the ones we just saw.
    const known = this.read(terminalId)
    if (known && wanted.every((id) => known.ids.includes(id))) {
      return { ok: true, appended: [] }
    }
    try {
      return withFileLock(file, () => this.mergeLocked(terminalId, file, wanted), {
        rename: this.hooks.rename
      })
    } catch (error) {
      return {
        ok: false,
        appended: [],
        error: `lineage spill for ${terminalId} failed: ${(error as Error).message}`
      }
    }
  }

  /** Read-merge-write, all of it inside the lock. */
  private mergeLocked(terminalId: string, file: string, ids: string[]): SpillResult {
    this.hooks.beforeMerge?.(terminalId)
    const existing = this.read(terminalId) ?? emptySpill(terminalId)
    const at = (this.hooks.now?.() ?? new Date()).toISOString()
    const { record, appended } = mergeSpill(existing, ids, at)
    if (appended.length === 0) return { ok: true, appended: [] }
    try {
      writeFileAtomic(file, serializeSpill(record), { rename: this.hooks.rename })
      return { ok: true, appended }
    } catch (error) {
      return { ok: false, appended: [], error: (error as Error).message }
    }
  }

  /**
   * Every session id this card can still reach, oldest first — and the
   * MIGRATION.
   *
   * The first read after this lands records whatever the node already carries,
   * so a card sitting at the old cap of 20 gets a durable copy of those 20
   * before anything else can drop them. Purely additive: an existing record is
   * merged with, never replaced, so a chain that is longer on disk than on the
   * node (the exact shape a past truncation leaves) survives the migration.
   */
  reachable(terminalId: string, node: LineageBearingNode): string[] {
    const own = unionLineage(node.sessionLineage ?? [], node.claudeSessionId ? [node.claudeSessionId] : [])
    if (own.length > 0) this.record(terminalId, own)
    return unionLineage(this.idsOf(terminalId), own)
  }
}

/**
 * The process-wide sink, installed once by the main process at boot.
 *
 * A no-op until installed on purpose: the store calls this on every node patch
 * that touches a session binding, and a unit test that constructs a store must
 * not start writing into the owner's real ~/.cookrew.
 */
let installed: LineageSpill | null = null

export function installLineageSpill(spill: LineageSpill | null): void {
  installed = spill
}

/** Record ids against a node. Silent no-op when nothing is installed. */
export function recordLineageIds(terminalId: string, ids: readonly string[]): SpillResult {
  return installed?.record(terminalId, ids) ?? { ok: true, appended: [] }
}

/** node lineage ∪ spill, oldest first — what every reader should ask for. */
export function reachableLineage(terminalId: string, node: LineageBearingNode): string[] {
  const own = unionLineage(
    node.sessionLineage ?? [],
    node.claudeSessionId ? [node.claudeSessionId] : []
  )
  return installed?.reachable(terminalId, node) ?? own
}
