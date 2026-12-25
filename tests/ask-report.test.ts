import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentNotices, NOTICES_PER_HOUR, NOTICE_ASKING_MS, NOTICE_GATHER_MS, NOTICE_HOLD_MS, NOTICE_RETRY_MS, NOTICE_TRIES, noticeSent, type NoticeRest, type NoticeSent } from '../src/main/agent-notice'
import { REPORT_REPLY_MAX, lineOf, reportMissed, reportText } from '../src/main/ask-report'
import { DispatchService, persistedRecord, type DispatchDeps, type DispatchRecord } from '../src/main/dispatch'
import { ProducerLease } from '../src/main/producer-lease'
import { cmdTell } from '../src/main/socket-server'

const record = (more: Partial<DispatchRecord> = {}): DispatchRecord => ({
  id: 'abcdef12-0000', agentId: 'b', agentName: 'Remy', workspaceId: 'w', state: 'done', via: 'herdr', createdAt: 1, updatedAt: 2, ...more
})

describe('the report of an ask whose turn was stopped', () => {
  it('says it was stopped, as its own file does, not that the end is unknown', async () => {
    const owed: DispatchRecord[] = []
    const service = new DispatchService({
      resolveAgent: () => ({ name: 'Forge', workspaceId: 'ws-1' }), sessionNameFor: (id: string) => id, sessionExists: () => true,
      capture: () => '> ', submitAgent: async () => 'submitted', noteDispatch: () => true, beginWork: () => true, endWork: () => undefined,
      persist: () => true, newId: () => '12345678-0000', now: () => 1, lease: new ProducerLease(), owedReport: (r: DispatchRecord) => void owed.push(r)
    } as unknown as DispatchDeps)
    await service.dispatch('agent-1', { text: 'do L7', origin: 'asker', report: true })
    await service.settled('12345678-0000')
    service.completeTurn('12345678-0000', { turnIndex: 3, outcome: 'interrupted' })
    const text = reportText(owed[0], 'Forge')
    expect(text).toContain('Forge, L7 (dispatch 12345678) was stopped before it finished your ask')
    expect(text).not.toMatch(/unknown|may have been done/)
    expect(reportMissed(owed[0], 'Forge', 'Finch')).toBe('Finch could not be told that Forge (L7) was stopped before it finished')
  })
})

describe('the report of an ask that was kept out of the box', () => {
  const kept = { id: '12345678-0000', state: 'interrupted' as const, error: 'interrupted: owner took the input box' }
  it('says nothing was typed, and that it may be sent again', () => {
    expect(reportText(kept, 'Forge')).toContain('was not typed: interrupted: owner took the input box. Send it again')
    expect(reportText(kept, 'Forge')).not.toContain('may have been done')
    expect(reportMissed(kept, 'Forge', 'Finch')).toBe('Finch could not be told that Forge never got its ask')
    expect(reportText({ ...kept, error: 'interrupted: no outcome within 10 minutes' }, 'Forge')).toContain('may have been done')
  })
})

describe('what an asker is told', () => {
  it('names the agent, the line and how it ended, with the start of the reply', () => {
    const text = reportText(record({ line: 'L738', reply: `Sorted.${'x'.repeat(2000)}` }), 'Board Sorter')
    expect(text).toContain('Board Sorter, L738 (dispatch abcdef12) has answered')
    expect(text).toContain('Sorted.')
    expect(text).toContain('cookrew check "Board Sorter"')
    expect(text.length).toBeLessThan(REPORT_REPLY_MAX + 200)
  })

  it('says a failure is one, and an interruption is unknown, never lost', () => {
    expect(reportText(record({ state: 'failed', error: 'context-full' }), 'Remy')).toContain('failed: context-full')
    const cut = reportText(record({ state: 'interrupted', error: 'interrupted: the app restarted while this dispatch was open' }), 'Remy')
    expect(cut).toContain('is unknown')
    expect(cut).toContain('Look before you ask again')
  })

  it('finds the board line a brief names', () => {
    expect(lineOf('work on L738 (do not add another)')).toBe('L738')
    expect(lineOf('[from: Atlas] see XL738, fix/L738-x, HTML5')).toBeNull()
  })

  it('keeps the asker with the row only when a report is wanted', () => {
    expect(persistedRecord(record({ origin: 'a' }))).not.toHaveProperty('origin')
    expect(persistedRecord(record({ origin: 'a', report: 'owed', line: 'L1', reply: 'x' }))).toMatchObject({ origin: 'a', report: 'owed', line: 'L1', hasReply: true })
  })
})

