import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  agentHeld,
  asHitlMark,
  compactBook,
  EMPTY_HITL_BOOK,
  foldHitlBook,
  itemSeenAt,
  itemSnoozed,
  MARKS_MAX,
  nextSnoozeEnd,
  rowOfMark,
  SNOOZE_MS,
  type BookRow,
  type HitlBook,
  type HitlMark
} from '../src/shared/hitl-book'

/**
 * WHAT THE OWNER CLEARED OR PUT OFF, READ ALIKE BY BOTH SIDES. The app (Go,
 * native/app/m17_hitl_book.go) writes the marks and folds the rows into the
 * faces on its bar; the daemon (main/hitl-marks.ts) checks the marks, writes
 * the rows, and hands its own fold back compacted. Apart, a question the owner
 * dismissed comes back or a new one stays hidden, with no words to say so.
 * fixtures/hitl-book-cases.json holds both; native/app/m17_hitl_cases_test.go
 * is its other reader. Rows are stored in the machine's log for good, so the
 * table is a promise to older rows as well. After adding a case:
 * HITL_CASES=write npx vitest run tests/hitl-book-cases.test.ts
 */

/** A face asked about: an artifact changed at `at`, or an agent that came to its phase then (null: nobody knows). */
interface Asked {
  readonly what: 'item' | 'waiting' | 'reply'
  readonly id: string
  readonly at: number | null
}

interface Case {
  readonly name: string
  readonly rows: readonly BookRow[]
  readonly now: number
  readonly cutoff: number
  /** The daemon's answer for these rows (compactBook). */
  readonly compact: readonly BookRow[]
  readonly asked: readonly (Asked & { readonly held: boolean })[]
  readonly nextSnoozeEnd: number | null
}

interface Table {
  readonly limits: { readonly snoozeMs: number; readonly marksMax: number }
  /** What a client may send, and the row it becomes; null where it is refused. */
  readonly marks: readonly { readonly name: string; readonly raw: unknown; readonly row: { readonly type: string; readonly entityId: string; readonly details: string } | null }[]
  readonly cases: readonly Case[]
}

const FILE = path.join(__dirname, 'fixtures', 'hitl-book-cases.json')

const markOf = (raw: unknown): Table['marks'][number]['row'] => {
  const mark = asHitlMark(raw)
  return mark === null ? null : { ...rowOfMark(mark), entityId: mark.id }
}

const held = (book: HitlBook, face: Asked, now: number): boolean =>
  face.what === 'item'
    ? face.at !== null && (itemSeenAt(book, face.id) >= face.at || itemSnoozed(book, face.id, face.at, now))
    : agentHeld(book, { id: face.id, why: face.what, since: face.at }, now)

const answered = (c: Omit<Case, 'compact' | 'asked' | 'nextSnoozeEnd'> & { readonly asked: readonly Asked[] }): Case => {
  const book = foldHitlBook(EMPTY_HITL_BOOK, c.rows)
  return {
    name: c.name,
    rows: c.rows,
    now: c.now,
    cutoff: c.cutoff,
    compact: compactBook(book, c.cutoff, c.now),
    asked: c.asked.map(({ what, id, at }) => ({ what, id, at, held: held(book, { what, id, at }, c.now) })),
    nextSnoozeEnd: nextSnoozeEnd(book, c.now)
  }
}

const row = (type: string, entityId: string, timestamp: number, details?: string, actor = 'user'): BookRow => ({ type, entityId, actor, timestamp, ...(details === undefined ? {} : { details }) })
const said = (mark: HitlMark, timestamp = mark.at + 1): BookRow => ({ ...rowOfMark(mark), entityId: mark.id, actor: 'user', timestamp })
const read = (what: 'item' | 'wait', id: string, at: number): HitlMark => ({ kind: 'read', what, id, at })
const snooze = (what: 'agent' | 'item', id: string, at: number, until: number): HitlMark => ({ kind: 'snooze', what, id, at, until })
const at = (what: Asked['what'], id: string, ...times: (number | null)[]): Asked[] => times.map((time) => ({ what, id, at: time }))

const MARKS: readonly (readonly [string, unknown])[] = [
  ['an artifact looked at', read('item', 'note-1', 1796031256498)],
  ['a wait dismissed', read('wait', 'a:1', 0.5)],
  ['an agent put off', snooze('agent', 'a_2', 7, 1796031256498)],
  ['an artifact put off', snooze('item', 'n.3', 0, 1)],
  ['a time that is not one', { kind: 'read', what: 'item', id: 'n', at: -1 }],
  ['a time in words', { kind: 'read', what: 'item', id: 'n', at: '5' }],
  ['put off until it began', { kind: 'snooze', what: 'agent', id: 'a', at: 5, until: 5 }],
  ['put off with no end', { kind: 'snooze', what: 'agent', id: 'a', at: 5 }],
  ['an agent cannot be looked at', { kind: 'read', what: 'agent', id: 'a', at: 5 }],
  ['a wait cannot be put off', { kind: 'snooze', what: 'wait', id: 'a', at: 5, until: 9 }],
  ['an id with a space', { kind: 'read', what: 'item', id: 'a b', at: 5 }],
  ['no id', { kind: 'read', what: 'item', id: '', at: 5 }],
  ['an id of 201', { kind: 'read', what: 'item', id: 'x'.repeat(201), at: 5 }]
]

