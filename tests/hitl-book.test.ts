import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  agentHeld,
  asHitlMark,
  BOOK_WAITS_MAX,
  compactBook,
  EMPTY_HITL_BOOK,
  foldHitlBook,
  itemSeenAt,
  itemSnoozed,
  markOfRow,
  nextSnoozeEnd,
  parseHitlMarks,
  rowOfMark,
  SNOOZE_MS,
  type BookRow,
  type HitlMark
} from '../src/shared/hitl-book'
import { createHitlCutoff, readHitlBook, recordHitlMarks } from '../src/main/hitl-marks'
import type { CookrewEvent } from '../src/main/event-log'
import { remoteMachineCall, HITL_EVENTS_ROUTE } from '../src/shared/remote-machine-calls'

/**
 * THE HITL BOOK (owner 2026-12-05; design docs/hitl-clear-2026-12-05): what
 * the owner cleared or put off is the machine's, written to its activity log
 * as rows every surface folds the same way. Section 1's table, row by row.
 */

const rowOf = (mark: HitlMark, timestamp = 10_000): BookRow => ({ ...rowOfMark(mark), entityId: mark.id, actor: 'user', timestamp })
const fold = (...marks: HitlMark[]) => foldHitlBook(EMPTY_HITL_BOOK, marks.map((m) => rowOf(m)))

describe('marks: what a surface may write', () => {
  it('takes a read of an item or a wait, and a snooze of an agent or an item', () => {
    expect(asHitlMark({ kind: 'read', what: 'item', id: 'note-1', at: 5 })).toEqual({ kind: 'read', what: 'item', id: 'note-1', at: 5 })
    expect(asHitlMark({ kind: 'read', what: 'wait', id: 'a1', at: 5 })).not.toBeNull()
    expect(asHitlMark({ kind: 'snooze', what: 'agent', id: 'a1', at: 5, until: 6 })).not.toBeNull()
  })

  it('refuses a read of a reply (the tracker reads replies), a snooze that ends before its reason, odd ids and times', () => {
    expect(asHitlMark({ kind: 'read', what: 'reply', id: 'a1', at: 5 })).toBeNull()
    expect(asHitlMark({ kind: 'snooze', what: 'agent', id: 'a1', at: 5, until: 5 })).toBeNull()
    expect(asHitlMark({ kind: 'read', what: 'item', id: '../x y', at: 5 })).toBeNull()
    expect(asHitlMark({ kind: 'read', what: 'item', id: 'n', at: Number.NaN })).toBeNull()
    expect(asHitlMark({ kind: 'read', what: 'item', id: 'n', at: -1 })).toBeNull()
  })

  it('a write is a non-empty list of good marks, at most 200; one bad mark refuses the whole write', () => {
    const good = { kind: 'read', what: 'item', id: 'n', at: 1 }
    expect(parseHitlMarks({ marks: [good] })).toHaveLength(1)
    expect(parseHitlMarks({ marks: [] })).toBeNull()
    expect(parseHitlMarks({ marks: [good, { kind: 'nope' }] })).toBeNull()
    expect(parseHitlMarks({ marks: Array.from({ length: 201 }, () => good) })).toBeNull()
    expect(parseHitlMarks(null)).toBeNull()
  })

  it('a mark goes to the log and comes back the same', () => {
    const marks: HitlMark[] = [
      { kind: 'read', what: 'item', id: 'n', at: 3 },
      { kind: 'snooze', what: 'agent', id: 'a', at: 3, until: 9 }
    ]
    for (const m of marks) expect(markOfRow(rowOf(m))).toEqual(m)
    expect(markOfRow({ type: 'hitl.read', entityId: 'n', actor: 'user', timestamp: 1, details: '{not json' })).toBeNull()
    expect(markOfRow({ type: 'note.updated', entityId: 'n', actor: 'user', timestamp: 1 })).toBeNull()
  })
})

