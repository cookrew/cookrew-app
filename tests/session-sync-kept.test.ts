// A DAEMON'S FIRST READ OF A SESSION FILE GOES ON FROM WHAT THE ONE BEFORE IT KEPT
// (main/session-sync.ts with main/kept-sync.ts).
//
// Seen 2026-12-26 on the owner's Mac: every restart parsed every followed
// transcript from its first byte, 524 MB and 1.3 s of the daemon's thread for
// the nine written in the hour before, and the app restarts with each update.
// Here "a daemon" is a tracker, a sync and a store of its own over one kept
// directory; the next one is made after the first is disposed of. Whatever is
// done to the file between them, the next daemon's tracker must say what one
// read of the whole file says, and it must not be fed a line it need not be.

import { appendFileSync, existsSync, mkdtempSync, readdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKeptSync, KEPT_SYNC_EVERY_MS, type KeptSyncStore } from '../src/main/kept-sync'
import { SessionTurnSync } from '../src/main/session-sync'
import { TurnTracker } from '../src/main/turn-tracker'
import { parseSessionTurns, type SessionTurnAccumulator, type StreamingTurnParser } from '../src/shared/session-turns'
import type { TurnRecord } from '../src/shared/turn'

const T0 = Date.parse('2026-12-26T07:00:00.000Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString()
const user = (content: string, seconds: number): string =>
  JSON.stringify({ type: 'user', uuid: `u${seconds}`, message: { role: 'user', content }, timestamp: at(seconds) })
const assistant = (text: string, seconds: number, stop: string | null = 'end_turn'): string =>
  JSON.stringify({ type: 'assistant', uuid: `a${seconds}`, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop }, timestamp: at(seconds) })
const turn = (n: number): string[] => [user(`turn ${n} — été 目标`, n * 60), assistant(`reply ${n} ✓`, n * 60 + 10)]
const text = (lines: string[]): string => lines.join('\n') + '\n'

/** Claude's parser with every feed written down, of a fresh accumulator and of one made from a state alike. */
function instrumented(): { parse: StreamingTurnParser; feeds: string[][] } {
  const feeds: string[][] = []
  const noted = (inner: SessionTurnAccumulator): SessionTurnAccumulator => ({
    ...inner,
    feed(lines: string[]): void {
      feeds.push(lines)
      inner.feed(lines)
    }
  })
  const parse: StreamingTurnParser = Object.assign((lines: string[]) => parseSessionTurns(lines), {
    createAccumulator: () => noted(parseSessionTurns.createAccumulator()),
    resumeAccumulator: (state: unknown) => {
      const inner = parseSessionTurns.resumeAccumulator?.(state) ?? null
      return inner === null ? null : noted(inner)
    }
  })
  return { parse, feeds }
}

interface Daemon {
  tracker: TurnTracker
  sync: SessionTurnSync
  kept: KeptSyncStore
  parse: StreamingTurnParser
  feeds: string[][]
  /** Runs the writes that wait for their time. */
  later: () => void
  /** What its tracker holds of the terminal, as text. */
  says: () => string
}

function daemon(dir: string, parsers?: string): Daemon {
  const waiting: Array<{ fn: () => void; live: boolean }> = []
  const kept = createKeptSync({
    dir,
    ...(parsers ? { parsers } : {}),
    later: () => undefined,
    schedule: (fn, ms) => {
      expect(ms).toBe(KEPT_SYNC_EVERY_MS)
      const one = { fn, live: true }
      waiting.push(one)
      return () => {
        one.live = false
      }
    }
  })
  const tracker = new TurnTracker(async () => null, null)
  const { parse, feeds } = instrumented()
  return {
    tracker,
    sync: new SessionTurnSync(tracker, 50, {}, kept),
    kept,
    parse,
    feeds,
    later: () => {
      for (const one of waiting.splice(0)) if (one.live) one.fn()
    },
    says: () => JSON.stringify(tracker.history('t'))
  }
}

/** What one read of the whole file hands a tracker, as text. */
function wholeSays(file: string): string {
  const tracker = new TurnTracker(async () => null, null)
  const sync = new SessionTurnSync(tracker, 50)
  sync.watch('t', file, parseSessionTurns)
  sync.dispose()
  return JSON.stringify(tracker.history('t'))
}

function place(): { dir: string; file: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-sync-kept-'))
  return { dir: path.join(root, 'kept'), file: path.join(root, 'abc.jsonl') }
}

/** A daemon that read the file as it is and stopped. */
function ranOnce(dir: string, file: string): void {
  const first = daemon(dir)
  first.sync.watch('t', file, first.parse)
  first.sync.dispose()
}