describe('a message from Cookrew to an agent', () => {
  let sent: string[]
  let rest: NoticeRest
  let there: boolean
  let answer: NoticeSent
  let notices: AgentNotices
  beforeEach(() => {
    vi.useFakeTimers()
    sent = []
    rest = 'rest'
    there = true
    answer = 'sent'
    notices = new AgentNotices({
      exists: () => there,
      restOf: () => rest,
      send: async (_id, text) => {
        if (answer === 'sent') sent.push(text)
        return answer
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      now: () => Date.now()
    })
    notices.open()
  })
  afterEach(() => vi.useRealTimers())
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it('gathers what comes close together into one, a key once', async () => {
    const delivered = vi.fn()
    notices.post({ to: 'a', key: '1', text: 'one', delivered })
    notices.post({ to: 'a', key: '2', text: 'two', delivered })
    notices.post({ to: 'a', key: '1', text: 'one again', delivered })
    await pass(NOTICE_GATHER_MS)
    expect(sent).toEqual(['two\n\none again'])
    expect(delivered).toHaveBeenCalledTimes(2)
  })

  it('waits for the end of a turn, and forgets what the agent found out meanwhile', async () => {
    rest = 'working'
    notices.post({ to: 'a', key: '1', text: 'one' })
    notices.post({ to: 'a', key: '2', text: 'two' })
    await pass(10 * 60_000)
    expect(sent).toEqual([])
    notices.withdraw('a', '1')
    rest = 'rest'
    await pass(NOTICE_RETRY_MS)
    expect(sent).toEqual(['two'])
  })

  it('sends an agent only so many an hour; the rest go when the hour allows', async () => {
    for (let n = 0; n < NOTICES_PER_HOUR + 3; n++) {
      notices.post({ to: 'a', key: `${n}`, text: `${n}` })
      await pass(NOTICE_GATHER_MS)
    }
    expect(sent).toHaveLength(NOTICES_PER_HOUR)
    await pass(60 * 60_000)
    expect(sent).toHaveLength(NOTICES_PER_HOUR + 1)
    expect(sent.at(-1)).toBe('12\n\n13\n\n14')
  })

  it('tells the sender when the agent is gone or cannot be reached, and stops', async () => {
    const undelivered = vi.fn()
    answer = 'failed'
    notices.post({ to: 'a', key: '1', text: 'one', undelivered })
    await pass(NOTICE_GATHER_MS + NOTICE_TRIES * NOTICE_RETRY_MS)
    expect(undelivered).toHaveBeenCalledTimes(1)
    there = false
    notices.post({ to: 'a', key: '2', text: 'two', undelivered })
    await pass(NOTICE_GATHER_MS)
    expect(undelivered).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  // 2026-12-25: a reply read as a menu held a message for ever, and nobody was told.
  it('gives up behind a question after half an hour, and tells the sender', async () => {
    const undelivered = vi.fn()
    rest = 'asking'
    notices.post({ to: 'a', key: '1', text: 'one', undelivered })
    await pass(NOTICE_ASKING_MS)
    expect(undelivered).not.toHaveBeenCalled()
    await pass(NOTICE_GATHER_MS + NOTICE_RETRY_MS)
    expect(undelivered.mock.calls).toEqual([['held']])
    expect(vi.getTimerCount()).toBe(0)
    rest = 'rest'
    await pass(NOTICE_HOLD_MS)
    expect(sent).toEqual([])
  })

  it('waits through a turn of hours with questions in it, and has an end there too', async () => {
    const undelivered = vi.fn()
    rest = 'working'
    notices.post({ to: 'a', key: '1', text: 'one', undelivered })
    for (let hour = 0; hour < 5; hour++) {
      rest = 'asking'
      await pass(NOTICE_ASKING_MS / 2)
      rest = 'working'
      await pass(60 * 60_000 - NOTICE_ASKING_MS / 2)
    }
    expect(undelivered).not.toHaveBeenCalled()
    notices.post({ to: 'a', key: '2', text: 'two', undelivered })
    await pass(60 * 60_000 + NOTICE_RETRY_MS)
    expect(undelivered.mock.calls).toEqual([['held']])
    // What came later has its own clock, and goes when the turn ends.
    rest = 'rest'
    await pass(NOTICE_RETRY_MS)
    expect(sent).toEqual(['two'])
  })

  it('does not wait for ever on words the person left in the box', async () => {
    const undelivered = vi.fn()
    answer = 'later'
    notices.post({ to: 'a', key: '1', text: 'one', undelivered })
    await pass(NOTICE_HOLD_MS + NOTICE_RETRY_MS)
    expect(undelivered.mock.calls).toEqual([['held']])
  })

  it('says to the person what its asker was not told', () => {
    expect(reportMissed(record({ line: 'L7' }), 'Remy', 'Atlas')).toBe('Atlas could not be told that Remy (L7) has answered')
    expect(reportMissed(record({ state: 'interrupted' }), 'Remy', 'Atlas')).toContain('how is unknown')
  })

  it('holds everything until the panes are back after a start, then sends it', async () => {
    const early = new AgentNotices({ exists: () => true, restOf: () => 'rest', send: async (_id, text) => (sent.push(text), 'sent'), setTimer: (fn, ms) => setTimeout(fn, ms), now: () => Date.now() })
    early.post({ to: 'a', key: '1', text: 'one' })
    await pass(5 * 60_000)
    expect(sent).toEqual([])
    early.open()
    await pass(NOTICE_GATHER_MS)
    expect(sent).toEqual(['one'])
  })

  it('is not sent while the person took the box or the pane asks for a password: nothing was typed', () => {
    expect(noticeSent({ state: 'interrupted', error: 'interrupted: owner took the input box' })).toBe('later')
    expect(noticeSent({ state: 'interrupted', error: 'interrupted: the pane is at a hidden prompt' })).toBe('later')
    // These came after it was in the pane: sent again it would be there twice.
    expect(noticeSent({ state: 'interrupted', error: 'preempted by owner input' })).toBe('sent')
    expect(noticeSent({ state: 'running' })).toBe('sent')
    expect(noticeSent({ state: 'failed', error: 'context-full' })).toBe('failed')
  })

  it('keeps a message the agent cannot take just now, for as long as that lasts', async () => {
    answer = 'later'
    notices.post({ to: 'a', key: '1', text: 'one' })
    await pass(NOTICE_GATHER_MS + 20 * NOTICE_RETRY_MS)
    answer = 'sent'
    await pass(NOTICE_RETRY_MS)
    expect(sent).toEqual(['one'])
  })
})

describe('cookrew tell', () => {
  const request = (more: object = {}) => ({ id: '1', cmd: 'tell', args: ['card-1', 'a new red'], flags: { key: 'run-9' }, terminalId: null, ...more }) as unknown as Parameters<typeof cmdTell>[0]
  it('posts a job’s words to a card by id, and says when there is none', () => {
    const tellAgent = vi.fn((id: string) => id === 'card-1')
    expect(cmdTell(request(), { tellAgent })).toMatch(/^Posted: .*restarts before that, it is lost/)
    expect(tellAgent).toHaveBeenCalledWith('card-1', 'run-9', 'a new red')
    expect(() => cmdTell(request({ args: ['Remy', 'x'] }), { tellAgent })).toThrow('nothing was sent')
  })

  it('is not for an agent in a pane, and needs a key', () => {
    expect(() => cmdTell(request({ terminalId: 't1' }), {})).toThrow('cookrew ask')
    expect(() => cmdTell(request({ flags: {} }), {})).toThrow('Usage')
  })
})
