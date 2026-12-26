// What a machine knew of its agents at rest is kept between starts (src/main/fleet/rest-reply-kept.ts): the file,
// the book that is made from it and keeps it, and the first snapshot of the start after.
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { restReplyBookFor } from '../src/main/fleet/mount'
import {
  createRestReplyBook,
  REST_KEEP_DELAY_MS,
  REST_SWEEP_DELAY_MS,
  type RestReply,
  type RestReplyBook,
  type RestReplyKeeper
} from '../src/main/fleet/rest-reply'
import {
  keptRestText,
  parseKeptRest,
  REST_KEPT_MAX_BYTES,
  REST_KEPT_MOST,
  REST_KEPT_VERSION,
  restKeptFile,
  restKeptStamp,
  restReplyKeeper,
  type RestKeptStamp
} from '../src/main/fleet/rest-reply-kept'
import type { FleetService } from '../src/main/fleet/service'
import { KEPT_TURNS_PARSERS, KEPT_TURNS_VERSION } from '../src/main/kept-turns'
import type { TurnRecord } from '../src/shared/turn'
import { fakeDesktop } from './fleet-fixture'
import { assertSnapshot } from './fleet-shape'

const UNREAD: RestReply = { endedAt: 25, seen: false }
const READ: RestReply = { endedAt: 25, seen: true }
const NEVER: RestReply = { endedAt: null, seen: false }
const STAMP: RestKeptStamp = { v: 1, parsers: 'p1', turns: 1 }
const known = (...entries: Array<[string, RestReply]>): Map<string, RestReply> => new Map(entries)
const offline = (...ids: string[]) => ids.map((id) => ({ id, phase: 'offline' as const }))
const fileIn = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-rest-kept-')), 'state', 'fleet-rest.json')

