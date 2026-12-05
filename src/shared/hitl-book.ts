/**
 * THE HITL BOOK: WHAT THE OWNER CLEARED OR PUT OFF, ON THE MACHINE (owner,
 * 2026-12-05; design docs/hitl-clear-2026-12-05). The bar's two groups are a
 * notification shade: a face stays until its reason is handled. What the owner
 * did about a face is written to the machine's activity log as a row, so every
 * surface (the desktop window, MyGo, a phone, another machine's bar) folds the
 * same rows and agrees, and the notifications come down with them.
 *
 *   hitl.read     an artifact looked at (up to the change it showed), or a
 *                 waiting agent's wait dismissed (that wait only)
 *   hitl.snoozed  a face put off: back at `until`, or sooner when its reason
 *                 changes (a new wait, a new reply, a new change)
 *
 * A reply's read state is the tracker's (POST /api/terminal/:id/seen), never a
 * row here. The owner's own change of a note or a browser is a look too: what
 * you did yourself is not news to you.
 *
 * `at` is the reason's own time, on that machine's clock: an artifact's change
 * time, an agent's `phaseSince` (shared/fleet.ts) as the fleet says it. A mark
 * clears the reason it names and nothing newer.
 *
 * Pure: the tests own the clock.
 */

export const HITL_READ = 'hitl.read'
export const HITL_SNOOZED = 'hitl.snoozed'
export const HITL_BOOK_TYPES: readonly string[] = [HITL_READ, HITL_SNOOZED]
/** How long a snooze holds a face back when nothing new happens to it. */
export const SNOOZE_MS = 30 * 60_000
/** At most this many marks in one write (a clear-all of a long stack). */
export const MARKS_MAX = 200
/** Past this many entries of a kind, the oldest are forgotten. */
const KEPT = 2000

/** The owner's changes of a card, which count as a look (the agent's are news: zoom/hitl-artifacts.ts). */
const OWN_CHANGES: ReadonlySet<string> = new Set(['note.created', 'note.updated', 'browser.created', 'browser.navigated'])
const OWNER = 'user'

export type HitlMark =
  | { readonly kind: 'read'; readonly what: 'item' | 'wait'; readonly id: string; readonly at: number }
  | { readonly kind: 'snooze'; readonly what: 'agent' | 'item'; readonly id: string; readonly at: number; readonly until: number }

export interface Snooze {
  readonly at: number
  readonly until: number
}

export interface HitlBook {
  /** artifact id → the newest change looked at. */
  readonly items: ReadonlyMap<string, number>
  /** agent id → the wait (its phaseSince) dismissed. */
  readonly waits: ReadonlyMap<string, number>
  /** `agent:<id>` | `item:<id>` → put off until, for the reason at `at`. */
  readonly snoozes: ReadonlyMap<string, Snooze>
}

export const EMPTY_HITL_BOOK: HitlBook = Object.freeze({ items: new Map(), waits: new Map(), snoozes: new Map() })

export const snoozeKey = (what: 'agent' | 'item', id: string): string => `${what}:${id}`

const ID = /^[A-Za-z0-9_:.-]{1,200}$/
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A mark as a client sent it, checked field by field; null for anything else. */
export function asHitlMark(raw: unknown): HitlMark | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID.test(r.id) || !isTime(r.at)) return null
  if (r.kind === 'read' && (r.what === 'item' || r.what === 'wait')) return { kind: 'read', what: r.what, id: r.id, at: r.at }
  if (r.kind === 'snooze' && (r.what === 'agent' || r.what === 'item') && isTime(r.until) && r.until > r.at) {
    return { kind: 'snooze', what: r.what, id: r.id, at: r.at, until: r.until }
  }
  return null
}

/** A write's marks: `{ marks: [...] }`, each checked; null when the body is not one or holds too many. */
export function parseHitlMarks(body: unknown): HitlMark[] | null {
  const list = typeof body === 'object' && body !== null ? (body as { marks?: unknown }).marks : undefined
  if (!Array.isArray(list) || list.length === 0 || list.length > MARKS_MAX) return null
  const marks = list.map(asHitlMark)
  return marks.every((m): m is HitlMark => m !== null) ? marks : null
}

/** The log row's type and its details for a mark (event-log.ts · CookrewEvent.details: metadata only). */
export function rowOfMark(mark: HitlMark): { type: string; details: string } {
  if (mark.kind === 'read') return { type: HITL_READ, details: JSON.stringify({ what: mark.what, at: mark.at }) }
  return { type: HITL_SNOOZED, details: JSON.stringify({ what: mark.what, at: mark.at, until: mark.until }) }
}

export interface BookRow {
  readonly type: string
  readonly entityId: string
  readonly actor: string
  readonly timestamp: number
  readonly details?: string
}

/** The mark a log row carries, else null. */
export function markOfRow(row: BookRow): HitlMark | null {
  if (row.type !== HITL_READ && row.type !== HITL_SNOOZED) return null
  let details: unknown = null
  try {
    details = row.details ? JSON.parse(row.details) : null
  } catch {
    return null
  }
  if (typeof details !== 'object' || details === null) return null
  return asHitlMark({ ...(details as Record<string, unknown>), id: row.entityId, kind: row.type === HITL_READ ? 'read' : 'snooze' })
}

