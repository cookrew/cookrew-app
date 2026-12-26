// THE LINEAGE IS APPEND-ONLY, AND ITS DURABLE COPY IS ATOMIC.
//
// 2026-09-06, fourth recurrence of "I lost my checkpoints": the lineage was
// capped at SESSION_LINEAGE_CAP = 20 and `slice(len - CAP)` DROPPED the oldest
// session id on every rebind past it. The owner's busiest card (Conductor,
// Cookrew Dev) was sitting at exactly 20, so the next compact would have made
// a whole transcript — and every checkpoint in it — unreachable from the rail,
// silently and with no error anywhere.
//
// These are the gates for the fix:
//   L1  25 rebinds, none lost — node array AND the durable spill
//   L2  the spill write is atomic: a crash between temp-write and rename
//       leaves the previous chain intact, and two interleaved appends both
//       survive (the merge re-reads INSIDE the lock)
//   L3  appending an id already recorded is a no-op (idempotent)
//   L4  migration: a node at the old cap gains a spill of what it has, and
//       nothing is rewritten destructively

import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LineageSpill, SPILLS_KEPT } from '../src/main/lineage-spill'
import { withSessionLineage } from '../src/main/session-lineage'
import { unionLineage } from '../src/shared/lineage-spill-format.mjs'

const TERMINAL = '0bd65d5f-89c5-4406-a043-edb01d10bfe8'
const sid = (n: number): string =>
  `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`

function freshDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'lineage-spill-'))
}

/** One rebind through the real choke point, spilled the way the store does. */
function rebind(
  spill: LineageSpill,
  node: { claudeSessionId?: string | null; sessionLineage?: string[] },
  next: string
): { claudeSessionId?: string | null; sessionLineage?: string[] } {
  const patch = withSessionLineage(node, next)
  spill.record(TERMINAL, [...(patch.sessionLineage ?? []), patch.claudeSessionId ?? ''])
  return patch
}

describe('L1 — 25 rebinds past the old cap and not one id is lost', () => {
  it('keeps every id on the node array (append-only, no slice)', () => {
    const spill = new LineageSpill(freshDir())
    let node: { claudeSessionId?: string | null; sessionLineage?: string[] } = {
      claudeSessionId: sid(0),
      sessionLineage: []
    }
    for (let i = 1; i <= 25; i++) node = rebind(spill, node, sid(i))

    expect(node.claudeSessionId).toBe(sid(25))
    expect(node.sessionLineage).toHaveLength(25)
    expect(node.sessionLineage?.[0]).toBe(sid(0)) // the id the cap used to eat
    expect(node.sessionLineage?.at(-1)).toBe(sid(24))
  })

  it('and every id is in the durable spill, in order, with when it was bound', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    let node: { claudeSessionId?: string | null; sessionLineage?: string[] } = {
      claudeSessionId: sid(0),
      sessionLineage: []
    }
    for (let i = 1; i <= 25; i++) node = rebind(spill, node, sid(i))

    const record = spill.read(TERMINAL)
    expect(record?.ids).toHaveLength(26)
    expect(record?.ids[0]).toBe(sid(0))
    expect(record?.ids.at(-1)).toBe(sid(25))
    for (const id of record?.ids ?? []) expect(typeof record?.boundAt[id]).toBe('string')

    // The union the rail reads is complete from either side alone.
    expect(unionLineage(spill.idsOf(TERMINAL), node.sessionLineage ?? [])).toHaveLength(26)
    expect(spill.reachable(TERMINAL, node)).toHaveLength(26)
  })

  it('one file per node, 0600, and nothing else left behind', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1), sid(2)])
    expect(readdirSync(dir)).toEqual([`${TERMINAL}.json`])
    const body = JSON.parse(readFileSync(path.join(dir, `${TERMINAL}.json`), 'utf8'))
    expect(body.ids).toEqual([sid(1), sid(2)])
  })
})