const fedWords = (feeds: string[][], words: string): boolean => feeds.flat().some((line) => line.includes(words))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("the next daemon's first read of a session file", () => {
  it('goes on from what the one before it kept: only what the file gained is fed', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)
    expect(readdirSync(dir)).toEqual(['t.jsonl'])

    const gained = text(turn(3))
    appendFileSync(file, gained)
    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)

    expect(next.tracker.history('t').map((r: TurnRecord) => r.prompt)).toEqual(['turn 1 — été 目标', 'turn 2 — été 目标', 'turn 3 — été 目标'])
    expect(next.says()).toBe(wholeSays(file))
    expect(fedWords(next.feeds, 'turn 3')).toBe(true)
    expect(fedWords(next.feeds, 'turn 1')).toBe(false)
    expect(fedWords(next.feeds, 'turn 2')).toBe(false)
    expect(next.sync.stats()).toMatchObject({
      wholeReads: 0,
      resumedReads: 1,
      resumedBytes: Buffer.byteLength(gained),
      resumedSkippedBytes: Buffer.byteLength(text([...turn(1), ...turn(2)]))
    })
    expect(next.kept.stats()).toMatchObject({ loads: 1 })
    expect(next.sync.isVerified('t')).toBe(true)
    next.sync.dispose()
  })

  it('reads nothing of a file nobody wrote to since, and writes nothing again', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)

    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.feeds).toEqual([])
    expect(next.says()).toBe(wholeSays(file))
    expect(next.sync.stats()).toMatchObject({ wholeReads: 0, resumedReads: 1, resumedBytes: 0 })
    next.sync.dispose()
    expect(next.kept.stats().writes).toBe(0)
  })

  it('follows the file from there as it follows any other: what is appended later is all that is fed', async () => {
    vi.useFakeTimers()
    const { dir, file } = place()
    writeFileSync(file, text(turn(1)))
    ranOnce(dir, file)

    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    appendFileSync(file, text(turn(2)))
    await vi.advanceTimersByTimeAsync(120)
    appendFileSync(file, text(turn(3)))
    await vi.advanceTimersByTimeAsync(120)
    expect(next.says()).toBe(wholeSays(file))
    expect(fedWords(next.feeds, 'turn 1')).toBe(false)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 0, resumedReads: 1, grownReads: 2 })
    next.sync.dispose()

    // And the daemon after that goes on from where this one stopped.
    const third = daemon(dir)
    third.sync.watch('t', file, third.parse)
    expect(third.feeds).toEqual([])
    expect(third.says()).toBe(wholeSays(file))
    third.sync.dispose()
  })

  it('reads again, whole, the line that was half written when the state was kept', () => {
    const { dir, file } = place()
    const [prompt, reply] = turn(2)
    // The reply's record is cut in the middle of a three-byte character: what was read of it is not kept.
    const half = Buffer.from(reply, 'utf8').subarray(0, Buffer.from(reply, 'utf8').indexOf(Buffer.from('✓', 'utf8')) + 1)
    writeFileSync(file, Buffer.concat([Buffer.from(text([...turn(1), prompt])), half]))
    ranOnce(dir, file)

    writeFileSync(file, text([...turn(1), ...turn(2), ...turn(3)]))
    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.says()).toBe(wholeSays(file))
    expect(next.tracker.history('t').map((r: TurnRecord) => r.reply)).toEqual(['reply 1 ✓', 'reply 2 ✓', 'reply 3 ✓'])
    expect(fedWords(next.feeds, 'turn 1')).toBe(false)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 0, resumedReads: 1 })
    next.sync.dispose()
  })

  it('reads the file whole when it was cut back and written on again while no daemon ran', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)

    // A rewind to the first turn and two other turns after it: the same file, longer than it was.
    writeFileSync(file, text([...turn(1), ...turn(7), ...turn(8)]))
    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.tracker.history('t').map((r: TurnRecord) => r.prompt)).toEqual(['turn 1 — été 目标', 'turn 7 — été 目标', 'turn 8 — été 目标'])
    expect(fedWords(next.feeds, 'turn 1')).toBe(true)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 1, resumedReads: 0 })
    expect(next.kept.stats().loads).toBe(0)
    next.sync.dispose()

    // What it kept is of the file as it is now.
    const third = daemon(dir)
    third.sync.watch('t', file, third.parse)
    expect(third.feeds).toEqual([])
    expect(third.says()).toBe(wholeSays(file))
    third.sync.dispose()
  })

  it('reads the file whole when it is shorter or another file, and says what left the kept state unread', () => {
    for (const [change, why] of [['shorter', 'sight'], ['replaced', 'sight'], ['another path', 'file']] as const) {
      const { dir, file } = place()
      writeFileSync(file, text([...turn(1), ...turn(2)]))
      ranOnce(dir, file)
      let watched = file
      if (change === 'shorter') writeFileSync(file, text(turn(1)))
      if (change === 'replaced') {
        // The same words and more, in a file of its own, moved onto the path: a rotation writes one like it.
        const other = `${file}.new`
        writeFileSync(other, text([...turn(1), ...turn(2), ...turn(3)]))
        renameSync(other, file)
      }
      if (change === 'another path') {
        watched = `${file}.moved`
        writeFileSync(watched, text([...turn(1), ...turn(2), ...turn(3)]))
      }

      const next = daemon(dir)
      next.sync.watch('t', watched, next.parse)
      expect(fedWords(next.feeds, 'turn 1'), change).toBe(true)
      expect(next.says(), change).toBe(wholeSays(watched))
      expect(next.sync.stats(), change).toMatchObject({ wholeReads: 1, resumedReads: 0, wholeWhy: { first: 1 } })
      expect(next.kept.stats().refused, change).toEqual({ head: 0, file: 0, sight: 0, edge: 0, state: 0, [why]: 1 })
      next.sync.dispose()
    }
  })

  // A STAT CANNOT TELL A TOUCHED FILE FROM ONE WRITTEN OVER; WHAT IT HOLDS WHERE THE READ ENDED
  // CAN (session-sync-end-stands.test.ts). The state says what the file says: nothing is read again.
  it('goes on from the state of a file that is as long as it was with another time on it', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)
    utimesSync(file, new Date(T0), new Date(T0))

    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.feeds).toEqual([])
    expect(next.says()).toBe(wholeSays(file))
    expect(next.sync.stats()).toMatchObject({ wholeReads: 0, resumedReads: 1, resumedBytes: 0 })
    expect(next.kept.stats()).toMatchObject({ loads: 1, refused: { head: 0, file: 0, sight: 0, edge: 0, state: 0 } })
    next.sync.dispose()
  })

  it('reads the file whole when the state was kept by other parsers', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)

    const next = daemon(dir, 'another-build')
    next.sync.watch('t', file, next.parse)
    expect(fedWords(next.feeds, 'turn 1')).toBe(true)
    expect(next.says()).toBe(wholeSays(file))
    expect(next.sync.stats()).toMatchObject({ wholeReads: 1, resumedReads: 0 })
    next.sync.dispose()
  })

  it('keeps nothing for a parser that cannot go on from a state, and reads its file whole', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    // Every harness but Claude: an accumulator, no state.
    const plain: StreamingTurnParser = Object.assign((lines: string[]) => parseSessionTurns(lines), {
      createAccumulator: () => {
        const inner = parseSessionTurns.createAccumulator()
        return { feed: (lines: string[]) => inner.feed(lines), records: () => inner.records() }
      }
    })
    const first = daemon(dir)
    first.sync.watch('t', file, plain)
    first.sync.suspend('t')
    first.sync.dispose()
    expect(existsSync(dir)).toBe(false)

    // And a state Claude's parser kept is not handed to one that could not use it.
    ranOnce(dir, file)
    const next = daemon(dir)
    next.sync.watch('t', file, plain)
    expect(next.tracker.history('t')).toHaveLength(2)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 1, resumedReads: 0 })
    next.sync.dispose()
  })

  it('forgets a kept state its read failed after, and reads the file whole at the next poll', async () => {
    vi.useFakeTimers()
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    ranOnce(dir, file)
    appendFileSync(file, text(turn(3)))

    const next = daemon(dir)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const replace = vi.spyOn(next.tracker, 'replaceHistory').mockImplementationOnce(() => {
      throw new Error('made up')
    })
    next.sync.watch('t', file, next.parse)
    expect(next.sync.isVerified('t')).toBe(false)
    expect(errors).toHaveBeenCalledTimes(1)
    expect(readdirSync(dir)).toEqual([])

    await vi.advanceTimersByTimeAsync(120)
    expect(replace).toHaveBeenCalledTimes(2)
    expect(next.sync.isVerified('t')).toBe(true)
    expect(next.says()).toBe(wholeSays(file))
    expect(fedWords(next.feeds, 'turn 1')).toBe(true)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 1, resumedReads: 1 })
    next.sync.dispose()
  })
})

