import { useSyncExternalStore } from 'react'
import { cookrew } from '../api'
import { machineScope, registerScopeState } from '../machine-scope'
import {
  asHitlMark,
  EMPTY_HITL_BOOK,
  foldHitlBook,
  nextSnoozeEnd,
  rowOfMark,
  type BookRow,
  type HitlBook,
  type HitlMark
} from '../../../shared/hitl-book'
import { callRemote } from './use-remote-machine'

/**
 * THE BAR'S BOOK IS THE MACHINE'S (owner, 2026-12-05; design
 * docs/hitl-clear-2026-12-05 · 4). What the owner looked at, the waits they
 * dismissed and the faces they put off are rows in the machine's activity log
 * (shared/hitl-book.ts), written there by whichever surface the owner used, so
 * the desktop, MyGo, a phone and another machine's bar all fold the same rows
 * and agree. This is a mirror of them: the machine hands its book over folded
 * at boot (GET /api/hitl/book: its starting point and its marks, compacted),
 * new rows come in live with the log (hitl-artifacts.ts), and a mark made here
 * is written to the machine and counted at once. A machine with no book says
 * its starting point alone (GET /api/hitl/cutoff); one with neither starts at
 * the boot read's newest change, for that session.
 *
 * Another machine's book comes the same way, in each of its rounds
 * (remote-hitl.ts: api/hitl/book, else api/hitl/cutoff), and marks are written
 * to it through its allow-listed POST api/hitl/marks. One with neither gets
 * this device's starting point, under its id, as before.
 *
 * Before 2026-12-05 each device kept its own book in localStorage
 * (cookrew.bar-seen.v2[:machine]). What it held is handed to its machine once,
 * as read marks, and the key goes.
 */

export interface SeenBook {
  /** Changes at or before this are not news; null until the machine said. */
  readonly cutoff: number | null
  /** The machine's HITL book, as its log rows say. */
  readonly book: HitlBook
}

export const EMPTY_BOOK: SeenBook = Object.freeze({ cutoff: null, book: EMPTY_HITL_BOOK })

/** The old per-device book (v2), read once to hand it over. */
export const BOOK_KEY = 'cookrew.bar-seen.v2'
/** The v1 book (content hashes): forgotten. */
export const OLD_BOOK_KEY = 'cookrew.bar-seen'
const CUTOFF_KEY = 'cookrew.hitl-cutoff.v1'
/** One write of a hand-over: well under the machine's MARKS_MAX and the relay's body cap. */
export const HANDOVER_CHUNK = 100

/** The old book of the page's own machine (null) or of a machine by id. */
export const bookKeyFor = (machineId: string | null): string => (machineId === null ? BOOK_KEY : `${BOOK_KEY}:${machineId}`)
/** Another machine's starting point, as this device set it. */
export const cutoffKeyFor = (machineId: string): string => `${CUTOFF_KEY}:${machineId}`

// ── the pure part ──────────────────────────────────────────────────────────

/** The starting point, set once. */
export function withCutoff(seen: SeenBook, at: number): SeenBook {
  return seen.cutoff === null ? { ...seen, cutoff: at } : seen
}

/** The book with these log rows in; the same book when none says anything new. */
export function foldSeen(seen: SeenBook, rows: readonly BookRow[]): SeenBook {
  const book = foldHitlBook(seen.book, rows)
  return book === seen.book ? seen : { ...seen, book }
}

/** Marks as the owner's rows, stamped `at`: what a write here folds before the machine's own rows come back. */
export const rowsOfMarks = (marks: readonly HitlMark[], at: number): BookRow[] =>
  marks.map((mark) => ({ ...rowOfMark(mark), entityId: mark.id, actor: 'user', timestamp: at }))

/** A book's rows off the wire (GET api/hitl/book · rows): well-formed ones only. */
export function bookRowsOf(raw: unknown): BookRow[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((r): BookRow[] => {
    if (typeof r !== 'object' || r === null) return []
    const row = r as Record<string, unknown>
    if (typeof row.type !== 'string' || typeof row.entityId !== 'string' || typeof row.actor !== 'string' || !isTime(row.timestamp)) return []
    const base: BookRow = { type: row.type, entityId: row.entityId, actor: row.actor, timestamp: row.timestamp }
    return [typeof row.details === 'string' ? { ...base, details: row.details } : base]
  })
}

