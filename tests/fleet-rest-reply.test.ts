// Whether an agent at rest was read, said by its machine (src/main/fleet/rest-reply.ts): the fact is the one the
// app finds by asking the ledger, a card is read when something can have changed it, and only an offline agent's
// row carries it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFleet, type FleetInput } from '../src/main/fleet/build'
import {
  REST_SETTLE_MS,
  REST_SWEEP_DELAY_MS,
  REST_SWEEP_GAP_MS,
  createRestReplyBook,
  lastReplyRow,
  newestReplyOf,
  repliedWithWords,
  restReplyReader,
  type RestReply
} from '../src/main/fleet/rest-reply'
import type { TerminalNodeData } from '../src/shared/model'
import { pageTurns, type TurnRecord } from '../src/shared/turn'
import { terminal } from './fleet-fixture'

const turn = (index: number, reply: string, extra: Partial<TurnRecord> = {}): TurnRecord => ({
  index,
  prompt: `ask ${index}`,
  reply,
  startedAt: index * 10,
  endedAt: index * 10 + 5,
  ...extra
})

/** The code points Go's unicode.IsSpace takes for space: written out here, apart from the source's pattern. */
const GO_SPACES = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000]
const goSpace = new Set(GO_SPACES)
/** strings.TrimSpace(reply) != "" (native/app/slip_tail.go · slipReplied). */
const appSaysWords = (reply: string): boolean => Array.from(reply).some((char) => !goSpace.has(char.codePointAt(0)!))

/**
 * What the app finds by asking: the ledger's newest turn, then its newest eight, thirty-two and all of them, while
 * the ledger has more and none of those held has words (native/app/slip_tail.go), each tail cut as GET /turns cuts it.
 */
function appFinds(ledger: TurnRecord[]): TurnRecord | undefined {
  for (const tail of [1, 8, 32, 0]) {
    const page = tail === 0 ? { turns: ledger, total: ledger.length } : pageTurns(ledger, { limit: tail })
    const hit = page.turns.findLast((one) => appSaysWords(one.reply))
    if (hit) return hit
    if (page.total <= page.turns.length) return undefined
  }
  return undefined
}