describe('the kept file', () => {
  it('says again what was known, entry for entry', () => {
    const before = known(['a1', UNREAD], ['b-2', READ], ['c_3', NEVER], ['d4', { endedAt: 0, seen: true }])
    expect(parseKeptRest(keptRestText(before, STAMP), STAMP)).toEqual(before)
    expect(parseKeptRest(keptRestText(new Map(), STAMP), STAMP)).toEqual(new Map())
  })

  it('holds ends and reads alone: no words, no paths', () => {
    expect(JSON.parse(keptRestText(known(['a1', UNREAD], ['b2', READ], ['c3', NEVER]), STAMP))).toEqual({
      v: 1,
      parsers: 'p1',
      turns: 1,
      rest: { a1: [25, 0], b2: [25, 1], c3: [null, 0] }
    })
  })

  it("is made under this build's stamp: its own format, the turn parsers and the way an answer is put together", () => {
    expect(restKeptStamp()).toEqual({ v: REST_KEPT_VERSION, parsers: KEPT_TURNS_PARSERS, turns: KEPT_TURNS_VERSION })
    expect(parseKeptRest(keptRestText(known(['a1', READ])))).toEqual(known(['a1', READ]))
  })

  it('made under another stamp says nothing', () => {
    const text = keptRestText(known(['a1', READ]), STAMP)
    expect(parseKeptRest(text, STAMP).size).toBe(1)
    for (const other of [
      { ...STAMP, v: 2 },
      { ...STAMP, parsers: 'p2' },
      { ...STAMP, turns: 2 }
    ]) {
      expect(parseKeptRest(text, other)).toEqual(new Map())
    }
  })

  it('that is no such file says nothing', () => {
    const rest = { a1: [25, 1] }
    for (const text of [
      '',
      'not json',
      'null',
      '[]',
      '7',
      JSON.stringify({ ...STAMP }),
      JSON.stringify({ ...STAMP, rest: null }),
      JSON.stringify({ ...STAMP, rest: [[25, 1]] }),
      JSON.stringify({ parsers: 'p1', turns: 1, rest }),
      JSON.stringify({ v: 1, turns: 1, rest }),
      JSON.stringify({ v: 1, parsers: 'p1', rest }),
      JSON.stringify({ v: '1', parsers: 'p1', turns: 1, rest })
    ]) {
      expect(parseKeptRest(text, STAMP), text).toEqual(new Map())
    }
    expect(parseKeptRest(JSON.stringify({ ...STAMP, rest }), STAMP)).toEqual(known(['a1', READ]))
  })

  it('takes nothing from an entry that is not one, and the others as they are', () => {
    const rest = {
      good: [25, 1],
      '': [25, 1],
      '../up': [25, 1],
      'has space': [25, 1],
      '-dash-first': [25, 1],
      __proto__x: [25, 1],
      ['x'.repeat(129)]: [25, 1],
      noArray: { endedAt: 25, seen: true },
      short: [25],
      long: [25, 1, 2],
      seenTrue: [25, true],
      seenTwo: [25, 2],
      textEnd: ['25', 1],
      negative: [-1, 0],
      readNever: [null, 1],
      zero: [0, 0],
      never: [null, 0]
    }
    expect(parseKeptRest(JSON.stringify({ ...STAMP, rest }), STAMP)).toEqual(
      known(['good', READ], ['zero', { endedAt: 0, seen: false }], ['never', NEVER])
    )
    // A number too long to be one is read by JSON as no finite number.
    const big = '{"v":1,"parsers":"p1","turns":1,"rest":{"big":[1e999,0],"good":[25,1]}}'
    expect(parseKeptRest(big, STAMP)).toEqual(known(['good', READ]))
    // What JSON cannot carry (an end that is no number) is written as null with its read, and is not taken either.
    const text = keptRestText(known(['bad', { endedAt: Number.NaN, seen: true }], ['good', READ]), STAMP)
    expect(parseKeptRest(text, STAMP)).toEqual(known(['good', READ]))
  })

  it('takes an id as long as an id may be, and one more card than any machine holds is no file of these', () => {
    const longest = 'x'.repeat(128)
    expect(parseKeptRest(keptRestText(known([longest, READ]), STAMP), STAMP)).toEqual(known([longest, READ]))
    const many = (count: number): string =>
      JSON.stringify({ ...STAMP, rest: Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, [1, 0]])) })
    expect(parseKeptRest(many(REST_KEPT_MOST), STAMP).size).toBe(REST_KEPT_MOST)
    expect(parseKeptRest(many(REST_KEPT_MOST + 1), STAMP).size).toBe(0)
  })

  it('is fleet-rest.json in the state root of this instance', () => {
    expect(restKeptFile(path.join('some', 'root'))).toBe(path.join('some', 'root', 'fleet-rest.json'))
  })
})

describe('the keeper of the file', () => {
  it('knows nothing where no file is yet, and makes none by looking', () => {
    const file = fileIn()
    expect(restReplyKeeper(file, STAMP).load()).toEqual(new Map())
    expect(existsSync(path.dirname(file))).toBe(false)
  })

  it('keeps what is known for the keeper of the next start, in a file of the owner alone with nothing left beside it', () => {
    const file = fileIn()
    restReplyKeeper(file, STAMP).save(known(['a1', UNREAD], ['b2', NEVER]))
    expect(restReplyKeeper(file, STAMP).load()).toEqual(known(['a1', UNREAD], ['b2', NEVER]))
    expect(readdirSync(path.dirname(file))).toEqual(['fleet-rest.json'])
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
    }
    // Written whole: what is no longer known is no longer there.
    restReplyKeeper(file, STAMP).save(known(['b2', READ]))
    expect(restReplyKeeper(file, STAMP).load()).toEqual(known(['b2', READ]))
  })

  it("knows nothing of a file made under another build's stamp", () => {
    const file = fileIn()
    restReplyKeeper(file, STAMP).save(known(['a1', UNREAD]))
    expect(restReplyKeeper(file, { ...STAMP, parsers: 'p2' }).load()).toEqual(new Map())
    expect(restReplyKeeper(file).load()).toEqual(new Map())
  })

  it('knows nothing of a file that is not one, of a folder in its place, or of one too long to be one', () => {
    const file = fileIn()
    restReplyKeeper(file, STAMP).save(known(['a1', UNREAD]))
    writeFileSync(file, '{"v":1,')
    expect(restReplyKeeper(file, STAMP).load()).toEqual(new Map())
    expect(restReplyKeeper(path.dirname(file), STAMP).load()).toEqual(new Map())
    const text = keptRestText(known(['a1', UNREAD]), STAMP)
    writeFileSync(file, text + ' '.repeat(REST_KEPT_MAX_BYTES - text.length))
    expect(restReplyKeeper(file, STAMP).load()).toEqual(known(['a1', UNREAD]))
    writeFileSync(file, text + ' '.repeat(REST_KEPT_MAX_BYTES - text.length + 1))
    expect(restReplyKeeper(file, STAMP).load()).toEqual(new Map())
  })

  it('says so when the file cannot be written', () => {
    const file = fileIn()
    restReplyKeeper(file, STAMP).save(new Map())
    // A file where the folder should be.
    expect(() => restReplyKeeper(path.join(file, 'under', 'fleet-rest.json'), STAMP).save(new Map())).toThrow()
  })
})