describe('when the sync has its state kept', () => {
  it('is after a while for a file it follows or has parked, however often, and before the daemon stops', async () => {
    vi.useFakeTimers()
    const { dir, file } = place()
    writeFileSync(file, text(turn(1)))
    const one = daemon(dir)
    one.sync.watch('t', file, one.parse)
    // Followed: owed, not written yet.
    expect(existsSync(dir)).toBe(false)
    one.later()
    expect(one.kept.stats().writes).toBe(1)

    // A turn, a park, a turn, a park: one write is owed for all of it.
    appendFileSync(file, text(turn(2)))
    await vi.advanceTimersByTimeAsync(120)
    one.sync.suspend('t')
    one.sync.watch('t', file, one.parse)
    appendFileSync(file, text(turn(3)))
    await vi.advanceTimersByTimeAsync(120)
    one.sync.suspend('t')
    expect(one.kept.stats().writes).toBe(1)
    // Its time comes while the file is parked: what is written is the file as it was parked.
    one.later()
    expect(one.kept.stats().writes).toBe(2)

    // Watched again and written to: the daemon stops before the next write's time comes.
    one.sync.watch('t', file, one.parse)
    appendFileSync(file, text(turn(4)))
    await vi.advanceTimersByTimeAsync(120)
    expect(one.kept.stats().writes).toBe(2)
    one.sync.dispose()
    expect(one.kept.stats().writes).toBe(3)

    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.feeds).toEqual([])
    expect(next.says()).toBe(wholeSays(file))
    next.sync.dispose()
  })

  it('goes on from a state as old as its last write when the daemon was killed: what was written since is read again', async () => {
    vi.useFakeTimers()
    const { dir, file } = place()
    writeFileSync(file, text(turn(1)))
    const one = daemon(dir)
    one.sync.watch('t', file, one.parse)
    one.later()
    appendFileSync(file, text(turn(2)))
    await vi.advanceTimersByTimeAsync(120)
    // Killed: no dispose, nothing flushed.
    appendFileSync(file, text(turn(3)))

    const next = daemon(dir)
    next.sync.watch('t', file, next.parse)
    expect(next.says()).toBe(wholeSays(file))
    expect(fedWords(next.feeds, 'turn 1')).toBe(false)
    expect(fedWords(next.feeds, 'turn 2')).toBe(true)
    expect(next.sync.stats()).toMatchObject({ wholeReads: 0, resumedReads: 1, resumedBytes: Buffer.byteLength(text([...turn(2), ...turn(3)])) })
    next.sync.dispose()
    one.sync.dispose()
  })

  it('is kept through an unwatch: an agent put to sleep wakes on the same file and is not read whole', () => {
    const { dir, file } = place()
    writeFileSync(file, text([...turn(1), ...turn(2)]))
    const one = daemon(dir)
    one.sync.watch('t', file, one.parse)
    one.sync.unwatch('t')
    expect(readdirSync(dir)).toEqual(['t.jsonl'])

    appendFileSync(file, text(turn(3)))
    const fedBefore = one.feeds.length
    one.sync.watch('t', file, one.parse)
    expect(one.says()).toBe(wholeSays(file))
    expect(fedWords(one.feeds.slice(fedBefore), 'turn 1')).toBe(false)
    expect(one.sync.stats()).toMatchObject({ wholeReads: 1, resumedReads: 1 })
    one.sync.dispose()
  })

  it('says the same as one whole read through a row of daemons, each stopping wherever the file happens to end', () => {
    const lines = Array.from({ length: 14 }, (_, n) => turn(n + 1)).flat()
    const whole = Buffer.from(text(lines), 'utf8')
    let seed = 20261226
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x1_0000_0000
    }
    for (let trial = 0; trial < 40; trial += 1) {
      const { dir, file } = place()
      // Cut anywhere, inside a line and inside a character too.
      const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 5) }, () => Math.floor(random() * whole.length)))].sort((a, b) => a - b)
      let written = 0
      let skipped = 0
      writeFileSync(file, '')
      for (const cut of [...cuts, whole.length]) {
        appendFileSync(file, whole.subarray(written, cut))
        written = cut
        const one = daemon(dir)
        one.sync.watch('t', file, one.parse)
        expect(one.says(), `trial ${trial}, cut at ${cut} of ${cuts.join(',')}`).toBe(wholeSays(file))
        skipped += one.sync.stats().resumedSkippedBytes
        one.sync.dispose()
      }
      const last = daemon(dir)
      last.sync.watch('t', file, last.parse)
      expect(last.says()).toBe(JSON.stringify(parseSessionTurns(lines).map((r) => ({ ...r }))))
      expect(last.feeds).toEqual([])
      last.sync.dispose()
      // More than one daemon read the file, and those after the first did not begin at its first byte.
      if (cuts.length > 0 && cuts[0] > 400) expect(skipped, `trial ${trial}`).toBeGreaterThan(0)
    }
  })
})