const forward = (map: ReadonlyMap<string, number>, id: string, at: number): ReadonlyMap<string, number> | null =>
  (map.get(id) ?? Number.NEGATIVE_INFINITY) >= at ? null : trimmed(new Map([...map].filter(([k]) => k !== id)).set(id, at))

function trimmed<V>(map: Map<string, V>): Map<string, V> {
  while (map.size > KEPT) map.delete(map.keys().next().value as string)
  return map
}

/** The book with these log rows in; the same book back when none of them says anything new. */
export function foldHitlBook(book: HitlBook, rows: readonly BookRow[]): HitlBook {
  let next = book
  for (const row of [...rows].sort((a, b) => a.timestamp - b.timestamp)) {
    if (OWN_CHANGES.has(row.type) && row.actor === OWNER) {
      const items = forward(next.items, row.entityId, row.timestamp)
      if (items) next = { ...next, items }
      continue
    }
    const mark = markOfRow(row)
    if (!mark) continue
    if (mark.kind === 'read') {
      const key = mark.what === 'item' ? 'items' : 'waits'
      const moved = forward(next[key], mark.id, mark.at)
      if (moved) next = { ...next, [key]: moved }
      continue
    }
    const key = snoozeKey(mark.what, mark.id)
    const held = next.snoozes.get(key)
    if (held && held.at === mark.at && held.until === mark.until) continue
    const snoozes = trimmed(new Map([...next.snoozes].filter(([k]) => k !== key)).set(key, { at: mark.at, until: mark.until }))
    next = { ...next, snoozes }
  }
  return next
}

/** An artifact's change the owner already looked at (or made themselves). */
export const itemSeenAt = (book: HitlBook, id: string): number => book.items.get(id) ?? Number.NEGATIVE_INFINITY

const snoozed = (book: HitlBook, key: string, at: number, now: number): boolean => {
  const s = book.snoozes.get(key)
  return s !== undefined && s.at >= at && now < s.until
}

/** Is this artifact's face held back now: put off, and nothing changed since. */
export const itemSnoozed = (book: HitlBook, id: string, at: number, now: number): boolean => snoozed(book, snoozeKey('item', id), at, now)

export interface AgentReason {
  readonly id: string
  readonly why: 'waiting' | 'reply'
  /** When it came to this phase (fleet phaseSince); null when no one knows. */
  readonly since: number | null
}

/**
 * Is this agent's face held back now: its wait dismissed, or the face put
 * off, with nothing new since. An agent whose phase has no known start is
 * never held: its next wait could not be told from this one.
 */
export function agentHeld(book: HitlBook, agent: AgentReason, now: number): boolean {
  if (agent.since === null) return false
  if (agent.why === 'waiting' && (book.waits.get(agent.id) ?? Number.NEGATIVE_INFINITY) >= agent.since) return true
  return snoozed(book, snoozeKey('agent', agent.id), agent.since, now)
}

/** When the next snooze runs out after `now` (a surface redraws then); null for none. */
export function nextSnoozeEnd(book: HitlBook, now: number): number | null {
  let soonest: number | null = null
  for (const s of book.snoozes.values()) if (s.until > now && (soonest === null || s.until < soonest)) soonest = s.until
  return soonest
}

/** At most this many dismissed waits a book read carries, the newest. */
export const BOOK_WAITS_MAX = 200

/**
 * THE BOOK AS ONE ANSWER (GET /api/hitl/book). A surface's boot window of the
 * log may not reach back to an old dismissed wait, and another machine's log
 * read is shared with its artifact changes; so the machine folds its own
 * marks and hands back only what still matters, as rows every surface folds
 * with foldHitlBook: looks at changes after the starting point, the newest
 * dismissed waits, and the snoozes still running.
 */
export function compactBook(book: HitlBook, cutoff: number, now: number): BookRow[] {
  const rowFor = (mark: HitlMark): BookRow => ({ ...rowOfMark(mark), entityId: mark.id, actor: 'user', timestamp: mark.at })
  const items = [...book.items].filter(([, at]) => at > cutoff).map(([id, at]) => rowFor({ kind: 'read', what: 'item', id, at }))
  const waits = [...book.waits]
    .sort((a, b) => b[1] - a[1])
    .slice(0, BOOK_WAITS_MAX)
    .map(([id, at]) => rowFor({ kind: 'read', what: 'wait', id, at }))
  const snoozes = [...book.snoozes]
    .filter(([, s]) => s.until > now)
    .flatMap(([key, s]) => {
      const cut = key.indexOf(':')
      const what = key.slice(0, cut)
      return what === 'agent' || what === 'item' ? [rowFor({ kind: 'snooze', what, id: key.slice(cut + 1), at: s.at, until: s.until })] : []
    })
  return [...items, ...waits, ...snoozes]
}
