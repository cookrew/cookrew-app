import { describe, expect, it, vi } from 'vitest'
import { HANDOFF_DEFAULT_MS, HANDOFF_EXIT, HANDOFF_MAX_MS, createHandoffBook, handbackAnswer, handoffEndWords, handoffReason, handoffTimeoutMs, paymentReason, type HandoffClose } from '../src/main/browser-handoff'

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
const ask = { cardId: 'c1', cardName: 'GitHub', workspaceId: 'w', agentId: 'a1', agentName: 'Atlas', reason: '  Sign in to\nGitHub  ' }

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

  it('makes a payment an approval: the money leads, and only a yes says pay', async () => {
    const reason = paymentReason(' US$42.10  to Cloudflare ', 'gulpop.com, .ai, .app')
    expect(reason).toBe('Approve payment: US$42.10 to Cloudflare · gulpop.com, .ai, .app')
    expect(paymentReason('¥39 to 阿里云', '  ')).toBe('Approve payment: ¥39 to 阿里云')
    expect(paymentReason('US$1 to X', 'y'.repeat(300))).toHaveLength(120)

    const { handoffs } = book()
    const asked = handoffs.begin({ ...ask, reason })
    handoffs.finish('c1', 'done', 'phone')
    const close = await asked
    expect(handbackAnswer(close, true)).toMatch(/^Approved \(phone\): Approve payment: US\$42\.10 to Cloudflare.*Pay now on this card, exactly that/)
    expect(handbackAnswer(close, false)).toMatch(/^Handed back \(phone\)/)
    expect(handoffEndWords('declined', true)).toBe('The person declined the payment: do not pay.')
    expect(handoffEndWords('timeout', true)).toMatch(/^Nobody approved the payment in time: do not pay\./)
    expect(handoffEndWords('declined', false)).toBe('The person declined.')
  })
})