const CASES: readonly Parameters<typeof answered>[0][] = [
  { name: 'nothing said', rows: [], now: 100, cutoff: 0, asked: [...at('item', 'n', 0, 5), ...at('waiting', 'a', 5), ...at('reply', 'a', 5)] },
  { name: 'a look clears that change and older ones', rows: [said(read('item', 'n', 10))], now: 100, cutoff: 0, asked: [...at('item', 'n', 9, 10, 11), ...at('item', 'other', 10)] },
  { name: 'an older look after a newer one takes nothing back', rows: [said(read('item', 'n', 10), 50), said(read('item', 'n', 4), 60)], now: 100, cutoff: 0, asked: at('item', 'n', 4, 10, 11) },
  { name: 'a dismissed wait is that wait only, never a reply', rows: [said(read('wait', 'a', 10))], now: 100, cutoff: 0, asked: [...at('waiting', 'a', 10, 11, null), ...at('reply', 'a', 10)] },
  { name: 'put off holds both phases until its end', rows: [said(snooze('agent', 'a', 10, 60))], now: 59, cutoff: 0, asked: [...at('waiting', 'a', 10, 11), ...at('reply', 'a', 9, 10, 11, null)] },
  { name: 'put off is over at its end', rows: [said(snooze('agent', 'a', 10, 60))], now: 60, cutoff: 0, asked: at('reply', 'a', 10) },
  { name: 'the later word on one face counts, a shorter one too', rows: [said(snooze('item', 'n', 10, 90), 20), said(snooze('item', 'n', 10, 40), 30)], now: 50, cutoff: 0, asked: at('item', 'n', 10) },
  { name: 'an agent and an artifact of one id are two faces', rows: [said(snooze('agent', 'x:1', 10, 90)), said(read('item', 'x:1', 3))], now: 50, cutoff: 0, asked: [...at('reply', 'x:1', 10), ...at('item', 'x:1', 3, 10)] },
  { name: "the owner's own change is a look; an agent's is news", rows: [row('note.updated', 'n', 20), row('browser.navigated', 'b', 20, undefined, 'agent'), row('note.deleted', 'd', 20)], now: 100, cutoff: 0, asked: [...at('item', 'n', 20, 21), ...at('item', 'b', 20), ...at('item', 'd', 20)] },
  { name: 'rows out of order are read by their time', rows: [said(snooze('item', 'n', 10, 40), 30), said(snooze('item', 'n', 10, 90), 20)], now: 50, cutoff: 0, asked: at('item', 'n', 10) },
  {
    name: 'rows that say nothing',
    rows: [row('hitl.read', 'n', 1), row('hitl.read', 'n', 2, 'not json'), row('hitl.read', 'n', 3, '[1,2]'), row('hitl.read', 'n', 4, 'null'), row('hitl.read', 'n', 5, '{"what":"item","at":5} more'), row('hitl.read', 'n', 6, '{"what":"item","at":1e400}'), row('hitl.snoozed', 'n', 7, '{"what":"item","at":5}'), row('hitl.read', 'bad id', 8, '{"what":"item","at":5}')],
    now: 100,
    cutoff: 0,
    asked: at('item', 'n', 0, 5)
  },
  { name: "a row's own id and kind win over its details", rows: [row('hitl.read', 'n', 1, '{"what":"item","at":5,"id":"other","kind":"snooze"}')], now: 100, cutoff: 0, asked: [...at('item', 'n', 5), ...at('item', 'other', 5)] },
  {
    name: 'the compacted answer leaves out what no longer matters',
    rows: [said(read('item', 'old', 10)), said(read('item', 'new', 30)), said(snooze('agent', 'done', 5, 50)), said(snooze('agent', 'on', 5, 500)), said(read('wait', 'a', 7))],
    now: 100,
    cutoff: 20,
    asked: [...at('item', 'new', 30, 31), ...at('reply', 'done', 5), ...at('reply', 'on', 5), ...at('waiting', 'a', 7, 8)]
  }
]

const table = (): Table => ({
  limits: { snoozeMs: SNOOZE_MS, marksMax: MARKS_MAX },
  marks: MARKS.map(([name, raw]) => ({ name, raw, row: markOf(raw) })),
  cases: CASES.map(answered)
})

if (process.env.HITL_CASES === 'write') writeFileSync(FILE, `${JSON.stringify(table(), null, 1)}\n`)

const kept = JSON.parse(readFileSync(FILE, 'utf8')) as Table

describe('the HITL book, as native/app/m17_hitl_book.go reads it', () => {
  it('keeps the limits', () => expect(kept.limits).toEqual({ snoozeMs: SNOOZE_MS, marksMax: MARKS_MAX }))

  it.each(kept.marks.map((m) => [m.name, m] as const))('a mark: %s', (_name, m) => {
    expect(markOf(m.raw)).toEqual(m.row)
  })

  it.each(kept.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(answered(c)).toEqual(c)
    // What the daemon hands back says the same about every face as the rows it was made from.
    const again = foldHitlBook(EMPTY_HITL_BOOK, c.compact)
    expect(c.asked.map((face) => held(again, face, c.now))).toEqual(c.asked.map((face) => face.held))
  })
})