describe('L2 — the durable write is atomic', () => {
  it('a crash between the temp write and the rename leaves the old chain readable', () => {
    const dir = freshDir()
    const good = new LineageSpill(dir)
    good.record(TERMINAL, [sid(1), sid(2)])

    const crashing = new LineageSpill(dir, {
      rename: () => {
        throw new Error('simulated crash before rename')
      }
    })
    const result = crashing.record(TERMINAL, [sid(3)])
    expect(result.ok).toBe(false)

    // The previous chain is intact and parseable — never a half-written file.
    expect(good.idsOf(TERMINAL)).toEqual([sid(1), sid(2)])
    expect(existsSync(path.join(dir, `${TERMINAL}.json.tmp`))).toBe(false)
  })

  it('two interleaved appends both survive — the merge re-reads inside the lock', () => {
    const dir = freshDir()
    const file = path.join(dir, `${TERMINAL}.json`)
    const first = new LineageSpill(dir)
    first.record(TERMINAL, [sid(1)])

    // A competing writer lands AFTER our read would have been taken and
    // BEFORE our merge: the classic lost update. The merge must see it.
    const racing = new LineageSpill(dir, {
      beforeMerge: () => {
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            terminalId: TERMINAL,
            ids: [sid(1), sid(9)],
            boundAt: {}
          })
        )
      }
    })
    racing.record(TERMINAL, [sid(2)])

    expect(first.idsOf(TERMINAL)).toEqual([sid(1), sid(9), sid(2)])
  })

  it('a corrupt file is never the reason an id is dropped — it is rebuilt around', () => {
    const dir = freshDir()
    writeFileSync(path.join(dir, `${TERMINAL}.json`), '{ this is not json')
    const spill = new LineageSpill(dir)
    expect(spill.idsOf(TERMINAL)).toEqual([])
    expect(spill.record(TERMINAL, [sid(4)]).ok).toBe(true)
    expect(spill.idsOf(TERMINAL)).toEqual([sid(4)])
  })

  it('refuses a terminal id that is not a plain node id (no path escape)', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    expect(spill.record('../../etc/passwd', [sid(1)]).ok).toBe(false)
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('L3 — appending is idempotent', () => {
  it('re-recording the same chain writes nothing new', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1), sid(2)])
    const before = readFileSync(path.join(dir, `${TERMINAL}.json`), 'utf8')
    const again = spill.record(TERMINAL, [sid(1), sid(2)])
    expect(again.ok).toBe(true)
    expect(again.appended).toEqual([])
    expect(readFileSync(path.join(dir, `${TERMINAL}.json`), 'utf8')).toBe(before)
  })

  it('withSessionLineage never records the same id twice', () => {
    const node = { claudeSessionId: sid(2), sessionLineage: [sid(1), sid(2)] }
    // A rebind back to an id already on the chain (a fork that returns, a
    // re-resolve) must not grow the array with a duplicate.
    const patch = withSessionLineage(node, sid(3))
    expect(patch.sessionLineage).toEqual([sid(1), sid(2)])
  })
})

describe('L4 — migration seeds the spill from what the node already has', () => {
  it('a node at the old cap gains a spill of its 20 ids on first read', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    const atCap = Array.from({ length: 20 }, (_, i) => sid(i))
    const node = { claudeSessionId: sid(20), sessionLineage: atCap }

    expect(existsSync(path.join(dir, `${TERMINAL}.json`))).toBe(false)
    const reachable = spill.reachable(TERMINAL, node)
    expect(reachable).toHaveLength(21)
    expect(spill.idsOf(TERMINAL)).toEqual([...atCap, sid(20)])
  })

  it('migration never rewrites destructively — an existing spill only grows', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(90), sid(91)]) // ids the node no longer carries
    const node = { claudeSessionId: sid(20), sessionLineage: [sid(19)] }

    expect(spill.reachable(TERMINAL, node)).toEqual([sid(90), sid(91), sid(19), sid(20)])
    expect(spill.idsOf(TERMINAL)).toEqual([sid(90), sid(91), sid(19), sid(20)])
  })
})

