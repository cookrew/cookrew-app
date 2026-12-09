import { describe, expect, it, vi } from 'vitest'
import { HANDOFF_DEFAULT_MS, HANDOFF_EXIT, HANDOFF_MAX_MS, createHandoffBook, handoffReason, handoffTimeoutMs, type HandoffClose } from '../src/main/browser-handoff'
import { handoffKind, handoffSharesSignins, readHandoffs } from '../src/shared/browser-handoff'

/**
 * AN AGENT HANDS A CARD TO THE PERSON (Kumomado's browser_handoff): it opens one
 * handoff per card, tells the person, waits, and returns the person's outcome
 * with Kumomado's exit codes.
 */
function book() {
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []
  const opened = vi.fn()
  const closed = vi.fn()
  let n = 0
  const handoffs = createHandoffBook({
    now: () => 1000,
    newId: () => `h${++n}`,
    opened,
    closed,
    setTimer: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return { cancel: () => { t.cancelled = true } } }
  })
  return { handoffs, opened, closed, timers }
}
const ask = { cardId: 'c1', cardName: 'GitHub', workspaceId: 'w', agentId: 'a1', agentName: 'Atlas', reason: '  Sign in to\nGitHub  ', kind: 'agent' as const }

describe('a browser handoff', () => {
  it('tells the person, waits, and returns when the card is handed back', async () => {
    const { handoffs, opened, closed, timers } = book()
    const waiting = handoffs.begin(ask)
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ id: 'h1', cardId: 'c1', reason: 'Sign in to GitHub', expiresAt: 1000 + HANDOFF_DEFAULT_MS }))
    expect(handoffs.open()).toHaveLength(1)
    expect(handoffs.forCard('c1')?.agentName).toBe('Atlas')
    expect(handoffs.finish('c1', 'done', 'phone')).toBe(true)
    const close: HandoffClose = await waiting
    expect(close).toMatchObject({ outcome: 'done', by: 'phone' })
    expect(closed).toHaveBeenCalledWith(close)
    expect(timers[0].cancelled).toBe(true)
    expect(handoffs.open()).toEqual([])
    expect(handoffs.finish('c1', 'done', 'phone')).toBe(false)
  })

  it('holds one handoff per card, and needs a reason', async () => {
    const { handoffs } = book()
    void handoffs.begin(ask)
    await expect(handoffs.begin({ ...ask, agentName: 'Moss' })).rejects.toThrow('Atlas already handed "GitHub"')
    await expect(handoffs.begin({ ...ask, cardId: 'c2', reason: '   ' })).rejects.toThrow('Say what the person should do')
  })

  it('ends at its timeout, when the agent leaves, or when the card goes', async () => {
    const { handoffs, timers } = book()
    const timed = handoffs.begin({ ...ask, timeoutMs: 30_000 })
    expect(timers[0].ms).toBe(30_000)
    timers[0].fn()
    expect(await timed).toMatchObject({ outcome: 'timeout', by: 'clock' })

    const controller = new AbortController()
    const left = handoffs.begin({ ...ask, signal: controller.signal })
    controller.abort()
    expect(await left).toMatchObject({ outcome: 'cancelled', by: 'agent' })

    const gone = handoffs.begin(ask)
    handoffs.cardGone('c1')
    expect(await gone).toMatchObject({ outcome: 'cancelled', by: 'card' })

    const declined = handoffs.begin(ask)
    handoffs.finish('c1', 'declined', 'desktop')
    expect((await declined).outcome).toBe('declined')
  })

  it('speaks Kumomado’s exit codes, and keeps a reason to one line', () => {
    expect(HANDOFF_EXIT).toEqual({ done: 0, timeout: 3, declined: 4, cancelled: 5 })
    expect(handoffReason(`a\n\tb ${'x'.repeat(300)}`)).toHaveLength(120)
    expect(handoffTimeoutMs(undefined)).toBe(HANDOFF_DEFAULT_MS)
    expect(handoffTimeoutMs('900')).toBe(900_000)
    expect(handoffTimeoutMs('1')).toBe(10_000)
    expect(handoffTimeoutMs('999999')).toBe(HANDOFF_MAX_MS)
  })
})

/**
 * A SIGN-IN HANDOFF keeps its session in the one browser it was done in: when it
 * is handed back, its sign-ins are NEVER copied to the account's other cards.
 * index.ts gates signinShare.spreadFrom on handoffSharesSignins(handoff.kind),
 * so the guarantee rests on (a) the pure predicate and (b) the book carrying the
 * kind through to the close its callback sees.
 */
describe('a sign-in handoff keeps its session in the one browser', () => {
  it('reads an absent or unknown kind as the ordinary agent handoff', () => {
    expect(handoffKind(undefined)).toBe('agent')
    expect(handoffKind('nonsense')).toBe('agent')
    expect(handoffKind('signin')).toBe('signin')
    expect(handoffKind('agent')).toBe('agent')
  })

  it('only an agent handoff shares its sign-ins on hand-back', () => {
    expect(handoffSharesSignins('agent')).toBe(true)
    expect(handoffSharesSignins('signin')).toBe(false)
  })

  it('normalises the kind of every handoff the stream carries', () => {
    const list = readHandoffs([
      { cardId: 'c1', cardName: 'A', agentName: 'bot', reason: 'do it', kind: 'signin' },
      { cardId: 'c2', cardName: 'B', agentName: 'bot', reason: 'do it' }, // older machine: no kind
      { cardId: 'c3', cardName: 'C', agentName: 'bot', reason: 'do it', kind: 'bogus' }
    ])
    expect(list.map((h) => h.kind)).toEqual(['signin', 'agent', 'agent'])
  })

  it('hands a signin handoff back with kind signin, so nothing is shared upstream', async () => {
    const { handoffs, closed } = book()
    const waiting = handoffs.begin({ ...ask, cardId: 'card-signin', kind: 'signin' })
    expect(handoffs.forCard('card-signin')?.kind).toBe('signin')
    expect(handoffs.finish('card-signin', 'done', 'device:phone')).toBe(true)
    const result = await waiting
    expect(result.outcome).toBe('done')
    expect(result.handoff.kind).toBe('signin')
    expect(handoffSharesSignins(result.handoff.kind)).toBe(false)
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ handoff: expect.objectContaining({ kind: 'signin' }) }))
  })

  it('keeps the ordinary agent handoff sharing its sign-ins (unchanged)', async () => {
    const { handoffs } = book()
    const waiting = handoffs.begin({ ...ask, cardId: 'card-agent', kind: 'agent' })
    expect(handoffs.finish('card-agent', 'done', 'device:phone')).toBe(true)
    const result = await waiting
    expect(result.handoff.kind).toBe('agent')
    expect(handoffSharesSignins(result.handoff.kind)).toBe(true)
  })
})
