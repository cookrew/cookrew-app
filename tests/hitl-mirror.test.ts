// THE BAR'S BOOK IS THE MACHINE'S (owner, 2026-12-05; design
// docs/hitl-clear-2026-12-05 · 4). What was looked at, a wait dismissed, a face
// put off: rows in that machine's activity log (shared/hitl-book.ts), folded by
// every surface the same way. The renderer keeps no book of its own any more:
// bar-seen.ts mirrors the rows, asks the machine for the one starting point, and
// hands what this device's old localStorage book held over to its machine once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_HITL_BOOK, HITL_BOOK_TYPES, rowOfMark, SNOOZE_MS, type BookRow, type HitlMark } from '../src/shared/hitl-book'
import type { LogEvent } from '../src/renderer/src/zoom/hitl-artifacts'

const B = '22222222-2222-4222-8222-222222222222'

const row = (mark: HitlMark, timestamp = 1_000): BookRow => ({ ...rowOfMark(mark), entityId: mark.id, actor: 'user', timestamp })
const ev = (type: string, id: string, at: number, over: Partial<LogEvent> = {}): LogEvent => ({
  type, entityId: id, entityName: `card ${id}`, workspaceId: 'w1', workspaceName: 'Cookrew Dev', actor: 'agent', timestamp: at, ...over
})
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0))
}

function memory(seed: Record<string, string> = {}) {
  const held = new Map(Object.entries(seed))
  return {
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key)
  }
}