/** A machine's book answer (`{ cutoff, rows }`), else null. */
export function bookAnswerOf(raw: unknown): { cutoff: number; rows: BookRow[] } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const answer = raw as { cutoff?: unknown; rows?: unknown }
  return isTime(answer.cutoff) && Array.isArray(answer.rows) ? { cutoff: answer.cutoff, rows: bookRowsOf(answer.rows) } : null
}

/** Only marks the machine would take (shared/hitl-book.ts · asHitlMark). */
const checked = (marks: readonly HitlMark[]): HitlMark[] => marks.flatMap((mark) => asHitlMark(mark) ?? [])

export interface LegacyBook {
  readonly cutoff: number | null
  readonly seen: Readonly<Record<string, number>>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** An old stored book; null when there is none or it cannot be read. */
export function readLegacyBook(raw: string | null): LegacyBook | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    const seen = isRecord(parsed.seen) ? Object.fromEntries(Object.entries(parsed.seen).filter((e): e is [string, number] => isTime(e[1]))) : {}
    return { cutoff: isTime(parsed.cutoff) ? parsed.cutoff : null, seen }
  } catch {
    return null
  }
}

/** What an old book says was looked at after the starting point, as read marks the machine takes. */
export function legacyMarks(legacy: LegacyBook, cutoff: number | null): HitlMark[] {
  const floor = cutoff ?? Number.NEGATIVE_INFINITY
  return checked(
    Object.entries(legacy.seen)
      .filter(([, at]) => at > floor)
      .map(([id, at]): HitlMark => ({ kind: 'read', what: 'item', id, at }))
  )
}

const partsOf = <T,>(list: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

// ── storage, never during a render ─────────────────────────────────────────

const stored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}
const keep = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Private mode or a full store: this session still remembers.
  }
}
const drop = (key: string): void => {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Nothing to drop.
  }
}

// ── the store ──────────────────────────────────────────────────────────────

let seen: SeenBook = EMPTY_BOOK
/** The machine in scope was asked for its starting point. */
let asked = false
/** It could not say (an older build, or no such call here): the boot read's newest change stands in. */
let noCutoff = false
let bootHint: number | null = null
/** Which machine's turn this is: an answer for the last one is dropped. */
let turn = 0
/** The other machines' books, by machine id. */
const others = new Map<string, SeenBook>()
/** The machines whose old book was handed over (or is being) this session. */
const handedOver = new Set<string>()
/** Bumped at every change to any book: what a reader of several books keys its memo on. */
let version = 0
const listeners = new Set<() => void>()

/** The time faces are judged at (a snooze held until then): moved at every change and when a snooze runs out. */
let clock = 0
const clockListeners = new Set<() => void>()
let clockTimer: ReturnType<typeof setTimeout> | null = null

const allBooks = (): HitlBook[] => [seen.book, ...[...others.values()].map((other) => other.book)]

function disarm(): void {
  if (clockTimer !== null) clearTimeout(clockTimer)
  clockTimer = null
}

/** One timer, for the next snooze to run out, and only while somebody judges faces by the clock. */
function arm(): void {
  disarm()
  if (clockListeners.size === 0) return
  const now = Date.now()
  const ends = allBooks().map((book) => nextSnoozeEnd(book, now)).filter((at): at is number => at !== null)
  if (ends.length === 0) return
  clockTimer = setTimeout(() => {
    clockTimer = null
    tick()
  }, Math.max(0, Math.min(...ends) - now))
}

function tick(): void {
  clock = Date.now()
  for (const listener of clockListeners) listener()
  arm()
}

function told(): void {
  version += 1
  for (const listener of listeners) listener()
  if (clockListeners.size > 0) tick()
}

function setSeen(next: SeenBook): void {
  if (next === seen) return
  seen = next
  told()
}

const inScope = (machineId: string): boolean => machineScope().machineId === machineId.toLowerCase()

/** The starting point could not be had from the machine: the boot read's newest change, for this session. */
function settleFallback(): void {
  if (noCutoff && bootHint !== null) setSeen(withCutoff(seen, bootHint))
}