// The rail asks for a card's chain with every answer. Each ask read and parsed the record twice;
// 245 asks in a row, one for every agent at rest as a window opens, were 104 ms of the daemon's
// thread (2026-12-26). The claim is structural: the SAME record while the file is the same, a new
// one the moment it is not, whichever of the three things a file says of itself has moved.
describe('L5 — a record is parsed once while its file stands as it was', () => {
  const fileOf = (dir: string, id: string = TERMINAL): string => path.join(dir, `${id}.json`)
  /** One moment for a file's time, so that a test moves one thing at a time. */
  const AT = new Date('2026-01-01T00:00:00.000Z')

  it('answers the same record while nothing wrote, and a new one after an append', () => {
    const spill = new LineageSpill(freshDir())
    spill.record(TERMINAL, [sid(1), sid(2)])
    const first = spill.read(TERMINAL)
    expect(first?.ids).toEqual([sid(1), sid(2)])
    // Identity, not equality: equal records could have been parsed twice.
    expect(spill.read(TERMINAL)).toBe(first)
    expect(spill.idsOf(TERMINAL)).toBe(first?.ids)

    expect(spill.record(TERMINAL, [sid(3)]).appended).toEqual([sid(3)])
    const second = spill.read(TERMINAL)
    expect(second).not.toBe(first)
    expect(second?.ids).toEqual([sid(1), sid(2), sid(3)])
    // What a caller still holds is what it read.
    expect(first?.ids).toEqual([sid(1), sid(2)])
  })

  it('the chain asked for right after a rebind holds the new id', () => {
    const spill = new LineageSpill(freshDir())
    expect(spill.reachable(TERMINAL, { claudeSessionId: sid(1), sessionLineage: [] })).toEqual([sid(1)])
    expect(spill.reachable(TERMINAL, { claudeSessionId: sid(2), sessionLineage: [sid(1)] })).toEqual([sid(1), sid(2)])
    expect(spill.reachable(TERMINAL, { claudeSessionId: sid(2), sessionLineage: [sid(1)] })).toEqual([sid(1), sid(2)])
  })

  it('is shared and cannot be written into: a reader that tries fails loudly', () => {
    const spill = new LineageSpill(freshDir())
    spill.record(TERMINAL, [sid(1)])
    const record = spill.read(TERMINAL)
    expect(Object.isFrozen(record)).toBe(true)
    expect(() => record?.ids.push(sid(9))).toThrow(TypeError)
    expect(() => {
      ;(record as { boundAt: Record<string, string> }).boundAt[sid(9)] = 'now'
    }).toThrow(TypeError)
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1)])
  })

  it('a card with no record reads as none every time, and has one from its first write', () => {
    const spill = new LineageSpill(freshDir())
    expect(spill.read(TERMINAL)).toBeNull()
    expect(spill.read(TERMINAL)).toBeNull()
    spill.record(TERMINAL, [sid(1)])
    expect(spill.read(TERMINAL)?.ids).toEqual([sid(1)])
  })

  it('sees another writer: a file put in its place with the same size and the same time', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1), sid(2)])
    utimesSync(fileOf(dir), AT, AT)
    const before = spill.read(TERMINAL)
    const other = readFileSync(fileOf(dir), 'utf8').replaceAll(sid(2), sid(9))
    writeFileSync(`${fileOf(dir)}.other`, other)
    utimesSync(`${fileOf(dir)}.other`, AT, AT)
    renameSync(`${fileOf(dir)}.other`, fileOf(dir))
    expect(spill.read(TERMINAL)).not.toBe(before)
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1), sid(9)])
  })

  it('sees a write in place that changed the size and put the time back', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1)])
    utimesSync(fileOf(dir), AT, AT)
    spill.read(TERMINAL)
    writeFileSync(fileOf(dir), JSON.stringify({ version: 1, terminalId: TERMINAL, ids: [sid(1), sid(2)], boundAt: {} }))
    utimesSync(fileOf(dir), AT, AT)
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1), sid(2)])
  })

  it('sees a write in place of the same size at another time', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1), sid(2)])
    utimesSync(fileOf(dir), AT, AT)
    spill.read(TERMINAL)
    writeFileSync(fileOf(dir), readFileSync(fileOf(dir), 'utf8').replaceAll(sid(2), sid(9)))
    utimesSync(fileOf(dir), AT, new Date(AT.getTime() + 1_000))
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1), sid(9)])
  })

  it('takes the stat before it reads: a write that lands after the read is read the next time', () => {
    const dir = freshDir()
    let between: (() => void) | null = null
    const spill = new LineageSpill(dir, { afterRead: () => between?.() })
    spill.record(TERMINAL, [sid(1)])
    // Another writer lands after this read took the file and before it keeps the record. Kept
    // beside a stat taken AFTER the read, the old record would stand as what the new file says.
    const writer = new LineageSpill(dir)
    between = () => {
      between = null
      writer.record(TERMINAL, [sid(2)])
    }
    expect(spill.read(TERMINAL)?.ids).toEqual([sid(1)])
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1), sid(2)])
  })

  it('a record that went is none, not the one remembered', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    spill.record(TERMINAL, [sid(1)])
    expect(spill.read(TERMINAL)?.ids).toEqual([sid(1)])
    renameSync(fileOf(dir), `${fileOf(dir)}.gone`)
    expect(spill.read(TERMINAL)).toBeNull()
  })

  it('a corrupt file reads as the empty record, and the write that repairs it is read afresh', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    writeFileSync(fileOf(dir), '{ torn')
    expect(spill.read(TERMINAL)?.ids).toEqual([])
    spill.record(TERMINAL, [sid(1)])
    expect(spill.idsOf(TERMINAL)).toEqual([sid(1)])
  })

  it('keeps a bounded number of records: the one kept longest is parsed again', () => {
    const dir = freshDir()
    const spill = new LineageSpill(dir)
    const card = (n: number): string => `card-${n}`
    for (let n = 0; n <= SPILLS_KEPT; n += 1) {
      writeFileSync(fileOf(dir, card(n)), JSON.stringify({ version: 1, terminalId: card(n), ids: [sid(n)], boundAt: {} }))
    }
    const first = spill.read(card(0))
    const second = spill.read(card(1))
    for (let n = 2; n <= SPILLS_KEPT; n += 1) spill.read(card(n))
    // One more than it keeps was read since: the first is gone, the second still held.
    expect(spill.read(card(1))).toBe(second)
    const again = spill.read(card(0))
    expect(again).not.toBe(first)
    expect(again).toEqual(first)
  })
})