/** A seeded generator: the same ledgers on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

describe('a turn answered with words', () => {
  it('is decided as the app decides it: every space of Go alone is no words', () => {
    for (const code of GO_SPACES) expect(repliedWithWords(String.fromCodePoint(code)), code.toString(16)).toBe(false)
    expect(repliedWithWords(GO_SPACES.map((code) => String.fromCodePoint(code)).join(''))).toBe(false)
    expect(repliedWithWords('')).toBe(false)
  })
  it('takes for words what Go does not trim, though JavaScript would', () => {
    // A byte order mark and the Mongolian vowel separator: String.prototype.trim drops the first.
    expect(repliedWithWords('\ufeff')).toBe(true)
    expect(repliedWithWords('\u180e')).toBe(true)
    expect(repliedWithWords('\u200b')).toBe(true)
    expect(repliedWithWords(' \n a \t')).toBe(true)
  })
  it('is not a reply that is no text', () => {
    for (const none of [undefined, null, 0, {}, []]) expect(repliedWithWords(none)).toBe(false)
  })
})

describe('the newest reply of a ledger', () => {
  it('is the newest turn answered with words, with its end and whether a read of it is kept', () => {
    expect(newestReplyOf([turn(1, 'one', { seenAt: 9 }), turn(2, 'two')])).toEqual({ endedAt: 25, seen: false })
    expect(newestReplyOf([turn(1, 'one'), turn(2, 'two', { seenAt: 9 })])).toEqual({ endedAt: 25, seen: true })
  })
  it('passes over newer turns without words', () => {
    const ledger = [turn(1, 'one', { seenAt: 9 }), turn(2, ''), turn(3, ' \n\u00a0')]
    expect(newestReplyOf(ledger)).toEqual({ endedAt: 15, seen: true })
  })
  it('is none for an agent that never answered with words', () => {
    expect(newestReplyOf([])).toEqual({ endedAt: null, seen: false })
    expect(newestReplyOf([turn(1, ''), turn(2, '\t')])).toEqual({ endedAt: null, seen: false })
  })
  it('takes a read kept at time zero for a read, and a read taken back for none', () => {
    expect(newestReplyOf([turn(1, 'one', { seenAt: 0 })]).seen).toBe(true)
    expect(newestReplyOf([turn(1, 'one', { seenAt: null as unknown as number })]).seen).toBe(false)
    expect(newestReplyOf([turn(1, 'one', { seenAt: undefined })]).seen).toBe(false)
  })
  it('says zero for an end that is no number, as the app reads an absent one', () => {
    expect(newestReplyOf([turn(1, 'one', { endedAt: undefined as unknown as number })])).toEqual({ endedAt: 0, seen: false })
    expect(newestReplyOf([turn(1, 'one', { endedAt: Number.NaN })])).toEqual({ endedAt: 0, seen: false })
  })
  it('is what the app finds by asking for the ends of the ledger, on four hundred ledgers', () => {
    const random = seeded(20261226)
    const replies = ['', '', ' ', '\n\t', '\u00a0', '\u3000 ', 'words', 'more words', '\ufeff', ' a ']
    let withWords = 0
    let furtherBack = 0
    for (let n = 0; n < 400; n += 1) {
      const length = Math.floor(random() * 70)
      // Runs of wordless turns at the end, longer than one tail and the next, are what the rungs are for.
      const quietTail = random() < 0.5 ? Math.floor(random() * 45) : 0
      const ledger = Array.from({ length }, (_, i) =>
        turn(i + 1, i >= length - quietTail ? replies[Math.floor(random() * 5)] : replies[Math.floor(random() * replies.length)], {
          ...(random() < 0.5 ? { seenAt: Math.floor(random() * 1000) } : {})
        })
      )
      const hit = appFinds(ledger)
      const want: RestReply = hit ? { endedAt: hit.endedAt, seen: hit.seenAt != null } : { endedAt: null, seen: false }
      expect(newestReplyOf(ledger), `ledger ${n}`).toEqual(want)
      if (hit) withWords += 1
      if (hit && hit.index < length) furtherBack += 1
    }
    // The ledgers are not all of one kind.
    expect(withWords).toBeGreaterThan(200)
    expect(furtherBack).toBeGreaterThan(100)
    expect(400 - withWords).toBeGreaterThan(20)
  })
  it('is read from the turns the reader is given', async () => {
    // Its newest turn has no words: the whole ledger is what the reader looks through.
    const turnsOf = vi.fn(async (id: string) => (id === 'a' ? [turn(1, 'one', { seenAt: 3 }), turn(2, '')] : []))
    const read = restReplyReader(turnsOf)
    expect(await read('a')).toEqual({ endedAt: 15, seen: true })
    expect(await read('b')).toEqual({ endedAt: null, seen: false })
    expect(turnsOf.mock.calls).toEqual([['a'], ['b']])
  })
})

describe("the fact as a row carries it", () => {
  it('is an end and a read, an end alone, or nothing at all', () => {
    expect(lastReplyRow({ endedAt: 25, seen: true })).toEqual({ endedAt: 25, seen: true })
    expect(lastReplyRow({ endedAt: 25, seen: false })).toEqual({ endedAt: 25 })
    expect(lastReplyRow({ endedAt: 0, seen: false })).toEqual({ endedAt: 0 })
    expect(lastReplyRow({ endedAt: null, seen: false })).toEqual({})
    expect(lastReplyRow({ endedAt: null, seen: true })).toEqual({})
  })
})

/** A reader whose answers the test sets, and may hold back. */
function reader() {
  const asks: string[] = []
  const answers = new Map<string, RestReply | null | Error>()
  const gates = new Map<string, Array<() => void>>()
  let inFlight = 0
  let mostInFlight = 0
  const read = async (id: string): Promise<RestReply | null> => {
    asks.push(id)
    inFlight += 1
    mostInFlight = Math.max(mostInFlight, inFlight)
    // The answer is what the ledger held when it was asked, however long the read takes.
    const answer = answers.get(id) ?? null
    if (gates.has(id)) await new Promise<void>((resolve) => gates.get(id)!.push(resolve))
    inFlight -= 1
    if (answer instanceof Error) throw answer
    return answer
  }
  return {
    read,
    asks,
    answers,
    hold: (id: string) => void gates.set(id, []),
    release: (id: string) => {
      const waiting = gates.get(id) ?? []
      gates.delete(id)
      for (const go of waiting) go()
    },
    mostInFlight: () => mostInFlight
  }
}

