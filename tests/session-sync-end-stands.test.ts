// A FILE GOES ON FROM WHERE IT WAS READ WHEN IT STILL ENDS THERE AS IT DID
// (main/session-sync.ts · endStands).
//
// A stat says only that a file is the same one and no shorter. It cannot tell
// a file that was touched from one written over, nor one that grew from one
// cut back and written on past its old length: the first was read whole for
// nothing (207 ms of the daemon's thread for a transcript of 84 MiB, measured
// 2026-12-26; `claude --resume` touches the file it opens), the second gone on
// from in the middle of other words. What the last read found at its end tells
// each pair apart. The reads from a first byte also say why now: one of 86 MB
// was seen in the middle of an ordinary turn, twice in two hours, unexplained.

import { appendFileSync, mkdtempSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DRAIN_TICKS, SessionTurnSync } from '../src/main/session-sync'
import { TurnTracker } from '../src/main/turn-tracker'
import { createSessionTurnAccumulator, parseSessionTurns, type StreamingTurnParser } from '../src/shared/session-turns'

const POLL_MS = 50
const T0 = Date.parse('2026-12-26T07:00:00.000Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString()
const user = (content: string, seconds: number): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content }, timestamp: at(seconds), sessionId: 'src' })
const assistant = (text: string, seconds: number): string =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(seconds), sessionId: 'src' })
const turn = (name: string, n: number): string[] => [user(`turn ${name}`, n * 60), assistant(`reply ${name}`, n * 60 + 10)]
const text = (...turns: string[][]): string => turns.flat().join('\n') + '\n'
const ONE = turn('one', 1)
const TWO = turn('two', 2)

/** Claude's parser with every feed written down. */
function instrumented(): { parse: StreamingTurnParser; feeds: string[][] } {
  const feeds: string[][] = []
  const createAccumulator = (): ReturnType<typeof createSessionTurnAccumulator> => {
    const inner = createSessionTurnAccumulator()
    return {
      feed(lines: string[]): void {
        feeds.push(lines)
        inner.feed(lines)
      },
      records: () => inner.records()
    }
  }
  return { parse: Object.assign((lines: string[]) => parseSessionTurns(lines), { createAccumulator }), feeds }
}

function fixture(): { file: string; tracker: TurnTracker; sync: SessionTurnSync; parse: StreamingTurnParser; feeds: string[][] } {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-end-stands-')), 'abc.jsonl')
  const tracker = new TurnTracker(async () => null, null)
  return { file, tracker, sync: new SessionTurnSync(tracker, POLL_MS), ...instrumented() }
}

/** What one read of the whole file hands a tracker. */
function wholeSays(file: string): string[] {
  const tracker = new TurnTracker(async () => null, null)
  const sync = new SessionTurnSync(tracker, POLL_MS)
  sync.watch('t', file, parseSessionTurns)
  sync.dispose()
  return tracker.history('t').map((record) => `${record.prompt} / ${record.reply}`)
}

const says = (tracker: TurnTracker): string[] => tracker.history('t').map((record) => `${record.prompt} / ${record.reply}`)
/** Another time on the file, as a touch leaves, and as a write within one clock tick of the last would not. */
const stamp = (file: string, seconds: number): void => utimesSync(file, new Date(T0 + seconds * 1_000), new Date(T0 + seconds * 1_000))
const poll = (): Promise<void> => vi.advanceTimersByTimeAsync(POLL_MS).then(() => undefined)

afterEach(() => {
  vi.useRealTimers()
})

describe('a followed file as long as it was, with another time on it', () => {
  it('is not read again while it still ends as it was read: it was only touched', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse, feeds } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    const held = tracker.history('t')
    const fed = feeds.length

    stamp(file, 500)
    await poll()
    await poll()

    expect(feeds.slice(fed)).toEqual([])
    // The tracker was handed nothing either: what it holds is the very array it held.
    expect(tracker.history('t')).toBe(held)
    expect(sync.stats()).toMatchObject({ wholeReads: 1, touches: 1, grownReads: 0, resumedReads: 0 })
    sync.dispose()
  })

  it('is followed from there as before: what is appended after the touch is all that is fed', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse, feeds } = fixture()
    writeFileSync(file, text(ONE))
    sync.watch('t', file, parse)
    stamp(file, 500)
    await poll()
    const fed = feeds.length

    appendFileSync(file, text(TWO))
    await poll()

    expect(feeds.slice(fed).flat().some((line) => line.includes('turn one'))).toBe(false)
    expect(says(tracker)).toEqual(wholeSays(file))
    expect(sync.stats()).toMatchObject({ wholeReads: 1, touches: 1, grownReads: 1 })
    sync.dispose()
  })

  it('is read whole when it no longer ends as it was read: it was written over', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse, feeds } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    const fed = feeds.length

    // The same file, to the byte as long, with other words in its last line.
    writeFileSync(file, text(ONE, turn('2wo', 2)))
    stamp(file, 500)
    await poll()

    expect(feeds.slice(fed).flat().some((line) => line.includes('turn one'))).toBe(true)
    expect(says(tracker)).toEqual(['turn one / reply one', 'turn 2wo / reply 2wo'])
    expect(sync.stats()).toMatchObject({ wholeReads: 2, touches: 0, wholeWhy: { first: 1, rewritten: 1 } })
    sync.dispose()
  })

  it('comes due all the same: a released terminal whose file is touched at every poll is still parked', async () => {
    vi.useFakeTimers()
    const { file, sync, parse, feeds } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    sync.release('t')
    const fed = feeds.length

    for (let tick = 1; tick <= DRAIN_TICKS + 1; tick++) {
      stamp(file, 500 + tick)
      await poll()
    }

    expect(sync.isVerified('t')).toBe(false)
    expect(feeds.slice(fed)).toEqual([])
    sync.dispose()
  })
})