interface FakeApi {
  hitlCutoff?: () => Promise<number>
  hitlBook?: () => Promise<{ cutoff: number; rows: unknown[] }>
  hitlMarks?: (marks: unknown[]) => Promise<number>
  callMachine?: (machineId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<unknown>
}

async function load(api: FakeApi, seed: Record<string, string> = {}) {
  vi.resetModules()
  const storage = memory(seed)
  vi.stubGlobal('window', { cookrew: api, localStorage: storage, location: { origin: 'http://localhost', href: 'http://localhost/', search: '', hash: '', pathname: '/' }, addEventListener: () => undefined, removeEventListener: () => undefined })
  vi.stubGlobal('localStorage', storage)
  const seen = await import('../src/renderer/src/zoom/bar-seen')
  return { seen, storage }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('the mirror: rows folded, nothing kept on this device', () => {
  it('a read mark or the owner’s own change is a look; a snooze holds the face until it runs out or the card changes', async () => {
    const { seen } = await load({})
    const { artifactInbox, foldArtifacts, EMPTY_ARTIFACTS } = await import('../src/renderer/src/zoom/hitl-artifacts')
    const place = { workspaces: new Map([['w1', { name: 'Cookrew Dev', icon: null }]]), here: null, onCanvas: () => false }
    const pool = [...foldArtifacts(EMPTY_ARTIFACTS, [ev('note.updated', 'a', 20), ev('note.updated', 'b', 30), ev('note.updated', 'c', 40)]).entries.values()]
    let book = seen.withCutoff(seen.EMPTY_BOOK, 0)
    expect(artifactInbox(pool, book, place, 100).map((e) => e.id)).toEqual(['c', 'b', 'a'])
    book = seen.foldSeen(book, [
      row({ kind: 'read', what: 'item', id: 'a', at: 20 }),
      ev('note.updated', 'b', 35, { actor: 'user' }),
      row({ kind: 'snooze', what: 'item', id: 'c', at: 40, until: 500 })
    ])
    expect(artifactInbox(pool, book, place, 100)).toEqual([])
    // The snooze runs out: back.
    expect(artifactInbox(pool, book, place, 500).map((e) => e.id)).toEqual(['c'])
    // An agent changes a looked-at card again: back, whatever was marked before.
    const again = [...foldArtifacts(EMPTY_ARTIFACTS, [ev('note.updated', 'a', 50), ev('note.updated', 'c', 60)]).entries.values()]
    expect(artifactInbox(again, book, place, 100).map((e) => e.id)).toEqual(['c', 'a'])
  })

  it('nothing new folded is the same book (no re-render)', async () => {
    const { seen } = await load({})
    const book = seen.foldSeen(seen.EMPTY_BOOK, [row({ kind: 'read', what: 'item', id: 'a', at: 20 })])
    expect(seen.foldSeen(book, [row({ kind: 'read', what: 'item', id: 'a', at: 20 })])).toBe(book)
    expect(seen.foldSeen(book, [ev('terminal.booted', 't', 30)])).toBe(book)
  })

  it('the starting point is the machine’s, asked once; until it answers nothing is news', async () => {
    let answer: (at: number) => void = () => undefined
    const hitlCutoff = vi.fn(() => new Promise<number>((r) => (answer = r)))
    const { seen } = await load({ hitlCutoff, hitlMarks: vi.fn(async () => 0) })
    const off = seen.barSeen.subscribe(() => undefined)
    seen.barSeen.subscribe(() => undefined)
    expect(hitlCutoff).toHaveBeenCalledTimes(1)
    expect(seen.barSeen.get().cutoff).toBeNull()
    answer(1234)
    await flush()
    expect(seen.barSeen.get().cutoff).toBe(1234)
    off()
  })

  it('the machine’s book comes first: its starting point and its marks, folded there (GET /api/hitl/book)', async () => {
    const hitlCutoff = vi.fn(async () => 1)
    const hitlBook = vi.fn(async () => ({ cutoff: 50, rows: [row({ kind: 'read', what: 'item', id: 'a', at: 60 }), row({ kind: 'read', what: 'wait', id: 't1', at: 7 }), { junk: true }] }))
    const { seen } = await load({ hitlBook, hitlCutoff, hitlMarks: vi.fn(async () => 0) })
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(seen.barSeen.get().cutoff).toBe(50)
    expect(seen.barSeen.get().book.items.get('a')).toBe(60)
    expect(seen.barSeen.get().book.waits.get('t1')).toBe(7)
    expect(hitlCutoff).not.toHaveBeenCalled()
  })

  it('a machine that cannot give its book is asked for its starting point alone', async () => {
    const hitlCutoff = vi.fn(async () => 33)
    const { seen } = await load({ hitlBook: () => Promise.reject(new Error('404')), hitlCutoff, hitlMarks: vi.fn(async () => 0) })
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(hitlCutoff).toHaveBeenCalledTimes(1)
    expect(seen.barSeen.get().cutoff).toBe(33)
  })

  it('a machine that cannot say one (an older build) starts at the newest change its boot read held, for this session only', async () => {
    const { seen, storage } = await load({ hitlCutoff: () => Promise.reject(new Error('404')) })
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(seen.barSeen.get().cutoff).toBeNull()
    seen.barSeen.booted(77)
    expect(seen.barSeen.get().cutoff).toBe(77)
    expect([...storage.held.keys()]).toEqual([])
    // A surface with no such call at all: the same.
    const bare = await load({})
    bare.seen.barSeen.subscribe(() => undefined)
    bare.seen.barSeen.booted(5)
    expect(bare.seen.barSeen.get().cutoff).toBe(5)
  })

  it('a look is written to the machine as the owner’s mark, and counts at once', async () => {
    const hitlMarks = vi.fn(async (marks: unknown[]) => marks.length)
    const { seen } = await load({ hitlCutoff: async () => 0, hitlMarks })
    seen.barSeen.mark('n1', 20)
    expect(hitlMarks).toHaveBeenCalledWith([{ kind: 'read', what: 'item', id: 'n1', at: 20 }])
    expect(seen.barSeen.get().book.items.get('n1')).toBe(20)
    seen.barSeen.write([{ kind: 'snooze', what: 'agent', id: 't1', at: 5, until: 5 + SNOOZE_MS }])
    expect(hitlMarks).toHaveBeenLastCalledWith([{ kind: 'snooze', what: 'agent', id: 't1', at: 5, until: 5 + SNOOZE_MS }])
    expect(seen.barSeen.get().book.snoozes.get('agent:t1')).toEqual({ at: 5, until: 5 + SNOOZE_MS })
    // What the machine refuses anyway is never sent.
    seen.barSeen.write([{ kind: 'read', what: 'item', id: 'bad id!', at: 1 }])
    expect(hitlMarks).toHaveBeenCalledTimes(2)
  })
})

describe('the one hand-over of the old localStorage book', () => {
  const legacy = (cutoff: number, seen: Record<string, number>): string => JSON.stringify({ cutoff, seen })

  it('this machine’s: what was looked at after the machine’s starting point is posted as read marks, then the key goes', async () => {
    const hitlMarks = vi.fn(async (marks: unknown[]) => marks.length)
    const { seen, storage } = await load(
      { hitlCutoff: async () => 100, hitlMarks },
      { 'cookrew.bar-seen.v2': legacy(10, { old: 50, a: 150, b: 200, 'bad id!': 300 }), 'cookrew.bar-seen': '{}' }
    )
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(hitlMarks).toHaveBeenCalledWith([
      { kind: 'read', what: 'item', id: 'a', at: 150 },
      { kind: 'read', what: 'item', id: 'b', at: 200 }
    ])
    expect(storage.held.has('cookrew.bar-seen.v2')).toBe(false)
    expect(storage.held.has('cookrew.bar-seen')).toBe(false)
    expect(seen.barSeen.get().book.items.get('b')).toBe(200)
  })

  it('a long book goes in parts the machine takes; nothing newer than its starting point is no write at all', async () => {
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`n${i}`, 1_000 + i]))
    const hitlMarks = vi.fn(async (marks: unknown[]) => marks.length)
    const { seen, storage } = await load({ hitlCutoff: async () => 0, hitlMarks }, { 'cookrew.bar-seen.v2': legacy(0, many) })
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(hitlMarks.mock.calls.map(([marks]) => marks.length)).toEqual([100, 100, 50])
    expect(storage.held.has('cookrew.bar-seen.v2')).toBe(false)
    const none = vi.fn(async () => 0)
    const quiet = await load({ hitlCutoff: async () => 9_999, hitlMarks: none }, { 'cookrew.bar-seen.v2': legacy(0, { a: 5 }) })
    quiet.seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(none).not.toHaveBeenCalled()
    expect(quiet.storage.held.has('cookrew.bar-seen.v2')).toBe(false)
  })