const UNREAD: RestReply = { endedAt: 25, seen: false }
const READ: RestReply = { endedAt: 25, seen: true }
const offline = (...ids: string[]) => ids.map((id) => ({ id, phase: 'offline' as const }))
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
/** A book whose pause between two cards is no time at all, so the clock of a test is the timers' alone. */
const bookOf = (read: (id: string) => Promise<RestReply | null>) => createRestReplyBook(read, { pause: () => Promise.resolve() })

describe('the book of newest replies', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it("reads the cards first seen offline after a start's own work, each in its turn, a gap apart", async () => {
    const desk = reader()
    for (const id of ['a', 'b', 'c']) desk.answers.set(id, UNREAD)
    const book = bookOf(desk.read)
    book.see([...offline('a', 'b'), { id: 'c', phase: 'idle' }])
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS - 1)
    expect(desk.asks).toEqual([])
    expect(book.held().size).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(desk.asks).toEqual(['a'])
    expect(book.held().get('a')).toEqual(UNREAD)
    await vi.advanceTimersByTimeAsync(REST_SWEEP_GAP_MS - 1)
    expect(desk.asks).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(1)
    expect(desk.asks).toEqual(['a', 'b'])
    await vi.advanceTimersByTimeAsync(60_000)
    // The one that is not offline is never read, and the two are read once.
    expect(desk.asks).toEqual(['a', 'b'])
    expect([...book.held().keys()]).toEqual(['a', 'b'])
    book.close()
  })

  it('reads a card first seen later in its turn too, without the wait of a start', async () => {
    const desk = reader()
    for (const id of ['a', 'z']) desk.answers.set(id, UNREAD)
    const book = bookOf(desk.read)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    book.see(offline('a', 'z'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_GAP_MS - 1)
    expect(desk.asks).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(1)
    expect(desk.asks).toEqual(['a', 'z'])
    book.close()
  })

  it('reads a card that goes offline at once, and once more when the harness has written its last', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see([{ id: 'a', phase: 'replied' }])
    await settle()
    expect(desk.asks).toEqual([])
    book.see(offline('a'))
    await settle()
    expect(desk.asks).toEqual(['a'])
    expect(book.held().get('a')).toEqual(UNREAD)
    expect(changed).toHaveBeenCalledTimes(1)
    // The turn's end was written after the pane had gone.
    desk.answers.set('a', { endedAt: 31, seen: false })
    await vi.advanceTimersByTimeAsync(REST_SETTLE_MS - 1)
    expect(desk.asks).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(1)
    expect(desk.asks).toEqual(['a', 'a'])
    expect(book.held().get('a')).toEqual({ endedAt: 31, seen: false })
    expect(changed).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['a', 'a'])
    book.close()
  })

  it('does not read again a card seen offline build after build', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    for (let n = 0; n < 5; n += 1) book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    for (let n = 0; n < 5; n += 1) book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['a'])
    book.close()
  })

  it('reads a card again at once when a mark of it is written', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    expect(book.held().get('a')).toEqual(UNREAD)
    desk.answers.set('a', READ)
    book.touch('a')
    await settle()
    expect(desk.asks).toEqual(['a', 'a'])
    expect(book.held().get('a')).toEqual(READ)
    expect(changed).toHaveBeenCalledTimes(2)
    book.close()
  })

  it('reads a card with a mark written before its turn came, at once and only once', async () => {
    const desk = reader()
    for (const id of ['a', 'b']) desk.answers.set(id, READ)
    const book = bookOf(desk.read)
    book.see(offline('a', 'b'))
    book.touch('b')
    await settle()
    expect(desk.asks).toEqual(['b'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['b', 'a'])
    book.close()
  })

  it('reads nothing for a mark of a card that is not offline, or not known', async () => {
    const desk = reader()
    const book = bookOf(desk.read)
    book.see([{ id: 'a', phase: 'idle' }])
    book.touch('a')
    book.touch('nobody')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual([])
    book.close()
  })

  it('reads again a card whose mark was written while it was being read: the read asked first says the older ledger', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    book.see([{ id: 'a', phase: 'idle' }])
    book.see(offline('a'))
    desk.hold('a')
    await settle()
    expect(desk.asks).toEqual(['a'])
    // The read lands in the ledger while the first answer is on its way.
    desk.answers.set('a', READ)
    book.touch('a')
    desk.release('a')
    await settle()
    expect(desk.asks).toEqual(['a', 'a'])
    expect(book.held().get('a')).toEqual(READ)
    book.close()
  })

  it('forgets a card that is no longer offline, and throws away what was being read of it', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see([{ id: 'a', phase: 'idle' }])
    book.see(offline('a'))
    await settle()
    expect(book.held().get('a')).toEqual(UNREAD)
    // It is woken: its row carries none of this, and nobody is told for it.
    book.see([{ id: 'a', phase: 'thinking' }])
    expect(book.held().has('a')).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)
    // The second look after it went offline does not read a card at work.
    await vi.advanceTimersByTimeAsync(REST_SETTLE_MS)
    expect(desk.asks).toEqual(['a'])

    // Offline again, and woken while the read is on its way: the answer is its last rest's.
    desk.hold('a')
    book.see(offline('a'))
    await settle()
    expect(desk.asks).toEqual(['a', 'a'])
    book.see([{ id: 'a', phase: 'thinking' }])
    desk.release('a')
    await settle()
    expect(book.held().has('a')).toBe(false)
    // And at its next rest it is read anew.
    desk.answers.set('a', { endedAt: 99, seen: false })
    book.see(offline('a'))
    await settle()
    expect(book.held().get('a')).toEqual({ endedAt: 99, seen: false })
    book.close()
  })

  it('does not read a card that was woken before its turn came', async () => {
    const desk = reader()
    for (const id of ['a', 'b']) desk.answers.set(id, UNREAD)
    const book = bookOf(desk.read)
    book.see(offline('a', 'b'))
    book.see([...offline('a'), { id: 'b', phase: 'thinking' }])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['a'])
    expect([...book.held().keys()]).toEqual(['a'])
    book.close()
  })

  it('forgets a card that left the fleet', async () => {
    const desk = reader()
    for (const id of ['a', 'b']) desk.answers.set(id, UNREAD)
    const book = bookOf(desk.read)
    book.see(offline('a', 'b'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS + REST_SWEEP_GAP_MS)
    expect([...book.held().keys()]).toEqual(['a', 'b'])
    book.see(offline('b'))
    expect([...book.held().keys()]).toEqual(['b'])
    book.touch('a')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['a', 'b'])
    book.close()
  })

  it('tells nobody of an answer that is the same', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    const before = book.held()
    desk.answers.set('a', { ...UNREAD })
    book.touch('a')
    await settle()
    expect(desk.asks).toEqual(['a', 'a'])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(book.held()).toBe(before)
    book.close()
  })

  it('does not speak for a card that cannot be read, and takes back what it said of one', async () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    const desk = reader()
    desk.answers.set('a', new Error('ledger on fire'))
    desk.answers.set('b', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see(offline('a', 'b'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS + REST_SWEEP_GAP_MS)
    expect([...book.held().keys()]).toEqual(['b'])
    expect(failed).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    // A mark was written and the ledger cannot be read after it: what was said may be stale.
    desk.answers.set('b', null)
    book.touch('b')
    await settle()
    expect(book.held().size).toBe(0)
    expect(changed).toHaveBeenCalledTimes(2)
    // It is read again when asked again.
    desk.answers.set('a', READ)
    book.touch('a')
    await settle()
    expect(book.held().get('a')).toEqual(READ)
    book.close()
  })

  it('reads one card at a time', async () => {
    const desk = reader()
    for (const id of ['a', 'b', 'c']) desk.answers.set(id, UNREAD)
    const book = bookOf(desk.read)
    book.see(['a', 'b', 'c'].map((id) => ({ id, phase: 'idle' as const })))
    desk.hold('a')
    book.see(offline('a', 'b', 'c'))
    await settle()
    expect(desk.asks).toEqual(['a'])
    desk.release('a')
    await settle()
    expect(desk.asks).toEqual(['a', 'b', 'c'])
    expect(desk.mostInFlight()).toBe(1)
    book.close()
  })

  it('replaces what it holds and never edits it', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    desk.answers.set('b', UNREAD)
    const book = bookOf(desk.read)
    book.see(offline('a', 'b'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    const first = book.held()
    const entry = first.get('a')!
    await vi.advanceTimersByTimeAsync(REST_SWEEP_GAP_MS)
    expect(book.held()).not.toBe(first)
    expect(first.has('b')).toBe(false)
    expect(Object.isFrozen(entry)).toBe(true)
    // The answer the reader gave is not the object held.
    expect(entry).not.toBe(UNREAD)
    desk.answers.set('a', READ)
    book.touch('a')
    await settle()
    expect(entry).toEqual(UNREAD)
    expect(book.held().get('a')).toEqual(READ)
    book.close()
  })

  it('reads nothing once closed, and tells nobody', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    desk.answers.set('b', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    book.onChange(changed)
    book.see([{ id: 'b', phase: 'idle' }])
    desk.hold('b')
    book.see(offline('a', 'b'))
    await settle()
    expect(desk.asks).toEqual(['b'])
    // One card waits for its turn, the other for its second look.
    expect(vi.getTimerCount()).toBe(2)
    book.close()
    expect(vi.getTimerCount()).toBe(0)
    desk.release('b')
    await vi.advanceTimersByTimeAsync(60_000)
    book.see([...offline('a', 'b', 'c'), { id: 'd', phase: 'idle' }])
    book.see(offline('a', 'b', 'c', 'd'))
    book.touch('a')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(desk.asks).toEqual(['b'])
    expect(changed).not.toHaveBeenCalled()
    expect(book.held().size).toBe(0)
  })

  it('stops telling a listener that left', async () => {
    const desk = reader()
    desk.answers.set('a', UNREAD)
    const book = bookOf(desk.read)
    const changed = vi.fn()
    const leave = book.onChange(changed)
    leave()
    book.see(offline('a'))
    await vi.advanceTimersByTimeAsync(REST_SWEEP_DELAY_MS)
    expect(book.held().size).toBe(1)
    expect(changed).not.toHaveBeenCalled()
    book.close()
  })
})