describe('artifact news: looked at, or changed by the owner', () => {
  it('a look clears the change it showed and nothing newer; the book only moves forward', () => {
    const book = fold({ kind: 'read', what: 'item', id: 'n', at: 50 }, { kind: 'read', what: 'item', id: 'n', at: 20 })
    expect(itemSeenAt(book, 'n')).toBe(50)
    expect(itemSeenAt(book, 'other')).toBe(Number.NEGATIVE_INFINITY)
  })

  it("the owner's own change of a note or a browser is a look; an agent's is not", () => {
    const book = foldHitlBook(EMPTY_HITL_BOOK, [
      { type: 'note.updated', entityId: 'mine', actor: 'user', timestamp: 70 },
      { type: 'browser.navigated', entityId: 'theirs', actor: 'agent', timestamp: 80 }
    ])
    expect(itemSeenAt(book, 'mine')).toBe(70)
    expect(itemSeenAt(book, 'theirs')).toBe(Number.NEGATIVE_INFINITY)
  })

  it('folding what says nothing new gives the same book back (no redraw)', () => {
    const book = fold({ kind: 'read', what: 'item', id: 'n', at: 50 })
    expect(foldHitlBook(book, [rowOf({ kind: 'read', what: 'item', id: 'n', at: 40 })])).toBe(book)
    expect(foldHitlBook(book, [{ type: 'terminal.recruited', entityId: 'x', actor: 'user', timestamp: 1 }])).toBe(book)
  })

  it('put off: held back until the snooze ends, or until the agent changes it again', () => {
    const book = fold({ kind: 'snooze', what: 'item', id: 'n', at: 100, until: 100 + SNOOZE_MS })
    expect(itemSnoozed(book, 'n', 100, 200)).toBe(true)
    expect(itemSnoozed(book, 'n', 100, 100 + SNOOZE_MS)).toBe(false)
    expect(itemSnoozed(book, 'n', 150, 200)).toBe(false)
  })
})

describe('agents: a wait dismissed, a face put off', () => {
  const waiting = { id: 'a', why: 'waiting' as const, since: 1000 }

  it('a dismissed wait is held back; the next wait (a new phaseSince) is not', () => {
    const book = fold({ kind: 'read', what: 'wait', id: 'a', at: 1000 })
    expect(agentHeld(book, waiting, 2000)).toBe(true)
    expect(agentHeld(book, { ...waiting, since: 3000 }, 4000)).toBe(false)
  })

  it('a wait dismissed does not hide a reply that comes after it', () => {
    const book = fold({ kind: 'read', what: 'wait', id: 'a', at: 1000 })
    expect(agentHeld(book, { id: 'a', why: 'reply', since: 1500 }, 2000)).toBe(false)
  })

  it('a face put off comes back when the snooze ends or something new happens', () => {
    const book = fold({ kind: 'snooze', what: 'agent', id: 'a', at: 1000, until: 5000 })
    expect(agentHeld(book, waiting, 4999)).toBe(true)
    expect(agentHeld(book, waiting, 5000)).toBe(false)
    expect(agentHeld(book, { id: 'a', why: 'reply', since: 1200 }, 2000)).toBe(false)
  })

  it('an agent whose phase has no known start is never held: its next wait could not be told from this one', () => {
    const book = fold({ kind: 'read', what: 'wait', id: 'a', at: 1000 })
    expect(agentHeld(book, { ...waiting, since: null }, 2000)).toBe(false)
  })

  it('the next snooze end is when a surface must look again', () => {
    const book = fold({ kind: 'snooze', what: 'agent', id: 'a', at: 1, until: 900 }, { kind: 'snooze', what: 'item', id: 'n', at: 1, until: 500 })
    expect(nextSnoozeEnd(book, 100)).toBe(500)
    expect(nextSnoozeEnd(book, 600)).toBe(900)
    expect(nextSnoozeEnd(book, 900)).toBeNull()
  })
})

describe('the machine half (hitl-marks.ts)', () => {
  it('writes each mark as the owner’s log row, placed where the card is', () => {
    const rows: CookrewEvent[] = []
    const n = recordHitlMarks([{ kind: 'read', what: 'item', id: 'n1', at: 5 }, { kind: 'read', what: 'wait', id: 'gone', at: 7 }], {
      place: (id) => (id === 'n1' ? { name: 'Plan', workspaceId: 'w1', workspaceName: 'Team' } : null),
      append: (e) => void rows.push(e),
      now: () => 42
    })
    expect(n).toBe(2)
    expect(rows[0]).toMatchObject({ type: 'hitl.read', entityId: 'n1', entityName: 'Plan', workspaceId: 'w1', actor: 'user', timestamp: 42 })
    expect(rows[1]).toMatchObject({ entityId: 'gone', entityName: '', workspaceId: '' })
    expect(foldHitlBook(EMPTY_HITL_BOOK, rows).waits.get('gone')).toBe(7)
  })

  it('the starting point is set once, at the newest change an agent made, and kept across restarts', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'hitl-cutoff-')), 'hitl-book.json')
    const log = [
      { type: 'note.updated', actor: 'agent', timestamp: 300 },
      { type: 'note.updated', actor: 'user', timestamp: 900 },
      { type: 'browser.created', actor: 'orch', timestamp: 500 }
    ] as CookrewEvent[]
    let asked = 0
    const first = createHitlCutoff({ file, query: () => (asked++, log) })
    expect(first()).toBe(500)
    expect(first()).toBe(500)
    const later = createHitlCutoff({ file, query: () => [{ type: 'note.updated', actor: 'agent', timestamp: 9999 } as CookrewEvent] })
    expect(later()).toBe(500)
    expect(asked).toBe(1)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('an unreadable file is set again; an empty log starts at 0', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'hitl-cutoff-')), 'hitl-book.json')
    writeFileSync(file, 'nonsense')
    expect(createHitlCutoff({ file, query: () => [] })()).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, cutoff: 0 })
  })
})