  it('a write that fails keeps the key for the next load', async () => {
    const { seen, storage } = await load(
      { hitlCutoff: async () => 0, hitlMarks: () => Promise.reject(new Error('offline')) },
      { 'cookrew.bar-seen.v2': legacy(0, { a: 5 }) }
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    seen.barSeen.subscribe(() => undefined)
    await flush()
    expect(storage.held.has('cookrew.bar-seen.v2')).toBe(true)
    error.mockRestore()
  })

  it('another machine’s: its starting point carries over to its own key, its looks are posted to it, and the book goes', async () => {
    const callMachine = vi.fn(async () => ({ status: 200, body: { written: 1 } }))
    const { seen, storage } = await load({ callMachine }, { [`cookrew.bar-seen.v2:${B}`]: legacy(40, { old: 30, n1: 60 }) })
    expect(seen.machineSeen.get(B).cutoff).toBe(40)
    await seen.machineSeen.handOver(B)
    expect(callMachine).toHaveBeenCalledWith(B, 'POST', 'api/hitl/marks', { marks: [{ kind: 'read', what: 'item', id: 'n1', at: 60 }] })
    expect(storage.held.has(`cookrew.bar-seen.v2:${B}`)).toBe(false)
    expect(storage.held.get(seen.cutoffKeyFor(B))).toBe('40')
    // Once a session.
    await seen.machineSeen.handOver(B)
    expect(callMachine).toHaveBeenCalledTimes(1)
  })

  it('another machine that refuses keeps its old book for the next load', async () => {
    const callMachine = vi.fn(async () => ({ status: 404, body: null }))
    const { seen, storage } = await load({ callMachine }, { [`cookrew.bar-seen.v2:${B}`]: legacy(40, { n1: 60 }) })
    await seen.machineSeen.handOver(B)
    expect(storage.held.has(`cookrew.bar-seen.v2:${B}`)).toBe(true)
  })
})

describe("another machine's book", () => {
  it('folds its own log rows, keeps its starting point under its own id, and writes marks to that machine', async () => {
    const callMachine = vi.fn(async () => ({ status: 200, body: { written: 1 } }))
    const { seen, storage } = await load({ callMachine })
    seen.machineSeen.cutoff(B, 10)
    seen.machineSeen.cutoff(B, 99)
    expect(seen.machineSeen.get(B).cutoff).toBe(10)
    expect(storage.held.get(seen.cutoffKeyFor(B))).toBe('10')
    seen.machineSeen.fold(B, [row({ kind: 'read', what: 'wait', id: 'a1', at: 7 })])
    expect(seen.machineSeen.get(B).book.waits.get('a1')).toBe(7)
    seen.machineSeen.mark(B, 'n1', 20)
    expect(callMachine).toHaveBeenCalledWith(B, 'POST', 'api/hitl/marks', { marks: [{ kind: 'read', what: 'item', id: 'n1', at: 20 }] })
    expect(seen.machineSeen.get(B).book.items.get('n1')).toBe(20)
    // Never this machine's own book.
    expect(seen.barSeen.get().book).toEqual(EMPTY_HITL_BOOK)
  })
})