/** A keeper in memory: what it was made with, and every save in order. */
function memoryKeeper(before: ReadonlyMap<string, RestReply> = new Map()) {
  const saves: Array<Map<string, RestReply>> = []
  const keeper: RestReplyKeeper = { load: () => before, save: (held) => void saves.push(new Map(held)) }
  return { keeper, saves }
}

/** A reader whose answers the test sets. */
function reader() {
  const asks: string[] = []
  const answers = new Map<string, RestReply | null>()
  const read = async (id: string): Promise<RestReply | null> => {
    asks.push(id)
    return answers.get(id) ?? null
  }
  return { read, asks, answers }
}

const bookOf = (read: (id: string) => Promise<RestReply | null>, keeper?: RestReplyKeeper): RestReplyBook =>
  createRestReplyBook(read, { pause: () => Promise.resolve(), ...(keeper ? { kept: keeper } : {}) })

describe('the book made from what was kept', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('knows what the run before knew before any card is read, and nothing where nothing was kept', () => {
    const desk = reader()
    const kept = memoryKeeper(known(['a', UNREAD], ['b', READ], ['c', NEVER]))
    const book = bookOf(desk.read, kept.keeper)
    expect(book.held()).toEqual(known(['a', UNREAD], ['b', READ], ['c', NEVER]))
    expect(Object.isFrozen(book.held().get('a'))).toBe(true)
    expect(desk.asks).toEqual([])
    expect(bookOf(desk.read).held().size).toBe(0)
    book.close()
    // Nothing changed: nothing is kept again.
    expect(kept.saves).toEqual([])
  })

  it('reads the kept cards in their turn all the same, and says nothing while they stand as they were kept', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    desk.answers.set('b', READ)
    const kept = memoryKeeper(known(['a', UNREAD], ['b', READ]))
    const book = bookOf(desk.read, kept.keeper)
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a', 'b'))
    expect(book.held().size).toBe(2)
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS + 60_000)
    expect(desk.asks).toEqual(['a', 'b'])
    expect(changed).not.toHaveBeenCalled()
    expect(kept.saves).toEqual([])
    book.close()
    expect(kept.saves).toEqual([])
  })

  it('says a kept card anew when its ledger is not what was kept, and keeps that', async () => {
    const desk = reader()
    desk.answers.set('a', READ)
    const kept = memoryKeeper(known(['a', UNREAD]))
    const book = bookOf(desk.read, kept.keeper)
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    expect(book.held().get('a')).toEqual(READ)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(kept.saves).toEqual([])
    await vi.advanceTimersByTimeAsync(REST_KEEP_DELAY_MS - 1)
    expect(kept.saves).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(kept.saves).toEqual([known(['a', READ])])
    book.close()
    expect(kept.saves.length).toBe(1)
  })

  it('forgets a kept card that is no longer offline, or gone, at the first build, and keeps the rest', async () => {
    const desk = reader()
    const kept = memoryKeeper(known(['a', UNREAD], ['woken', READ], ['gone', READ]))
    const book = bookOf(desk.read, kept.keeper)
    const changed = vi.fn()
    book.onChange(changed)
    book.see([...offline('a'), { id: 'woken', phase: 'thinking' }])
    expect(book.held()).toEqual(known(['a', UNREAD]))
    // A row that is not offline carries none of it: nobody is told.
    expect(changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(REST_KEEP_DELAY_MS)
    expect(kept.saves).toEqual([known(['a', UNREAD])])
    book.close()
  })

  it('keeps every change of a moment in one write, and the changes after it in the next', async () => {
    const desk = reader()
    for (const id of ['a', 'b', 'c']) desk.answers.set(id, UNREAD)
    const kept = memoryKeeper()
    const book = createRestReplyBook(desk.read, { pause: () => Promise.resolve(), kept: kept.keeper, sweepDelayMs: 0, sweepGapMs: 100 })
    book.see(offline('a', 'b', 'c'))
    await vi.advanceTimersByTimeAsync(0)
    expect([...book.held().keys()]).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(REST_KEEP_DELAY_MS - 1)
    expect(kept.saves).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    // a at 0, b at 100, c at 200: all three by the time the first write is due.
    expect(kept.saves).toEqual([known(['a', UNREAD], ['b', UNREAD], ['c', UNREAD])])
    desk.answers.set('b', READ)
    book.touch('b')
    await vi.advanceTimersByTimeAsync(REST_KEEP_DELAY_MS)
    expect(kept.saves.length).toBe(2)
    expect(kept.saves[1]).toEqual(known(['a', UNREAD], ['b', READ], ['c', UNREAD]))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(kept.saves.length).toBe(2)
    book.close()
  })

  it('keeps a card it can no longer read as not known', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const kept = memoryKeeper(known(['a', UNREAD], ['b', READ]))
    const book = bookOf(desk.read, kept.keeper)
    book.see(offline('a', 'b'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS + 60_000)
    expect(book.held()).toEqual(known(['a', UNREAD]))
    expect(kept.saves).toEqual([known(['a', UNREAD])])
    book.close()
  })

  it('keeps a change still waiting when it closes, once, and nothing after', async () => {
    const desk = reader()
    desk.answers.set('a', READ)
    const kept = memoryKeeper(known(['a', UNREAD]))
    const book = bookOf(desk.read, kept.keeper)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    expect(kept.saves).toEqual([])
    book.close()
    expect(kept.saves).toEqual([known(['a', READ])])
    expect(vi.getTimerCount()).toBe(0)
    book.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(kept.saves.length).toBe(1)
  })

  it('goes on knowing nothing when what was kept cannot be read, and says so', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const desk = reader()
    const book = bookOf(desk.read, {
      load: () => {
        throw new Error('no reading')
      },
      save: () => {}
    })
    expect(book.held().size).toBe(0)
    expect(said).toHaveBeenCalledTimes(1)
    book.close()
  })

  it('goes on when it cannot keep, says so each time, and tries again at the next change', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const desk = reader()
    desk.answers.set('a', UNREAD)
    let tries = 0
    const book = bookOf(desk.read, {
      load: () => new Map(),
      save: () => {
        tries += 1
        throw new Error('no writing')
      }
    })
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS + REST_KEEP_DELAY_MS)
    expect(tries).toBe(1)
    expect(said).toHaveBeenCalledTimes(1)
    expect(book.held().get('a')).toEqual(UNREAD)
    expect(changed).toHaveBeenCalledTimes(1)
    desk.answers.set('a', READ)
    book.touch('a')
    await vi.advanceTimersByTimeAsync(REST_KEEP_DELAY_MS)
    expect(tries).toBe(2)
    expect(book.held().get('a')).toEqual(READ)
    book.close()
  })

  it('keeps nothing without a keeper', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    expect(book.held().get('a')).toEqual(UNREAD)
    // The sweep's own timers are done, and no write waits.
    expect(vi.getTimerCount()).toBe(0)
    book.close()
  })
})