// The other half of the same look. A /rewind cuts the file back, and the prompt that follows
// can make it longer than it was before the next poll: by its stat, a file that only grew.
describe('a followed file that is longer than it was read', () => {
  it('is read whole when it was cut back first, not gone on from in the middle of other words', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    expect(says(tracker)).toEqual(['turn one / reply one', 'turn two / reply two'])

    writeFileSync(file, text(ONE, turn('three, which is a longer turn than the second was', 3), turn('four', 4)))
    await poll()

    expect(says(tracker)).toEqual(wholeSays(file))
    expect(says(tracker).map((line) => line.split(' / ')[0])).toEqual(['turn one', 'turn three, which is a longer turn than the second was', 'turn four'])
    expect(sync.stats()).toMatchObject({ wholeReads: 2, grownReads: 0, wholeWhy: { first: 1, rewritten: 1 } })
    sync.dispose()
  })

  it('is read whole when that happened while it was parked', () => {
    const { file, tracker, sync, parse } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    sync.suspend('t')

    writeFileSync(file, text(ONE, turn('three, which is a longer turn than the second was', 3), turn('four', 4)))
    sync.watch('t', file, parse)

    expect(says(tracker)).toEqual(wholeSays(file))
    expect(sync.stats()).toMatchObject({ wholeReads: 2, resumedReads: 0, wholeWhy: { first: 1, rewritten: 1 } })
    sync.dispose()
  })

  it('is gone on from when it only grew: the look at its old end costs no line fed twice', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse, feeds } = fixture()
    writeFileSync(file, text(ONE))
    sync.watch('t', file, parse)
    const fed = feeds.length

    appendFileSync(file, text(TWO))
    await poll()

    expect(feeds.slice(fed).flat().some((line) => line.includes('turn one'))).toBe(false)
    expect(says(tracker)).toEqual(wholeSays(file))
    expect(sync.stats()).toMatchObject({ wholeReads: 1, grownReads: 1 })
    sync.dispose()
  })

  it('is gone on from past a line that was half written when it was read', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse, feeds } = fixture()
    const second = text(TWO)
    writeFileSync(file, text(ONE) + second.slice(0, 40))
    sync.watch('t', file, parse)
    const fed = feeds.length

    appendFileSync(file, second.slice(40))
    await poll()

    expect(feeds.slice(fed).flat().some((line) => line.includes('turn one'))).toBe(false)
    expect(says(tracker)).toEqual(wholeSays(file))
    expect(sync.stats()).toMatchObject({ wholeReads: 1, grownReads: 1 })
    sync.dispose()
  })

  it('is read whole when the half-written line it was read to was written anew', async () => {
    vi.useFakeTimers()
    const { file, tracker, sync, parse } = fixture()
    const second = text(TWO)
    // Far enough into the line to hold its own words: every line of a transcript begins alike.
    const begun = second.slice(0, second.indexOf('turn two') + 'turn two'.length)
    writeFileSync(file, text(ONE) + begun)
    sync.watch('t', file, parse)

    // The line begun is gone, and another turn stands where it was: longer, and not what was read.
    writeFileSync(file, text(ONE, turn('three', 3)))
    await poll()

    expect(says(tracker)).toEqual(wholeSays(file))
    expect(sync.stats()).toMatchObject({ wholeReads: 2, grownReads: 0, wholeWhy: { rewritten: 1 } })
    sync.dispose()
  })
})

describe('a read from a file\'s first byte', () => {
  it('says why: nothing to go on from, a shorter file, another file at the path', async () => {
    vi.useFakeTimers()
    const { file, sync, parse } = fixture()
    writeFileSync(file, text(ONE, TWO))
    sync.watch('t', file, parse)
    expect(sync.stats()).toMatchObject({ wholeReads: 1, freshWatches: 1, wholeWhy: { first: 1, lost: 0, replaced: 0, shrunk: 0, rewritten: 0 } })

    writeFileSync(file, text(ONE))
    await poll()
    expect(sync.stats()).toMatchObject({ wholeReads: 2, wholeWhy: { first: 1, shrunk: 1 } })

    const other = `${file}.new`
    writeFileSync(other, text(ONE, TWO, turn('three', 3)))
    renameSync(other, file)
    await poll()
    expect(sync.stats()).toMatchObject({ wholeReads: 3, wholeWhy: { first: 1, shrunk: 1, replaced: 1, rewritten: 0 } })
    sync.dispose()
  })

  it('counts a watch begun with nothing in memory, and a rebind onto another file, each once', () => {
    const { file, sync, parse } = fixture()
    writeFileSync(file, text(ONE))
    sync.watch('t', file, parse)
    // The same file again is the watch that is there: nothing begins.
    sync.watch('t', file, parse)
    expect(sync.stats()).toMatchObject({ freshWatches: 1, rebinds: 0, wholeReads: 1 })

    const next = `${file}.next`
    writeFileSync(next, text(ONE, TWO))
    sync.rebind('t', next, parse)
    sync.rebind('t', next, parse)
    expect(sync.stats()).toMatchObject({ freshWatches: 1, rebinds: 1, wholeReads: 2, wholeWhy: { first: 2 } })
    sync.dispose()
  })
})
