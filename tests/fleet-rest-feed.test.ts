// The feed says whether an offline agent was read (src/main/fleet/rest-reply.ts), through the service every view
// reads: in a snapshot and in the deltas, in the contract's shape, and again when a mark is written.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRestReplyBook, type RestReply } from '../src/main/fleet/rest-reply'
import type { FleetService } from '../src/main/fleet/service'
import type { FleetAgent, FleetEvent } from '../src/shared/fleet'
import { fakeDesktop } from './fleet-fixture'
import { assertEvent, assertSnapshot } from './fleet-shape'

const services: FleetService[] = []
afterEach(() => void services.splice(0).forEach((service) => service.close()))

/** A desktop whose book answers what the test sets, with no waits of its own. */
function desktop() {
  const answers = new Map<string, RestReply | null>()
  const asks: string[] = []
  const book = createRestReplyBook(
    async (id) => {
      asks.push(id)
      return answers.get(id) ?? null
    },
    { sweepDelayMs: 0, sweepGapMs: 0, settleMs: 5, pause: () => Promise.resolve() }
  )
  const desk = fakeDesktop({ restReply: book })
  services.push(desk.service)
  const events: FleetEvent[] = []
  desk.service.subscribe((event) => events.push(event))
  const agent = (id: string): FleetAgent | undefined =>
    desk.service
      .current()
      .snapshot.workspaces.flatMap((workspace) => workspace.agents)
      .find((one) => one.id === id)
  /** The agent with nothing live and no probe goes offline: a turn phase rests first, then decays (phase.ts). */
  const goOffline = async (id: string): Promise<void> => {
    desk.setProbe(new Map())
    await vi.waitFor(() => expect(agent(id)?.phase).toBe('idle'))
    desk.turns.emit('activity', {})
    await vi.waitFor(() => expect(agent(id)?.phase).toBe('offline'))
  }
  return { ...desk, answers, asks, book, events, agent, goOffline }
}

const deltasOf = (events: readonly FleetEvent[], id: string): FleetAgent[] =>
  events.flatMap((event) => (event.type === 'agent' && event.agent.id === id ? [event.agent] : []))

describe('the feed says whether an offline agent was read', () => {
  it('says nothing of an agent at work, and nothing is read for it', async () => {
    const desk = desktop()
    expect(desk.agent('g1')?.phase).toBe('thinking')
    expect('lastReply' in desk.agent('g1')!).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(desk.asks).toEqual([])
  })

  it('reads the card when it goes offline and tells every stream, in the shape the contract names', async () => {
    const desk = desktop()
    desk.answers.set('g1', { endedAt: 1_800_000_000_500, seen: false })
    await desk.goOffline('g1')
    await vi.waitFor(() => expect(desk.agent('g1')?.lastReply).toEqual({ endedAt: 1_800_000_000_500 }))
    expect(desk.asks[0]).toBe('g1')
    assertSnapshot(desk.service.current().snapshot)
    await vi.waitFor(() => expect(deltasOf(desk.events, 'g1').at(-1)?.lastReply).toEqual({ endedAt: 1_800_000_000_500 }))
    for (const event of desk.events) assertEvent(event)
  })

  it('tells the read as soon as its mark is written', async () => {
    const desk = desktop()
    desk.answers.set('g1', { endedAt: 500, seen: false })
    await desk.goOffline('g1')
    await vi.waitFor(() => expect(deltasOf(desk.events, 'g1').at(-1)?.lastReply).toEqual({ endedAt: 500 }))
    desk.answers.set('g1', { endedAt: 500, seen: true })
    desk.book.touch('g1')
    await vi.waitFor(() => expect(deltasOf(desk.events, 'g1').at(-1)?.lastReply).toEqual({ endedAt: 500, seen: true }))
    for (const event of desk.events) assertEvent(event)
  })

  it('says an agent that never answered has no reply, so no view asks for one', async () => {
    const desk = desktop()
    desk.answers.set('g1', { endedAt: null, seen: false })
    await desk.goOffline('g1')
    await vi.waitFor(() => expect(desk.agent('g1')?.lastReply).toEqual({}))
    assertSnapshot(desk.service.current().snapshot)
  })

  it('stops saying it when the agent is woken', async () => {
    const desk = desktop()
    desk.answers.set('g1', { endedAt: 500, seen: true })
    await desk.goOffline('g1')
    await vi.waitFor(() => expect(desk.agent('g1')?.lastReply).toEqual({ endedAt: 500, seen: true }))
    desk.setProbe(new Map([['g1', 'working']]))
    await vi.waitFor(() => expect(desk.agent('g1')?.phase).toBe('thinking'))
    expect('lastReply' in desk.agent('g1')!).toBe(false)
    expect(desk.book.held().has('g1')).toBe(false)
  })

  it('closes the book with the service', async () => {
    const desk = desktop()
    desk.answers.set('g1', { endedAt: 500, seen: false })
    await desk.goOffline('g1')
    await vi.waitFor(() => expect(desk.agent('g1')?.lastReply).toEqual({ endedAt: 500 }))
    const asked = desk.asks.length
    desk.service.close()
    desk.book.touch('g1')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(desk.asks.length).toBe(asked)
  })
})
