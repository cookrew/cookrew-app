// How the fleet's word of an offline agent's newest reply is wired (src/main/fleet/mount.ts): it reads the turns
// GET /turns answers with, and a mark written through the stream service reads the card again.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { restReplyBookFor } from '../src/main/fleet/mount'
import type { RestReplyBook } from '../src/main/fleet/rest-reply'
import { readMarks } from '../src/main/marks'
import { turnHistoryOf } from '../src/main/stream-adapters'
import { createStreamService, type StreamService } from '../src/main/stream-service'
import type { TurnRecord } from '../src/shared/turn'

const turn = (index: number, reply: string, extra: Partial<TurnRecord> = {}): TurnRecord => ({
  index,
  prompt: `ask ${index}`,
  reply,
  uuid: `u${index}`,
  startedAt: index * 10,
  endedAt: index * 10 + 5,
  ...extra
})

/** A stream service that keeps marks in a directory of the test's own, and reads no transcript. */
function marksService(): { service: StreamService; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-rest-marks-'))
  const service = createStreamService({
    nodeOf: () => undefined,
    documentOf: async () => {
      throw new Error('no transcript in this test')
    },
    markOptions: { dir },
    stateOptions: { dir: mkdtempSync(path.join(tmpdir(), 'cookrew-rest-state-')) },
    chainCoalesceMs: 0
  } as unknown as Parameters<typeof createStreamService>[0])
  return { service, dir }
}

const books: RestReplyBook[] = []
afterEach(() => {
  books.splice(0).forEach((book) => book.close())
  vi.restoreAllMocks()
})

describe('a mark written through the stream service', () => {
  it('tells its listeners the card, once per write that landed', () => {
    const { service } = marksService()
    const told: string[] = []
    const leave = service.onMarkWrite!((id) => told.push(id))
    expect(service.writeMark('card-1', { identity: 'u1', seenAt: 5 }).ok).toBe(true)
    expect(service.writeMark('card-2', { identity: 'u1', title: 'Named' }).ok).toBe(true)
    expect(told).toEqual(['card-1', 'card-2'])
    leave()
    expect(service.writeMark('card-1', { identity: 'u1', seenAt: 6 }).ok).toBe(true)
    expect(told).toEqual(['card-1', 'card-2'])
  })

  it('tells nobody of a write that was refused', () => {
    const { service } = marksService()
    const told: string[] = []
    service.onMarkWrite!((id) => told.push(id))
    expect(service.writeMark('../escape', { identity: 'u1', seenAt: 5 }).ok).toBe(false)
    expect(told).toEqual([])
  })

  it('is written whatever a listener does, and the listeners after it are still told', () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { service, dir } = marksService()
    const told: string[] = []
    service.onMarkWrite!(() => {
      throw new Error('a listener on fire')
    })
    service.onMarkWrite!((id) => told.push(id))
    expect(service.writeMark('card-1', { identity: 'u1', seenAt: 5 })).toEqual({ ok: true })
    expect(told).toEqual(['card-1'])
    expect(failed).toHaveBeenCalledTimes(1)
    expect(readMarks('card-1', { dir }).get('u1')?.seenAt).toBe(5)
  })
})

describe("the turns GET /turns answers with", () => {
  const legacy = [turn(1, 'one'), turn(2, 'two')]
  it("are the old store's for a card the stream does not read: its own reader first", async () => {
    const history = vi.fn(() => [turn(9, 'from the tracker')])
    const turnHistory = vi.fn(async () => legacy)
    expect(await turnHistoryOf({ turns: { history }, turnHistory }, 'card')).toBe(legacy)
    expect(history).not.toHaveBeenCalled()
    expect(await turnHistoryOf({ turns: { history } }, 'card')).toEqual([turn(9, 'from the tracker')])
    expect(history).toHaveBeenCalledWith('card')
  })
  it('are only the ones named, when a name is given', async () => {
    const named = await turnHistoryOf({ turns: { history: () => legacy } }, 'card', (record) => record.uuid === 'u2')
    expect(named).toEqual([legacy[1]])
  })
})

describe("the book the fleet is mounted with", () => {
  it('is none without a way to read a card\'s turns', () => {
    expect(restReplyBookFor({})).toBeUndefined()
    expect(restReplyBookFor({ onMarkWrite: () => () => {} })).toBeUndefined()
  })

  it('reads the card again when a mark of it is written, and no other card', async () => {
    const { service } = marksService()
    const ledgers = new Map<string, TurnRecord[]>([
      ['card-1', [turn(1, 'one', { seenAt: 3 }), turn(2, 'two')]],
      ['card-2', [turn(1, 'only')]]
    ])
    const asks: string[] = []
    const book = restReplyBookFor({
      turnsOf: async (id) => {
        asks.push(id)
        return ledgers.get(id) ?? []
      },
      onMarkWrite: (listener) => service.onMarkWrite!(listener)
    })!
    books.push(book)
    const cards = (phase: 'idle' | 'offline') => ['card-1', 'card-2'].map((id) => ({ id, phase }))
    book.see(cards('idle'))
    book.see(cards('offline'))
    await vi.waitFor(() => expect(book.held().size).toBe(2))
    expect(book.held().get('card-1')).toEqual({ endedAt: 25, seen: false })
    expect(book.held().get('card-2')).toEqual({ endedAt: 15, seen: false })
    expect(asks).toEqual(['card-1', 'card-2'])

    // The read lands: the ledger has it, then the mark is written.
    ledgers.set('card-1', [turn(1, 'one', { seenAt: 3 }), turn(2, 'two', { seenAt: 40 })])
    expect(service.writeMark('card-1', { identity: 'u2', seenAt: 40 }).ok).toBe(true)
    await vi.waitFor(() => expect(book.held().get('card-1')).toEqual({ endedAt: 25, seen: true }))
    expect(asks).toEqual(['card-1', 'card-2', 'card-1'])
    expect(book.held().get('card-2')).toEqual({ endedAt: 15, seen: false })
  })

  it('works without a mark signal: a card is still read when it goes offline', async () => {
    const book = restReplyBookFor({ turnsOf: async () => [turn(1, 'one', { seenAt: 3 })] })!
    books.push(book)
    book.see([{ id: 'card-1', phase: 'replied' }])
    book.see([{ id: 'card-1', phase: 'offline' }])
    await vi.waitFor(() => expect(book.held().get('card-1')).toEqual({ endedAt: 15, seen: true }))
  })
})
