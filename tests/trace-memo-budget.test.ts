import { describe, expect, it } from 'vitest'
import { evictOverBudget } from '../src/main/trace'
import { evictCheapest, rereadWorth } from '../src/main/trace-memo'

/**
 * The trace memo held the PARSED LINES of every session file it ever read —
 * capped by COUNT (128 files), never by size. Session files run to 90MB
 * (parsers re-run over the whole line array on append, so the raw lines are
 * load-bearing), and 128 × that is the "application memory" exhaustion: a
 * reader who browses a dozen heavyweight transcripts pins gigabytes that
 * nothing releases. Eviction is now byte-budgeted too — but the newest
 * entries always survive, because evicting the live polled file would turn
 * every rail poll into a full re-read of the biggest file on the machine,
 * the exact O(n²) this cache exists to prevent.
 */

const fill = (sizes: number[]): Map<string, number> =>
  new Map(sizes.map((bytes, i) => [`f${i}`, bytes]))

const size = (bytes: number): number => bytes

describe('the trace memo budget', () => {
  it('evicts oldest beyond the count cap, as before', () => {
    const map = fill([1, 1, 1, 1])
    evictOverBudget(map, size, { maxCount: 3, maxBytes: Infinity, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['f1', 'f2', 'f3'])
  })

  it('evicts oldest when the BYTES exceed the budget, however few the files', () => {
    const map = fill([90, 80, 10])
    evictOverBudget(map, size, { maxCount: 128, maxBytes: 80, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['f2'])
  })

  it('never evicts the newest entries, even over budget — the live file survives', () => {
    // One 90MB Conductor over a 64MB budget must stay cached: dropping it
    // costs a 90MB re-read + re-parse on the NEXT poll tick, forever.
    const map = fill([90])
    evictOverBudget(map, size, { maxCount: 128, maxBytes: 64, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['f0'])
    const two = fill([90, 90])
    evictOverBudget(two, size, { maxCount: 128, maxBytes: 64, keepNewest: 2 })
    expect(two.size).toBe(2)
  })

  it('stops at the budget once under it, keeping everything newer', () => {
    const map = fill([50, 20, 20, 20])
    evictOverBudget(map, size, { maxCount: 128, maxBytes: 70, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['f1', 'f2', 'f3'])
  })

  it('a pinned oldest stops eviction cold — order is recency, newer is pinned harder', () => {
    const map = fill([90, 90, 90])
    evictOverBudget(map, size, { maxCount: 128, maxBytes: 100, keepNewest: 1 }, () => true)
    expect(map.size).toBe(3)
  })

  it('handles the edges: empty map, keepNewest zero', () => {
    const empty = new Map<string, number>()
    evictOverBudget(empty, size, { maxCount: 1, maxBytes: 1, keepNewest: 0 })
    expect(empty.size).toBe(0)
    const map = fill([5, 5])
    evictOverBudget(map, size, { maxCount: 128, maxBytes: 4, keepNewest: 0 })
    expect(map.size).toBe(0)
  })

  it('a round-robin poll over budget does NOT thrash — the residency pin holds', () => {
    // The failure this pins (found in review): round-robin polling is
    // precisely anti-LRU — reading f0 evicts f1..fk, the files the SAME
    // tick is about to poll, and every poll becomes a full re-read.
    // Without the pin this measured 100 full reads in 5 ticks over 20
    // files; the correct number is 20, first tick only.
    const FILES = 20
    const TICK_MS = 2000
    const RESIDENCY_MS = 10_000
    const map = new Map<string, { bytes: number; touchedAt: number }>()
    let fullReads = 0
    for (let tick = 0; tick < 5; tick += 1) {
      const now = tick * TICK_MS
      for (let i = 0; i < FILES; i += 1) {
        const key = `f${i}`
        const hit = map.get(key)
        if (hit) {
          map.delete(key)
          map.set(key, { ...hit, touchedAt: now })
          continue
        }
        fullReads += 1
        map.delete(key)
        map.set(key, { bytes: 30, touchedAt: now })
        evictOverBudget(
          map,
          (e) => e.bytes,
          { maxCount: 128, maxBytes: 256, keepNewest: 8 },
          (e) => now - e.touchedAt < RESIDENCY_MS
        )
      }
    }
    expect(fullReads).toBe(FILES)
  })
})

// WHICH ENTRY GOES (trace-memo.ts · evictCheapest). The oldest was let go, and
// with more transcripts asked for than the budget holds the oldest was as often
// as not the largest one: seconds to read again, for a few kilobytes freed.

interface Entry {
  held: number
  worth: number
}

const entries = (list: Array<[string, number, number]>): Map<string, Entry> =>
  new Map(list.map(([key, held, worth]) => [key, { held, worth }]))

const heldOf = (entry: Entry): number => entry.held
const worthOf = (entry: Entry): number => entry.worth

describe('rereadWorth', () => {
  it('is the bytes a second read would read, for each byte held', () => {
    expect(rereadWorth(100_000_000, 250_000)).toBe(400)
    expect(rereadWorth(2_000_000, 500_000)).toBe(4)
  })

  it('stays a number for an entry that holds nothing, and for a size that is none', () => {
    expect(rereadWorth(4096, 0)).toBe(4096)
    expect(rereadWorth(-1, 10)).toBe(0)
  })
})

describe('letting go of the entry that is cheapest to read again', () => {
  it('lets the lowest worth go, not the one asked for longest ago', () => {
    const map = entries([['large', 10, 100], ['small', 10, 2], ['middle', 10, 50], ['newest', 10, 1]])
    const out = evictCheapest(map, heldOf, worthOf, { maxCount: 128, maxBytes: 30, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['large', 'middle', 'newest'])
    expect(out).toEqual({ evicted: 1, floor: 2 })
  })

  it('goes on until the budget fits, cheapest first, and says the worth of the last', () => {
    const map = entries([['a', 10, 7], ['b', 10, 3], ['c', 10, 9], ['d', 10, 5], ['e', 10, 1]])
    const out = evictCheapest(map, heldOf, worthOf, { maxCount: 128, maxBytes: 25, keepNewest: 1 })
    // 50 held: b (3), d (5) and a (7) go, in that order, and 20 are left.
    expect([...map.keys()]).toEqual(['c', 'e'])
    expect(out).toEqual({ evicted: 3, floor: 7 })
  })

  it('lets the one asked for longer ago go, of two that are worth the same', () => {
    const map = entries([['older', 10, 4], ['newer', 10, 4], ['newest', 10, 4]])
    evictCheapest(map, heldOf, worthOf, { maxCount: 128, maxBytes: 20, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['newer', 'newest'])
  })

  it('never lets one of the newest go, however little it is worth', () => {
    const map = entries([['dear', 10, 100], ['cheap-1', 10, 1], ['cheap-2', 10, 1]])
    evictCheapest(map, heldOf, worthOf, { maxCount: 128, maxBytes: 10, keepNewest: 2 })
    expect([...map.keys()]).toEqual(['cheap-1', 'cheap-2'])
  })

  it('never lets a pinned one go: what is left over the budget stays', () => {
    const map = entries([['pinned-cheap', 10, 1], ['free-dear', 10, 100], ['newest', 10, 1]])
    const out = evictCheapest(map, heldOf, worthOf, { maxCount: 128, maxBytes: 5, keepNewest: 1 }, (entry) => entry.worth === 1)
    expect([...map.keys()]).toEqual(['pinned-cheap', 'newest'])
    expect(out).toEqual({ evicted: 1, floor: 100 })
  })

  it('touches nothing under the budget and the cap', () => {
    const map = entries([['a', 10, 1], ['b', 10, 2]])
    expect(evictCheapest(map, heldOf, worthOf, { maxCount: 2, maxBytes: 20, keepNewest: 1 })).toEqual({ evicted: 0, floor: null })
    expect(map.size).toBe(2)
    const empty = new Map<string, Entry>()
    expect(evictCheapest(empty, heldOf, worthOf, { maxCount: 1, maxBytes: 1, keepNewest: 0 })).toEqual({ evicted: 0, floor: null })
  })

  it('holds the count cap too, cheapest first', () => {
    const map = entries([['a', 1, 9], ['b', 1, 2], ['c', 1, 5], ['d', 1, 7]])
    evictCheapest(map, heldOf, worthOf, { maxCount: 3, maxBytes: Infinity, keepNewest: 1 })
    expect([...map.keys()]).toEqual(['a', 'c', 'd'])
  })

  /**
   * A fleet asked for in rounds, more than the budget holds: six transcripts of
   * 100 MB that hold 1 MB each, forty of 2 MB that hold half a megabyte each,
   * a budget of 16 MB. Every round asks for each once, a minute after the last
   * (nothing is pinned by then). Returns the megabytes read whole a second time.
   */
  function rounds(policy: 'oldest' | 'cheapest', count: number): { rereadMb: number; largeRereads: number } {
    const files = [
      ...Array.from({ length: 6 }, (_, i) => ({ key: `large-${i}`, fileMb: 100, held: 1 })),
      ...Array.from({ length: 40 }, (_, i) => ({ key: `small-${i}`, fileMb: 2, held: 0.5 }))
    ]
    const budget = { maxCount: 512, maxBytes: 16, keepNewest: 3 }
    const map = new Map<string, Entry>()
    const read = new Set<string>()
    let floor = 0
    let rereadMb = 0
    let largeRereads = 0
    for (let round = 0; round < count; round += 1) {
      for (const file of files) {
        const hit = map.get(file.key)
        if (hit === undefined && read.has(file.key)) {
          rereadMb += file.fileMb
          if (file.fileMb === 100) largeRereads += 1
        }
        read.add(file.key)
        map.delete(file.key)
        map.set(file.key, { held: file.held, worth: floor + rereadWorth(file.fileMb, file.held) })
        if (policy === 'oldest') {
          evictOverBudget(map, heldOf, budget)
        } else {
          const out = evictCheapest(map, heldOf, worthOf, budget)
          if (out.floor !== null) floor = out.floor
        }
      }
    }
    return { rereadMb, largeRereads }
  }

  it('reads no large transcript a second time when a fleet over the budget is asked for in rounds', () => {
    const oldest = rounds('oldest', 10)
    const cheapest = rounds('cheapest', 10)
    // Asked for longest ago is what a round asks for next: everything is read again, every round.
    expect(oldest.largeRereads).toBe(6 * 9)
    expect(oldest.rereadMb).toBe((6 * 100 + 40 * 2) * 9)
    expect(cheapest.largeRereads).toBe(0)
    expect(cheapest.rereadMb * 8).toBeLessThan(oldest.rereadMb)
  })

  it('lets an entry nobody asks for again go in its turn, however much its file would cost', () => {
    // One transcript of 100 MB, asked for once. Then small ones, more than the budget holds, round after round.
    const budget = { maxCount: 512, maxBytes: 8, keepNewest: 1 }
    const map = new Map<string, Entry>([['asked-once', { held: 1, worth: rereadWorth(100, 1) }]])
    let floor = 0
    let stayedFor = 0
    for (let ask = 0; ask < 2000 && map.has('asked-once'); ask += 1) {
      const key = `small-${ask % 30}`
      map.delete(key)
      map.set(key, { held: 0.5, worth: floor + rereadWorth(2, 0.5) })
      const out = evictCheapest(map, heldOf, worthOf, budget)
      if (out.floor !== null) floor = out.floor
      stayedFor = ask
    }
    expect(map.has('asked-once')).toBe(false)
    // It outlasted the small ones for a long while first: they cost 4 a byte, it cost 100.
    expect(stayedFor).toBeGreaterThan(200)
  })
})