describe('the clock the faces are judged at', () => {
  it('moves when a snooze runs out, and keeps no timer when nothing is put off', async () => {
    vi.useFakeTimers({ now: 1_000 })
    const { seen } = await load({ hitlCutoff: async () => 0, hitlMarks: async () => 1 })
    const heard = vi.fn()
    const off = seen.hitlClock.subscribe(heard)
    expect(seen.hitlClock.get()).toBe(1_000)
    expect(vi.getTimerCount()).toBe(0)
    seen.barSeen.write([{ kind: 'snooze', what: 'item', id: 'n1', at: 5, until: 61_000 }])
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen.hitlClock.get()).toBe(61_000)
    expect(heard).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    seen.barSeen.write([{ kind: 'snooze', what: 'item', id: 'n2', at: 5, until: 200_000 }])
    expect(vi.getTimerCount()).toBe(1)
    // Nobody reading: no timer.
    off()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the boot read of the log', () => {
  const api = (rows: { changes: LogEvent[]; rest: LogEvent[] }) => ({
    queryEvents: vi.fn(async (q?: unknown) => ((q as { limitPerType?: number }).limitPerType !== undefined && (q as { types: string[] }).types.includes('note.created') ? rows.changes : rows.rest)),
    onEvent: vi.fn((_cb: (raw: unknown) => void) => () => undefined)
  })

  it('reads the endings back to the oldest change, no marks (the book brings those), and hands every row to the book', async () => {
    const { createArtifactFeed, ENDING_TYPES } = await import('../src/renderer/src/zoom/hitl-artifacts')
    const own = ev('note.updated', 'm', 12, { actor: 'user' })
    const fake = api({ changes: [ev('note.created', 'n', 10), own], rest: [] })
    const folded: unknown[][] = []
    const booted: number[] = []
    createArtifactFeed(fake, { rows: (rows) => void folded.push([...rows]), booted: (at) => void booted.push(at) }).start()
    await flush()
    expect(fake.queryEvents).toHaveBeenNthCalledWith(2, { types: [...ENDING_TYPES], since: 10 })
    // The owner's own change is a look: it reaches the book.
    expect(folded.flat()).toContainEqual(expect.objectContaining({ type: 'note.updated', entityId: 'm', actor: 'user' }))
    expect(booted).toEqual([12])
  })

  it('with no change in the log, one read: nothing ended can matter', async () => {
    const { createArtifactFeed } = await import('../src/renderer/src/zoom/hitl-artifacts')
    const fake = api({ changes: [], rest: [] })
    createArtifactFeed(fake, { rows: () => undefined, booted: () => undefined }).start()
    await flush()
    expect(fake.queryEvents).toHaveBeenCalledTimes(1)
    expect(HITL_BOOK_TYPES.some((t) => JSON.stringify(fake.queryEvents.mock.calls).includes(t))).toBe(false)
  })

  it('every live row reaches the book, its details kept', async () => {
    const { createArtifactFeed, asLogEvent } = await import('../src/renderer/src/zoom/hitl-artifacts')
    let live: ((raw: unknown) => void) | null = null
    const fake = { queryEvents: vi.fn(async () => []), onEvent: vi.fn((cb: (raw: unknown) => void) => ((live = cb), () => undefined)) }
    const folded: unknown[] = []
    createArtifactFeed(fake, { rows: (rows) => void folded.push(...rows), booted: () => undefined }).start()
    await flush()
    const mark = { ...row({ kind: 'snooze', what: 'agent', id: 't', at: 1, until: 9 }), entityName: '', workspaceId: '', workspaceName: '' }
    live!(mark)
    expect(folded).toContainEqual(expect.objectContaining({ type: 'hitl.snoozed', details: mark.details }))
    // A details that is not words is dropped, the row kept.
    expect(asLogEvent({ ...mark, details: 5 })).not.toHaveProperty('details')
    expect(asLogEvent({ ...mark, details: 5 })).not.toBeNull()
  })
})

describe("another machine's book and starting point, in its round (GET api/hitl/book, else api/hitl/cutoff)", () => {
  const MINI = '0f8c7b1e-1234-4abc-9def-0123456789ab'
  type Answer = { status: number; body: unknown }

  async function setup(bookAnswer: () => Answer, cutoffAnswer: () => Answer = () => ({ status: 404, body: null })) {
    vi.useFakeTimers()
    const { createRemoteArtifactFeed, REMOTE_EVENTS_ROUTE, REMOTE_CUTOFF_ROUTE, REMOTE_BOOK_ROUTE } = await import('../src/renderer/src/zoom/remote-hitl')
    const call = vi.fn(async (_id: string, route: string): Promise<Answer> =>
      route === REMOTE_BOOK_ROUTE ? bookAnswer() : route === REMOTE_CUTOFF_ROUTE ? cutoffAnswer() : { status: 200, body: { events: [ev('note.updated', 'n', 70)] } })
    const cutoffs = new Map<string, number>()
    const device: [string, number][] = []
    const machine: [string, number][] = []
    const books: [string, readonly BookRow[]][] = []
    let round: ((ids: readonly string[]) => void) | null = null
    const feed = createRemoteArtifactFeed({
      call,
      machines: () => [MINI],
      rounds: (cb) => ((round = cb), () => void (round = null)),
      cutoffOf: (id) => cutoffs.get(id) ?? null,
      onCutoff: (id, at) => {
        device.push([id, at])
        cutoffs.set(id, at)
      },
      onMachineCutoff: (id, at) => {
        machine.push([id, at])
        cutoffs.set(id, at)
      },
      onBook: (id, rows) => void books.push([id, rows])
    })
    feed.subscribe(() => undefined)
    const tick = async (): Promise<void> => {
      round?.([MINI])
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(20_000)
    }
    const calls = (route: string): number => call.mock.calls.filter(([, r]) => r === route).length
    return { tick, device, machine, books, feed, calls, REMOTE_EVENTS_ROUTE, REMOTE_CUTOFF_ROUTE, REMOTE_BOOK_ROUTE }
  }

  it('its book answered: its own starting point and its marks, every round, in the round, with no timer of its own', async () => {
    const mark = row({ kind: 'read', what: 'wait', id: 'a1', at: 9 })
    const s = await setup(() => ({ status: 200, body: { cutoff: 55, rows: [mark, 'junk'] } }))
    expect(vi.getTimerCount()).toBe(0)
    await s.tick()
    expect(s.machine).toEqual([[MINI, 55]])
    expect(s.books).toEqual([[MINI, [mark]]])
    expect(s.device).toEqual([])
    expect(s.calls(s.REMOTE_EVENTS_ROUTE)).toBe(1)
    await s.tick()
    expect(s.calls(s.REMOTE_BOOK_ROUTE)).toBe(2)
    expect(s.calls(s.REMOTE_CUTOFF_ROUTE)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('no book (an older build): its starting point alone, asked once', async () => {
    const s = await setup(() => ({ status: 404, body: null }), () => ({ status: 200, body: { cutoff: 41 } }))
    await s.tick()
    expect(s.machine).toEqual([[MINI, 41]])
    expect(s.books).toEqual([])
    await s.tick()
    expect(s.calls(s.REMOTE_CUTOFF_ROUTE)).toBe(1)
  })

  it('neither (older still): this device’s starting point, as before, and the starting point not asked again', async () => {
    const s = await setup(() => ({ status: 403, body: null }), () => ({ status: 403, body: { error: 'not allowed' } }))
    await s.tick()
    expect(s.machine).toEqual([])
    expect(s.device).toEqual([[MINI, 70]])
    await s.tick()
    expect(s.calls(s.REMOTE_CUTOFF_ROUTE)).toBe(1)
  })

  it('no answer this round (a relay hiccup): asked again the next, and the log is still read', async () => {
    let status = 0
    const s = await setup(() => ({ status, body: status === 200 ? { cutoff: 9, rows: [] } : null }), () => ({ status: 0, body: null }))
    await s.tick()
    expect(s.calls(s.REMOTE_EVENTS_ROUTE)).toBe(1)
    status = 200
    await s.tick()
    expect(s.machine).toEqual([[MINI, 9]])
  })

  it("the book takes the machine's own over this device's, and keeps it for this session only", async () => {
    const { seen, storage } = await load({ callMachine: async () => ({ status: 200, body: {} }) })
    seen.machineSeen.cutoff(B, 10)
    seen.machineSeen.machineCutoff(B, 40)
    expect(seen.machineSeen.get(B).cutoff).toBe(40)
    seen.machineSeen.cutoff(B, 99)
    expect(seen.machineSeen.get(B).cutoff).toBe(40)
    expect(storage.held.get(seen.cutoffKeyFor(B))).toBe('10')
  })
})