const turn = (index: number, reply: string, extra: Partial<TurnRecord> = {}): TurnRecord => ({
  index,
  prompt: `ask ${index}`,
  reply,
  startedAt: index * 10,
  endedAt: index * 10 + 5,
  ...extra
})

describe('the book the fleet is mounted with, given a file', () => {
  const books: RestReplyBook[] = []
  afterEach(() => void books.splice(0).forEach((book) => book.close()))

  it('begins with what the file says, and writes the file when that changes', async () => {
    const file = fileIn()
    restReplyKeeper(file).save(known(['kept', { endedAt: 15, seen: false }], ['left', READ]))
    const book = restReplyBookFor({ turnsOf: async () => [turn(1, 'done', { seenAt: 99 })], restKeptFile: file })!
    books.push(book)
    expect(book.held()).toEqual(known(['kept', { endedAt: 15, seen: false }], ['left', READ]))
    // The first build: one of them is offline still, the other is gone.
    book.see(offline('kept'))
    await vi.waitFor(() => expect(restReplyKeeper(file).load()).toEqual(known(['kept', { endedAt: 15, seen: false }])), { timeout: 3_000 })
    // Closed with a change waiting (none here): the file stands as it was last written.
    book.close()
    expect(restReplyKeeper(file).load()).toEqual(known(['kept', { endedAt: 15, seen: false }]))
  })

  it('keeps nothing, and makes no file, when it is given none', async () => {
    const file = fileIn()
    const book = restReplyBookFor({ turnsOf: async () => [turn(1, 'done')] })!
    books.push(book)
    expect(book.held().size).toBe(0)
    book.see(offline('a'))
    book.close()
    expect(existsSync(path.dirname(file))).toBe(false)
  })
})

