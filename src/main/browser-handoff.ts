/**
 * A BROWSER HANDED TO THE PERSON (owner 12-08, after Kumomado's browser_handoff:
 * 「browsers直接是手机端打开鉴权，结合HITL box在需要时agent提示打开browsers」).
 *
 * An agent reaches a page only the person should act on: a password, a code, a
 * passkey, a CAPTCHA. It leaves the card on that page and runs
 *
 *   cookrew browser handoff "<card>" "<what the person should do>" [--timeout <s>]
 *
 * which opens a HANDOFF here and waits. The person is told on every screen at
 * once (the HITL box on the desktop and the console, a push that opens the card
 * on the phone, where the card takes the phone's size), signs in, and hands the
 * card back: done, or declined. The agent's command returns then, or at its
 * timeout, or when the agent gives up (its CLI goes away).
 *
 * One handoff per card at a time: the card is one page, and a second agent
 * asking for it would ask the person for two things in one place.
 *
 * Outcomes and the CLI's exit codes, as Kumomado's: done 0, timeout 3,
 * declined 4, and cancelled (the agent left, or the card went) 5.
 */

import type { BrowserHandoff } from '../shared/browser-handoff'

export type HandoffOutcome = 'done' | 'declined' | 'timeout' | 'cancelled'

export const HANDOFF_EXIT: Readonly<Record<HandoffOutcome, number>> = { done: 0, timeout: 3, declined: 4, cancelled: 5 }
export const HANDOFF_DEFAULT_MS = 15 * 60 * 1000
export const HANDOFF_MAX_MS = 60 * 60 * 1000
const REASON_MAX = 120

export type Handoff = BrowserHandoff

export interface HandoffClose {
  readonly handoff: Handoff
  readonly outcome: HandoffOutcome
  /** Who closed it: a person's device, or 'agent' / 'clock' / 'card'. */
  readonly by: string
}

export interface HandoffBookDeps {
  readonly now?: () => number
  readonly newId: () => string
  /** A handoff opened: tell the person everywhere. */
  readonly opened: (handoff: Handoff) => void
  /** A handoff closed, however it closed: take the notices down, sync the card's sign-ins. */
  readonly closed: (close: HandoffClose) => void
  readonly setTimer?: (fn: () => void, ms: number) => { cancel(): void }
}

export interface HandoffBook {
  /** Open a handoff and wait for its outcome. Refused (throws) when the card is already handed over. */
  begin(input: Omit<Handoff, 'id' | 'startedAt' | 'expiresAt' | 'reason'> & { reason: string; timeoutMs?: number; signal?: AbortSignal }): Promise<HandoffClose>
  /** The person hands the card back. False when nothing was open on it. */
  finish(cardId: string, outcome: 'done' | 'declined', by: string): boolean
  /** The card is gone: its handoff ends, cancelled. */
  cardGone(cardId: string): void
  open(): Handoff[]
  forCard(cardId: string): Handoff | null
}

/** One line of at most 120 characters: the notification's title and the HITL card's words. */
export function handoffReason(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX)
}

/**
 * A PAYMENT TO APPROVE (owner 12-20: 「让用户可以在我们的harness上做到自动注册和购买行为」).
 * `--pay "<amount> to <merchant>"` makes the handoff an approval: the money leads
 * the line, so the bar and the phone's push show what is paid and to whom first.
 */
export function paymentReason(pay: string, words: string): string {
  const what = pay.replace(/\s+/g, ' ').trim()
  const why = words.replace(/\s+/g, ' ').trim()
  return handoffReason(why ? `Approve payment: ${what} · ${why}` : `Approve payment: ${what}`)
}

/** What the agent's command answers when the person handed the card back, by kind. */
export function handbackAnswer(close: HandoffClose, payment: boolean): string {
  if (payment) {
    return `Approved (${close.by}): ${close.handoff.reason}. Pay now on this card, exactly that, and nothing more; then take a snapshot of the receipt.`
  }
  return `Handed back (${close.by}): ${close.handoff.reason}. Take a snapshot and check it worked.`
}

/** What the agent's command says when the handoff ended without the person's yes. */
export function handoffEndWords(outcome: Exclude<HandoffOutcome, 'done'>, payment: boolean): string {
  if (outcome === 'timeout') return payment ? 'Nobody approved the payment in time: do not pay. Run it again to keep waiting.' : 'Nobody handed it back in time; run it again to keep waiting.'
  if (outcome === 'declined') return payment ? 'The person declined the payment: do not pay.' : 'The person declined.'
  return 'The handoff ended (the card went, or the wait was cancelled).'
}

/** --timeout in seconds, clamped; the default when absent or unreadable. */
export function handoffTimeoutMs(raw: string | undefined): number {
  const seconds = raw === undefined ? NaN : Number(raw)
  if (!Number.isFinite(seconds) || seconds <= 0) return HANDOFF_DEFAULT_MS
  return Math.min(HANDOFF_MAX_MS, Math.max(10_000, Math.round(seconds * 1000)))
}

export function createHandoffBook(deps: HandoffBookDeps): HandoffBook {
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return { cancel: () => clearTimeout(t) } })
  const live = new Map<string, { handoff: Handoff; settle: (close: HandoffClose) => void }>()

  const close = (cardId: string, outcome: HandoffOutcome, by: string): boolean => {
    const entry = live.get(cardId)
    if (!entry) return false
    live.delete(cardId)
    const result: HandoffClose = { handoff: entry.handoff, outcome, by }
    try { deps.closed(result) } catch (error) { console.error('[cookrew] handoff close:', error) }
    entry.settle(result)
    return true
  }

  return {
    begin(input) {
      const reason = handoffReason(input.reason)
      if (!reason) return Promise.reject(new Error('Say what the person should do: cookrew browser handoff "<card>" "Sign in to GitHub"'))
      const held = live.get(input.cardId)
      if (held) return Promise.reject(new Error(`${held.handoff.agentName} already handed "${held.handoff.cardName}" to the person: ${held.handoff.reason}`))
      if (input.signal?.aborted) return Promise.reject(new Error('The handoff was cancelled before it began.'))
      const startedAt = now()
      const timeoutMs = Math.min(HANDOFF_MAX_MS, input.timeoutMs ?? HANDOFF_DEFAULT_MS)
      const handoff: Handoff = {
        id: deps.newId(), cardId: input.cardId, cardName: input.cardName, workspaceId: input.workspaceId,
        agentId: input.agentId, agentName: input.agentName, reason, startedAt, expiresAt: startedAt + timeoutMs
      }
      return new Promise<HandoffClose>((resolve) => {
        const timer = setTimer(() => close(handoff.cardId, 'timeout', 'clock'), timeoutMs)
        const abort = (): void => void close(handoff.cardId, 'cancelled', 'agent')
        input.signal?.addEventListener('abort', abort, { once: true })
        live.set(handoff.cardId, {
          handoff,
          settle: (result) => {
            timer.cancel()
            input.signal?.removeEventListener('abort', abort)
            resolve(result)
          }
        })
        try { deps.opened(handoff) } catch (error) { console.error('[cookrew] handoff open:', error) }
      })
    },
    finish: (cardId, outcome, by) => close(cardId, outcome, by),
    cardGone: (cardId) => void close(cardId, 'cancelled', 'card'),
    open: () => [...live.values()].map((entry) => entry.handoff).sort((a, b) => a.startedAt - b.startedAt),
    forCard: (cardId) => live.get(cardId)?.handoff ?? null
  }
}
