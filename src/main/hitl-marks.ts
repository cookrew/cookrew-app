import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { CookrewEvent, EventQuery } from './event-log'
import { compactBook, EMPTY_HITL_BOOK, foldHitlBook, HITL_BOOK_TYPES, rowOfMark, type BookRow, type HitlMark } from '../shared/hitl-book'

/**
 * THE HITL BOOK'S WRITES, ON THIS MACHINE (shared/hitl-book.ts; design
 * docs/hitl-clear-2026-12-05). A surface says what the owner did about a face
 * (looked at it, dismissed a wait, put it off) and it is written to the
 * activity log as the owner's row: every surface follows the log already, so
 * each of them, and each notification, hears it there.
 *
 * And the one starting point every surface shares (the cutoff): changes at or
 * before it are not news. It is set once, the first time a surface asks, at
 * the newest change an agent made then, and kept in a file, so a restart or a
 * new device does not move it.
 */

export interface MarkPlace {
  readonly name: string
  readonly workspaceId: string
  readonly workspaceName: string
}

export interface HitlMarksDeps {
  /** Where a card or an agent is now; null when it is on no canvas (gone, or another machine's id). */
  readonly place: (id: string) => MarkPlace | null
  readonly append: (event: CookrewEvent) => void
  readonly now: () => number
}

/** The marks as the owner's log rows, appended in order. Returns how many were written. */
export function recordHitlMarks(marks: readonly HitlMark[], deps: HitlMarksDeps): number {
  const at = deps.now()
  for (const mark of marks) {
    const where = deps.place(mark.id)
    const { type, details } = rowOfMark(mark)
    deps.append({
      type,
      entityId: mark.id,
      entityName: where?.name ?? '',
      workspaceId: where?.workspaceId ?? '',
      workspaceName: where?.workspaceName ?? '',
      actor: 'user',
      timestamp: at,
      details
    })
  }
  return marks.length
}

const AGENT_CHANGES = ['note.created', 'note.updated', 'browser.created', 'browser.navigated']
const AGENTS: ReadonlySet<string> = new Set(['agent', 'orch'])
/** How far back the first starting point looks for the newest agent change (hitl-artifacts.ts · BOOT_LIMIT). */
const START_LIMIT = 200

export interface CutoffDeps {
  readonly file: string
  readonly query: (query: EventQuery) => readonly CookrewEvent[]
}

const readCutoff = (file: string): number | null => {
  try {
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown; cutoff?: unknown }
    return parsed.v === 1 && typeof parsed.cutoff === 'number' && Number.isFinite(parsed.cutoff) ? parsed.cutoff : null
  } catch {
    return null
  }
}

const writeCutoff = (file: string, cutoff: number): void => {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify({ v: 1, cutoff })}\n`, { mode: 0o600 })
  if (process.platform !== 'win32') chmodSync(temp, 0o600)
  renameSync(temp, file)
}

/** This machine's starting point: read from its file, else set now at the newest agent change in the log. */
export function createHitlCutoff(deps: CutoffDeps): () => number {
  let held: number | null = null
  return () => {
    if (held !== null) return held
    const kept = readCutoff(deps.file)
    if (kept !== null) return (held = kept)
    const rows = deps.query({ types: AGENT_CHANGES, limitPerType: START_LIMIT } as EventQuery)
    const newest = rows.filter((e) => AGENTS.has(e.actor)).reduce((at, e) => Math.max(at, e.timestamp), 0)
    try {
      writeCutoff(deps.file, newest)
    } catch (error) {
      // Unwritable: this run still has one, and the next run sets it again.
      console.error('The HITL starting point could not be kept:', error)
    }
    return (held = newest)
  }
}

/** How far back the book read folds each kind of row (its marks, and the owner's own changes). */
const BOOK_LIMIT = 1000

/** This machine's book as one answer: its starting point, and its marks folded and compacted (shared/hitl-book.ts · compactBook). */
export function readHitlBook(deps: { cutoff: () => number; query: (query: EventQuery) => readonly CookrewEvent[]; now: () => number }): {
  cutoff: number
  rows: BookRow[]
} {
  const cutoff = deps.cutoff()
  const rows = deps.query({ types: [...HITL_BOOK_TYPES, ...AGENT_CHANGES], limitPerType: BOOK_LIMIT } as EventQuery)
  return { cutoff, rows: compactBook(foldHitlBook(EMPTY_HITL_BOOK, rows), cutoff, deps.now()) }
}