describe('the first snapshot of a start', () => {
  const services: FleetService[] = []
  afterEach(() => void services.splice(0).forEach((service) => service.close()))

  it('says of an offline agent what the run before knew, before its card is read', async () => {
    const asks: string[] = []
    const kept = memoryKeeper(known(['g1', { endedAt: 1_800_000_000_500, seen: true }], ['a1', READ]))
    const book = createRestReplyBook(
      async (id) => {
        asks.push(id)
        return { endedAt: 1_800_000_000_500, seen: true }
      },
      { kept: kept.keeper, sweepDelayMs: 40, sweepGapMs: 0, pause: () => Promise.resolve() }
    )
    const desk = fakeDesktop({ restReply: book })
    services.push(desk.service)
    // Nothing live and no probe: Cleo is offline in the very first build (phase.ts).
    desk.setProbe(new Map())
    const snapshot = desk.service.current().snapshot
    const agents = snapshot.workspaces.flatMap((workspace) => workspace.agents)
    const cleo = agents.find((agent) => agent.id === 'g1')
    expect(cleo?.phase).toBe('offline')
    expect(cleo?.lastReply).toEqual({ endedAt: 1_800_000_000_500, seen: true })
    // Ada is at work: what was kept of her last rest is not hers now.
    const ada = agents.find((agent) => agent.id === 'a1')
    expect(ada?.phase).toBe('thinking')
    expect('lastReply' in ada!).toBe(false)
    expect(asks).toEqual([])
    assertSnapshot(snapshot)
    // And the card is read in its turn all the same.
    await vi.waitFor(() => expect(asks).toEqual(['g1']))
    expect(book.held()).toEqual(known(['g1', { endedAt: 1_800_000_000_500, seen: true }]))
  })
})

describe('the file on a disk', () => {
  it('is what the keeper wrote, read back as text', () => {
    const file = fileIn()
    restReplyKeeper(file, STAMP).save(known(['a1', UNREAD]))
    expect(readFileSync(file, 'utf8')).toBe('{"v":1,"parsers":"p1","turns":1,"rest":{"a1":[25,0]}}')
  })
})