describe('other machines', () => {
  it('their marks come folded from their book, not out of the log read’s 300 rows; a mark may be written there — exactly that address', () => {
    expect(HITL_EVENTS_ROUTE).not.toContain('hitl.')
    expect(remoteMachineCall('POST', 'api/hitl/marks')).not.toBeNull()
    expect(remoteMachineCall('GET', 'api/hitl/marks')).toBeNull()
    expect(remoteMachineCall('GET', 'api/hitl/cutoff')).not.toBeNull()
    expect(remoteMachineCall('POST', 'api/hitl/cutoff')).toBeNull()
    expect(remoteMachineCall('GET', 'api/hitl/book')).not.toBeNull()
    expect(remoteMachineCall('POST', 'api/hitl/marks/../secrets')).toBeNull()
  })
})

describe('the book as one answer (GET /api/hitl/book)', () => {
  it('folds back to the same holds a full read gives: an old dismissed wait included, spent snoozes and pre-cutoff looks left out', () => {
    const rows = [
      rowOf({ kind: 'read', what: 'wait', id: 'old-wait', at: 5 }, 6),
      rowOf({ kind: 'read', what: 'item', id: 'before', at: 50 }, 60),
      rowOf({ kind: 'read', what: 'item', id: 'after', at: 150 }, 160),
      rowOf({ kind: 'snooze', what: 'agent', id: 'a', at: 100, until: 900 }, 170),
      rowOf({ kind: 'snooze', what: 'item', id: 'spent', at: 100, until: 200 }, 180),
      { type: 'note.updated', entityId: 'mine', actor: 'user', timestamp: 300 }
    ]
    const back = foldHitlBook(EMPTY_HITL_BOOK, compactBook(foldHitlBook(EMPTY_HITL_BOOK, rows), 100, 500))
    expect(agentHeld(back, { id: 'old-wait', why: 'waiting', since: 5 }, 500)).toBe(true)
    expect(itemSeenAt(back, 'after')).toBe(150)
    expect(itemSeenAt(back, 'mine')).toBe(300)
    expect(itemSeenAt(back, 'before')).toBe(Number.NEGATIVE_INFINITY)
    expect(agentHeld(back, { id: 'a', why: 'reply', since: 100 }, 500)).toBe(true)
    expect(back.snoozes.has('item:spent')).toBe(false)
  })

  it('carries at most the newest dismissed waits', () => {
    const rows = Array.from({ length: BOOK_WAITS_MAX + 5 }, (_, i) => rowOf({ kind: 'read', what: 'wait', id: `w${i}`, at: i + 1 }))
    const out = compactBook(foldHitlBook(EMPTY_HITL_BOOK, rows), 0, 0)
    expect(out).toHaveLength(BOOK_WAITS_MAX)
    expect(out.some((r) => r.entityId === 'w0')).toBe(false)
  })

  it('the machine reads its marks and the owner’s own changes, never news', () => {
    const asked: unknown[] = []
    const answer = readHitlBook({
      cutoff: () => 0,
      now: () => 10,
      query: (q) => (asked.push(q), [{ type: 'note.updated', entityId: 'n', actor: 'agent', timestamp: 5 } as CookrewEvent])
    })
    expect(answer).toEqual({ cutoff: 0, rows: [] })
    expect(asked[0]).toMatchObject({ types: expect.arrayContaining(['hitl.read', 'hitl.snoozed', 'note.updated']) })
  })
})