/** This device's old book of the machine in scope, handed to it once. */
async function handOverHere(mine: number, cutoff: number): Promise<void> {
  const key = bookKeyFor(machineScope().machineId)
  const legacy = readLegacyBook(stored(key))
  if (!legacy) {
    drop(OLD_BOOK_KEY)
    return
  }
  const send = apiNow()?.hitlMarks
  if (!send) return
  const marks = legacyMarks(legacy, cutoff)
  try {
    for (const part of partsOf(marks, HANDOVER_CHUNK)) await send(part)
  } catch (error) {
    console.error('The bar’s old book could not be handed to this machine; it is tried again next time:', error)
    return
  }
  drop(key)
  drop(OLD_BOOK_KEY)
  if (mine === turn && marks.length > 0) setSeen(foldSeen(seen, rowsOfMarks(marks, Date.now())))
}

/** The page's api, or none (the console between machines refuses to be asked). */
const apiNow = (): ReturnType<typeof cookrew> | null => {
  try {
    return cookrew()
  } catch {
    return null
  }
}

/** The machine's book, at boot: its starting point and its marks. One with none is asked for its starting point alone. */
function askCutoff(): void {
  if (asked) return
  asked = true
  const mine = turn
  const book = apiNow()?.hitlBook
  if (!book) return askCutoffOnly(mine)
  book().then(
    (raw) => {
      if (mine !== turn) return
      const answer = bookAnswerOf(raw)
      if (!answer) return askCutoffOnly(mine)
      setSeen(foldSeen(withCutoff(seen, answer.cutoff), answer.rows))
      void handOverHere(mine, answer.cutoff)
    },
    () => {
      if (mine === turn) askCutoffOnly(mine)
    }
  )
}

function askCutoffOnly(mine: number): void {
  const ask = apiNow()?.hitlCutoff
  if (!ask) {
    noCutoff = true
    settleFallback()
    return
  }
  ask().then(
    (cutoff) => {
      if (mine !== turn) return
      if (!isTime(cutoff)) {
        noCutoff = true
        settleFallback()
        return
      }
      setSeen(withCutoff(seen, cutoff))
      void handOverHere(mine, cutoff)
    },
    () => {
      if (mine !== turn) return
      noCutoff = true
      settleFallback()
    }
  )
}

function write(marks: readonly HitlMark[]): void {
  const valid = checked(marks)
  if (valid.length === 0) return
  setSeen(foldSeen(seen, rowsOfMarks(valid, Date.now())))
  const send = apiNow()?.hitlMarks
  if (!send) return
  send(valid).catch((error: unknown) => console.error('The HITL marks could not be written to this machine:', error))
}

// Another machine, another book: asked of it again, and the other machines' are
// read again too (the one entered is the live book now, never a second copy).
registerScopeState('bar seen', () => {
  turn += 1
  seen = EMPTY_BOOK
  asked = false
  noCutoff = false
  bootHint = null
  others.clear()
  handedOver.clear()
  told()
})

/** The machine in scope's book (BarGroups.tsx, hitl-artifacts.ts). */
export const barSeen = {
  get: (): SeenBook => seen,
  /** The first reader asks the machine for its starting point. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    askCutoff()
    return () => listeners.delete(listener)
  },
  /** Ask the machine in scope for its starting point, if not yet (a machine entered under a mounted bar: hitl-artifacts.ts). */
  ask: askCutoff,
  /** Its log rows, at boot and live (hitl-artifacts.ts). */
  fold: (rows: readonly BookRow[]): void => setSeen(foldSeen(seen, rows)),
  /** The boot read's newest change: the starting point only where the machine cannot say one. */
  booted(at: number): void {
    bootHint = at
    settleFallback()
  },
  /** The owner's marks: counted here at once, and written to the machine. */
  write,
  /** Looked at this artifact's change. */
  mark: (id: string, at: number): void => write([{ kind: 'read', what: 'item', id, at }])
}

// ── the other machines ─────────────────────────────────────────────────────

