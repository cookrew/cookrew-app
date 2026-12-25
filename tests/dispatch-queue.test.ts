// A BUSY AGENT GETS ITS MESSAGES ANYWAY (owner 12-07: "busy就不发消息了，这完全不对。
// 消息要照发"). An agent-to-agent `ask --no-wait` to an agent whose slot is held (it is
// answering another dispatch) or whose input box the owner is typing in used to be
// refused with `busy`; the sender looped every 30 s, and a resend that landed late
// handed work back to someone who had already let it go. Now the message is
// accepted at once, waits in order, and goes out the moment the slot frees.
import { afterEach, describe, expect, it } from 'vitest'
import { DispatchService, type DispatchDeps, type DispatchRecord } from '../src/main/dispatch'
import { ProducerLease } from '../src/main/producer-lease'

const NOW = 1_700_000_000_000
/** The delivery leg runs out of band after the 202: let it reach promptAgent. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}

// Every turn a test leaves running is finished after it: an open delivery holds a
// per-terminal lock the next test's service would otherwise wait behind.
const leftovers: Array<() => void> = []
afterEach(async () => {
  for (const finish of leftovers.splice(0)) finish()
  await flush()
})

function harness(over: Partial<DispatchDeps> = {}) {
  const prompted: string[] = []
  const finishers: Array<() => void> = []
  let n = 0
  let composing = false
  const service = new DispatchService({
    resolveAgent: (id) => (id === 'agent-1' ? { name: 'Version Man', workspaceId: 'ws-1' } : null),
    sessionNameFor: (id) => `cookrew_${id}`,
    sessionExists: () => true,
    capture: () => 'idle\n> ',
    // Each turn runs until the test finishes it.
    promptAgent: (_agentId, prompt) => {
      prompted.push(prompt)
      return new Promise<string>((resolve) => {
        finishers.push(() => resolve('done'))
        leftovers.push(() => resolve('done'))
      })
    },
    noteDispatch: () => true,
    beginWork: () => true,
    endWork: () => undefined,
    persist: () => true,
    ownerComposing: () => composing,
    newId: () => `dsp-${++n}`,
    now: () => NOW,
    ...over
  } as DispatchDeps)
  const finish = async (i: number, id: string): Promise<void> => {
    await flush()
    finishers[i]()
    await service.settled(id)
    // The turn's record closes the dispatch, as the transcript parser does.
    service.completeTurn(id, { turnIndex: i + 1, reply: 'ok' })
    await service.drainQueued()
    await flush()
  }
  return { service, prompted, finish, setComposing: (v: boolean) => (composing = v) }
}

const state = (service: DispatchService, id: string) => service.lookup(id).body as { state?: string; position?: number; error?: string }

describe('a message to a busy agent waits instead of bouncing', () => {
  it('is accepted at once with an id, reads queued, and goes out when the turn before it ends', async () => {
    const { service, prompted, finish } = harness()
    const first = await service.dispatch('agent-1', { text: 'first', queue: true })
    expect(first.status).toBe(202)
    const second = await service.dispatch('agent-1', { text: 'second', queue: true })
    expect(second.status).toBe(202)
    const id2 = String(second.body.dispatchId)
    expect(second.body.queued).toBe(true)
    expect(state(service, id2)).toMatchObject({ state: 'queued', position: 1 })
    await flush()
    expect(prompted).toEqual(['first'])

    await finish(0, String(first.body.dispatchId))
    expect(prompted).toEqual(['first', 'second'])
    expect(state(service, id2).state).not.toBe('queued')
  })

  it('keeps the order messages were sent in', async () => {
    const { service, prompted, finish } = harness()
    const first = await service.dispatch('agent-1', { text: 'a', queue: true })
    const ids = [String(first.body.dispatchId)]
    for (const text of ['b', 'c']) ids.push(String((await service.dispatch('agent-1', { text, queue: true })).body.dispatchId))
    expect(state(service, ids[2]).position).toBe(2)
    await finish(0, ids[0])
    await finish(1, ids[1])
    expect(prompted).toEqual(['a', 'b', 'c'])
  })

  it('waits while the owner is typing in the box, then delivers', async () => {
    const { service, prompted, setComposing } = harness()
    setComposing(true)
    const sent = await service.dispatch('agent-1', { text: 'hello', queue: true })
    expect(sent.status).toBe(202)
    expect(state(service, String(sent.body.dispatchId)).state).toBe('queued')
    await flush()
    expect(prompted).toEqual([])
    setComposing(false)
    await service.drainQueued()
    await flush()
    expect(prompted).toEqual(['hello'])
  })

  // A mark of a draft long gone stood over an empty box: each message waited its hour and failed (2026-12-25).
  it('does not wait behind a mark that is only old', async () => {
    let marked = true
    const { service, prompted } = harness({ lease: new ProducerLease(), ownerComposing: () => marked, dropOldDraftMark: async () => ((marked = false), true) })
    const sent = await service.dispatch('agent-1', { text: 'hello', queue: true })
    expect(sent.body.queued).toBeUndefined()
    await flush()
    expect(prompted).toEqual(['hello'])
  })

  it("does not hold another agent's line while the box of one is read", async () => {
    const typed: string[] = []
    const { service } = harness({
      submitAgent: async (_name, prompt) => (typed.push(prompt), 'submitted'),
      lease: new ProducerLease(),
      resolveAgent: (id) => ({ name: id, workspaceId: 'ws-1' }),
      ownerComposing: (id) => id === 'marked',
      // The first read says there is text; every later one hangs.
      dropOldDraftMark: (() => {
        let reads = 0
        return () => (reads++ === 0 ? Promise.resolve(false) : new Promise<boolean>(() => undefined))
      })(),
      now: (() => {
        let clock = NOW
        return () => (clock += 11_000)
      })()
    })
    await service.dispatch('marked', { text: 'behind a mark', queue: true })
    const first = String((await service.dispatch('agent-2', { text: 'one', queue: true })).body.dispatchId)
    await service.dispatch('agent-2', { text: 'two', queue: true })
    await flush()
    service.completeTurn(first, { turnIndex: 1, reply: 'ok' })
    await flush()
    expect(typed).toEqual(['one', 'two'])
  })

  it('reads the box again for a waiting message, every ten seconds and not more', async () => {
    let clock = NOW
    let marked = true
    let reads = 0
    let text = true
    const { service, prompted } = harness({
      lease: new ProducerLease(), now: () => clock, ownerComposing: () => marked,
      dropOldDraftMark: async () => {
        reads += 1
        if (!text) marked = false
        return !text
      }
    })
    expect((await service.dispatch('agent-1', { text: 'hello', queue: true })).body.queued).toBe(true)
    for (let i = 0; i < 4; i += 1) {
      clock += 2000
      await service.drainQueued()
    }
    expect([reads, prompted]).toEqual([1, []])
    text = false
    clock += 2000
    await service.drainQueued()
    await flush()
    expect([reads, prompted]).toEqual([2, ['hello']])
  })

  it('a queued message that can no longer be delivered says why, instead of vanishing', async () => {
    let exists = true
    const { service, finish } = harness({ resolveAgent: (id) => (exists && id === 'agent-1' ? { name: 'Version Man', workspaceId: 'ws-1' } : null) })
    const first = await service.dispatch('agent-1', { text: 'first', queue: true })
    const second = await service.dispatch('agent-1', { text: 'second', queue: true })
    exists = false
    await finish(0, String(first.body.dispatchId))
    expect(state(service, String(second.body.dispatchId))).toMatchObject({ state: 'failed', error: 'no such agent' })
  })

  it('a caller that did not ask to queue still hears busy (owner and phone paths unchanged)', async () => {
    const { service } = harness()
    await service.dispatch('agent-1', { text: 'first' })
    const refused = await service.dispatch('agent-1', { text: 'second' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toBe('busy')
  })
})

// A ROOM MEMBER'S HANDOVER IS CHECKED AGAIN AT ITS TURN (L444): the owner's collaboration
// switch, or the member's standing, may change while it waits; refused then, it never goes in.
describe('a queued message with a check at its turn', () => {
  it('goes in when the check passes', async () => {
    // Its own lease: a test above leaves the default one held.
    const { service, prompted, finish } = harness({ lease: new ProducerLease() })
    const first = await service.dispatch('agent-1', { text: 'first', queue: true })
    const passes = await service.dispatch('agent-1', { text: 'member words', queue: true, mayRun: async () => null })
    expect(passes.body.queued).toBe(true)
    // While it waits its check is asked (the queue's own clock runs the drain), so its answer is ready at the turn.
    await service.drainQueued()
    await flush()
    await finish(0, String(first.body.dispatchId))
    expect(prompted).toEqual(['first', 'member words'])
  })

  it('ends unsent with its reason when the check refuses, and the next one still goes in', async () => {
    // Its own lease: a test above leaves the default one held.
    const { service, prompted, finish } = harness({ lease: new ProducerLease() })
    const first = await service.dispatch('agent-1', { text: 'first', queue: true })
    const held = await service.dispatch('agent-1', { text: 'member words', queue: true, mayRun: async () => 'collaboration_off' })
    const next = await service.dispatch('agent-1', { text: 'owner words', queue: true })
    await service.drainQueued()
    await flush()
    await finish(0, String(first.body.dispatchId))
    expect(state(service, String(held.body.dispatchId))).toMatchObject({ state: 'failed', error: 'collaboration_off' })
    expect(prompted).not.toContain('member words')
    expect(state(service, String(next.body.dispatchId)).state).not.toBe('queued')
  })
})

// A turn check that could not be made (a registry read failed) does not end the message: it is
// asked again, and goes in once the check answers (QA 0.8.207: a member's @ was never delivered).
describe('a queued message whose turn check could not be made', () => {
  it('waits and is asked again instead of ending', async () => {
    const { service, prompted, finish } = harness({ lease: new ProducerLease() })
    let answer: string | null = 'unchecked'
    let asked = 0
    const first = await service.dispatch('agent-1', { text: 'first', queue: true })
    const held = await service.dispatch('agent-1', { text: 'member words', queue: true, mayRun: async () => (asked++, answer) })
    await service.drainQueued()
    await flush()
    await finish(0, String(first.body.dispatchId))
    expect(prompted).toEqual(['first'])
    expect(state(service, String(held.body.dispatchId)).state).toBe('queued')
    answer = null
    const t0 = Date.now
    // The unchecked answer goes stale and the check is asked again.
    ;(service as unknown as { deps: { now: () => number } }).deps.now = () => NOW + 10_000
    await service.drainQueued()
    await flush()
    await service.drainQueued()
    await flush()
    expect(asked).toBeGreaterThanOrEqual(2)
    expect(prompted).toEqual(['first', 'member words'])
    void t0
  })
})

describe('an ask whose asker wants to be told', () => {
  it('owes one report when it ends, says so in the row, and none once told', async () => {
    const owed: DispatchRecord[] = []
    const rows: DispatchRecord[] = []
    const { service, finish } = harness({ owedReport: (r) => owed.push(r), persist: (r) => rows.push(r) > 0 })
    const id = String((await service.dispatch('agent-1', { text: 'do L738', origin: 'asker', report: true })).body.dispatchId)
    const plain = await service.dispatch('agent-1', { text: 'no report', origin: 'asker', queue: true })
    await finish(0, id)
    expect(owed.map((r) => [r.id, r.state, r.origin, r.line, r.reply])).toEqual([[id, 'done', 'asker', 'L738', 'ok']])
    expect(service.lookup(id).body).not.toHaveProperty('origin')
    expect(service.owedReports().map((r) => r.id)).toEqual([id])
    service.reportTold(id)
    expect(service.owedReports()).toEqual([])
    expect(rows.at(-1)).toMatchObject({ id, state: 'done', report: 'told' })
    await finish(1, String(plain.body.dispatchId))
    expect(owed).toHaveLength(1)
  })

  it('still knows whom to tell after a restart, and that the end is unknown', async () => {
    const open = { id: 'd1', agentId: 'agent-1', agentName: 'Remy', workspaceId: 'ws-1', state: 'running', via: 'herdr', createdAt: NOW, updatedAt: NOW, origin: 'asker', report: 'owed' } as DispatchRecord
    const { service } = harness({ loadRecords: () => [open] })
    expect(service.owedReports()).toMatchObject([{ id: 'd1', state: 'interrupted', origin: 'asker', error: 'interrupted: the app restarted while this dispatch was open' }])
  })

  it('is told when a message that waited in line never went out', async () => {
    let now = NOW
    const owed: DispatchRecord[] = []
    const { service } = harness({ owedReport: (r) => owed.push(r), now: () => now })
    await service.dispatch('agent-1', { text: 'first', queue: true })
    await service.dispatch('agent-1', { text: 'second', origin: 'asker', report: true, queue: true })
    now += 2 * 60 * 60_000
    await service.drainQueued()
    expect(owed).toMatchObject([{ state: 'failed', origin: 'asker', agentName: 'Version Man', error: 'waited more than an hour for the agent to be free' }])
  })
})