describe("an offline agent's row", () => {
  const node = (id: string): TerminalNodeData => terminal(id, id, 'claude') as TerminalNodeData
  // One ledger for every build: a row is kept by its inputs' identity (row-memo.ts).
  const ledger = new Map<string, TurnRecord[]>([
    ['off', [{ index: 1, prompt: 'p', reply: 'Old', startedAt: 1, endedAt: 2, seenAt: 3 }]],
    ['fresh', [{ index: 1, prompt: 'p', reply: 'New', startedAt: 1, endedAt: 2 }]]
  ])
  const workspaces: FleetInput['workspaces'] = [
    {
      meta: { id: 'w1', name: 'One', dir: '/w', dirs: ['/w'], icon: '' },
      state: { name: 'One', dir: '/w', dirs: ['/w'], nodes: [node('off'), node('none'), node('fresh'), node('busy')], connections: [] }
    }
  ]
  const input = (restReply?: ReadonlyMap<string, RestReply>, extra: Partial<FleetInput> = {}): FleetInput => ({
    workspaces,
    focusedWorkspaceId: 'w1',
    live: new Map(),
    // `off` and `none` have nothing live; `fresh` rests on a turn nobody read; `busy` is at work.
    probe: new Map([['busy', 'working']]),
    ledger,
    tuning: () => null,
    harnessOf: () => 'claude',
    memory: new Map(),
    now: 0,
    restReply,
    ...extra
  })
  const agents = (built: ReturnType<typeof buildFleet>) => Object.fromEntries(built.workspaces[0].agents.map((agent) => [agent.id, agent]))

  it('carries its newest reply: read, unread, or never answered', () => {
    const told = new Map<string, RestReply>([
      ['off', { endedAt: 25, seen: true }],
      ['none', { endedAt: null, seen: false }]
    ])
    const rows = agents(buildFleet(input(told)))
    expect(rows.off.phase).toBe('offline')
    expect(rows.off.lastReply).toEqual({ endedAt: 25, seen: true })
    expect(rows.none.phase).toBe('offline')
    expect(rows.none.lastReply).toEqual({})
    expect(agents(buildFleet(input(new Map([['off', { endedAt: 25, seen: false }]])))).off.lastReply).toEqual({ endedAt: 25 })
  })

  it('carries nothing while its card was not read, and a view asks', () => {
    const rows = agents(buildFleet(input(new Map())))
    expect('lastReply' in rows.off).toBe(false)
    expect('lastReply' in agents(buildFleet(input())).off).toBe(false)
  })

  it('is the only row that carries it: an agent in any other phase says nothing, whatever is held', () => {
    const told = new Map<string, RestReply>(['off', 'none', 'fresh', 'busy'].map((id) => [id, { endedAt: 25, seen: true }]))
    const rows = agents(buildFleet(input(told)))
    expect(rows.fresh.phase).toBe('replied')
    expect(rows.busy.phase).toBe('thinking')
    expect('lastReply' in rows.fresh).toBe(false)
    expect('lastReply' in rows.busy).toBe(false)
    expect(rows.off.lastReply).toEqual({ endedAt: 25, seen: true })
  })

  it('is made again when the fact changes and kept while it stands', async () => {
    const { RowMemo } = await import('../src/main/fleet/row-memo')
    const rows = new RowMemo()
    const unread: RestReply = { endedAt: 25, seen: false }
    const first = buildFleet(input(new Map([['off', unread]]), { rows }))
    const again = buildFleet(input(new Map([['off', unread]]), { rows, memory: first.memory }))
    expect(agents(again).off).toBe(agents(first).off)
    const after = buildFleet(input(new Map([['off', { endedAt: 25, seen: true }]]), { rows, memory: again.memory }))
    expect(agents(after).off).not.toBe(agents(first).off)
    expect(agents(after).off.lastReply).toEqual({ endedAt: 25, seen: true })
    // The rows that say nothing of it did not move.
    expect(agents(after).busy).toBe(agents(first).busy)
    const gone = buildFleet(input(new Map(), { rows, memory: after.memory }))
    expect('lastReply' in agents(gone).off).toBe(false)
  })
})