const otherOf = (machineId: string): SeenBook => {
  const id = machineId.toLowerCase()
  const held = others.get(id)
  if (held) return held
  const own = Number(stored(cutoffKeyFor(id)) ?? Number.NaN)
  // No starting point of its own yet: the old book's carries over (kept under its own key at the hand-over).
  const cutoff = Number.isFinite(own) ? own : (readLegacyBook(stored(bookKeyFor(id)))?.cutoff ?? null)
  const read: SeenBook = { cutoff, book: EMPTY_HITL_BOOK }
  others.set(id, read)
  return read
}

const setOther = (machineId: string, next: SeenBook): void => {
  const id = machineId.toLowerCase()
  if (others.get(id) === next) return
  others.set(id, next)
  told()
}

/** This device's old book of another machine, handed to it once a session; kept when it refuses. */
async function handOverThere(machineId: string): Promise<void> {
  const id = machineId.toLowerCase()
  if (handedOver.has(id)) return
  handedOver.add(id)
  const key = bookKeyFor(id)
  const legacy = readLegacyBook(stored(key))
  if (!legacy) return
  const { cutoff } = otherOf(id)
  for (const part of partsOf(legacyMarks(legacy, cutoff), HANDOVER_CHUNK)) {
    const answer = await callRemote(machineId, 'POST', 'api/hitl/marks', { marks: part })
    if (answer.status !== 200) return
  }
  if (cutoff !== null && stored(cutoffKeyFor(id)) === null) keep(cutoffKeyFor(id), String(cutoff))
  drop(key)
}

/**
 * ANOTHER MACHINE'S BOOK, BY ITS ID (phase 6: the bar holds what an agent did on
 * the account's other machines). The machine in scope is the live book itself.
 */
export const machineSeen = {
  get: (machineId: string): SeenBook => (inScope(machineId) ? seen : otherOf(machineId)),
  /** Its log rows, as its read brought them (remote-hitl.ts). */
  fold: (machineId: string, rows: readonly BookRow[]): void => {
    if (inScope(machineId)) barSeen.fold(rows)
    else setOther(machineId, foldSeen(otherOf(machineId), rows))
  },
  /** This device's starting point for it, set once by its first read: where it cannot say its own (an older build). */
  cutoff: (machineId: string, at: number): void => {
    if (inScope(machineId)) return
    const held = otherOf(machineId)
    if (held.cutoff !== null) return
    keep(cutoffKeyFor(machineId.toLowerCase()), String(at))
    setOther(machineId, withCutoff(held, at))
  },
  /** Its own starting point, as it answered (remote-hitl.ts · REMOTE_CUTOFF_ROUTE): over this device's, for this session. */
  machineCutoff: (machineId: string, at: number): void => {
    if (inScope(machineId)) return
    const held = otherOf(machineId)
    if (held.cutoff !== at) setOther(machineId, { ...held, cutoff: at })
  },
  /** The owner's marks on its faces: counted here at once, and written to that machine. */
  write: (machineId: string, marks: readonly HitlMark[]): void => {
    if (inScope(machineId)) return write(marks)
    const valid = checked(marks)
    if (valid.length === 0) return
    setOther(machineId, foldSeen(otherOf(machineId), rowsOfMarks(valid, Date.now())))
    void callRemote(machineId, 'POST', 'api/hitl/marks', { marks: valid })
  },
  mark: (machineId: string, id: string, at: number): void => machineSeen.write(machineId, [{ kind: 'read', what: 'item', id, at }]),
  handOver: handOverThere,
  /** Any book's change; asks no machine for anything. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  /** Changes with any change to any book. */
  version: (): number => version
}

export function useSeenBook(): SeenBook {
  return useSyncExternalStore(barSeen.subscribe, barSeen.get, () => EMPTY_BOOK)
}

/** The time the bar judges faces at: now, moved again when a snooze runs out (timer only while read). */
export const hitlClock = {
  get: (): number => clock,
  subscribe(listener: () => void): () => void {
    clockListeners.add(listener)
    clock = Date.now()
    arm()
    return () => {
      clockListeners.delete(listener)
      if (clockListeners.size === 0) disarm()
    }
  }
}

export function useHitlClock(): number {
  return useSyncExternalStore(hitlClock.subscribe, hitlClock.get, () => 0)
}
