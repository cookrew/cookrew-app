// A MESSAGE FROM COOKREW ITSELF TO AN AGENT THAT IS NOT WAITING FOR ONE: an
// ask it handed out has ended (ask-report.ts), or a check it caused went red.
// One way to deliver them, so every sender keeps the same manners:
//
// - addressed by card id: a name is changed under an agent, its card is not;
// - several within NOTICE_GATHER_MS go as one message;
// - never into a turn in flight, nor over a question on its screen: it waits
//   until the agent is at rest, and what comes meanwhile joins it;
// - at most NOTICES_PER_HOUR messages an hour to one agent: the rest wait too;
// - an agent that is gone, or cannot be reached after NOTICE_TRIES, or is not at
//   rest for NOTICE_HOLD_MS (NOTICE_ASKING_MS at a question), costs the message,
//   never the sender: the notice's own `undelivered` is told, and says it to the
//   person. "Working" and "asking" are readings of a screen and can be wrong for good.
//
// A message starts a turn nobody typed. Send one only to an agent that asked
// for it, or whose own work it is about.

import { neverTyped, type DispatchRecord } from './dispatch'

export const NOTICE_GATHER_MS = 8_000
/** How often an agent that is busy, or was not reached, is looked at again. */
export const NOTICE_RETRY_MS = 5_000
export const NOTICES_PER_HOUR = 12
export const NOTICE_TRIES = 5
/** The most notices one message carries; the others go in the next. */
export const NOTICES_PER_MESSAGE = 10
const HOUR_MS = 60 * 60_000
/** The longest a message waits for an agent. Long: a real turn lasts hours. */
export const NOTICE_HOLD_MS = 6 * HOUR_MS
/** The longest it waits behind one question: only the person can end that, so they hear of it sooner. */
export const NOTICE_ASKING_MS = HOUR_MS / 2

export interface AgentNotice {
  /** The card id of the agent it is for. */
  readonly to: string
  /** One key, one notice: a second one replaces the first while it waits. */
  readonly key: string
  readonly text: string
  /** It is in the agent's pane. */
  readonly delivered?: () => void
  /** It never will be: the agent is gone, cannot be reached, or was not at rest in all that time. */
  readonly undelivered?: (why: NoticeLost) => void
}

export type NoticeLost = 'gone' | 'unreachable' | 'held'

/** An agent as a message meets it. A sleeping one is at rest. */
export type NoticeRest = 'rest' | 'working' | 'asking'

/** What became of one message: 'later' when the agent could not take it just now. */
export type NoticeSent = 'sent' | 'later' | 'failed'

/** How the dispatch that carried a message stands, a moment after it went out. */
export function noticeSent(record: Pick<DispatchRecord, 'state' | 'error'> | undefined): NoticeSent {
  if (record?.state === 'failed') return 'failed'
  return record && neverTyped(record) ? 'later' : 'sent'
}

export interface AgentNoticeDeps {
  /** Is there still such a card? */
  exists(id: string): boolean
  /** Whether a turn runs, or a question stands on its screen. */
  restOf(id: string): NoticeRest
  send(id: string, text: string): Promise<NoticeSent>
  setTimer(fn: () => void, ms: number): unknown
  now(): number
  log?(message: string): void
}

interface Box {
  waiting: Held[]
  armed: boolean
  tries: number
  sentAt: number[]
  /** Since when it stands at a question, as far as the looks at it tell; null when it does not. */
  askingSince: number | null
}

type Held = AgentNotice & { readonly since: number }

export class AgentNotices {
  private readonly boxes = new Map<string, Box>()
  /** Shut until `open`: after a start no turn is known yet, and a working agent would read as at rest. */
  private shut = true

  constructor(private readonly deps: AgentNoticeDeps) {}

  post(notice: AgentNotice): void {
    const box = this.boxes.get(notice.to) ?? { waiting: [], armed: false, tries: 0, sentAt: [], askingSince: null }
    this.boxes.set(notice.to, box)
    box.waiting = [...box.waiting.filter((n) => n.key !== notice.key), { ...notice, since: this.deps.now() }]
    this.arm(notice.to, box, NOTICE_GATHER_MS)
  }

  /** The panes are back and their turns known: what was posted so far goes out. */
  open(): void {
    this.shut = false
    for (const [id, box] of this.boxes) if (box.waiting.length > 0) this.arm(id, box, NOTICE_GATHER_MS)
  }

  /** The agent learned it another way before it went out. */
  withdraw(to: string, key: string): void {
    const box = this.boxes.get(to)
    if (box) box.waiting = box.waiting.filter((n) => n.key !== key)
  }

  private arm(id: string, box: Box, ms: number): void {
    if (this.shut || box.armed) return
    box.armed = true
    this.deps.setTimer(() => {
      box.armed = false
      void this.flush(id, box)
    }, ms)
  }

  private async flush(id: string, box: Box): Promise<void> {
    if (box.waiting.length === 0) return
    if (!this.deps.exists(id)) return this.giveUp(id, box, box.waiting, 'gone')
    const now = this.deps.now()
    box.sentAt = box.sentAt.filter((at) => now - at < HOUR_MS)
    if (box.sentAt.length >= NOTICES_PER_HOUR) return this.arm(id, box, Math.max(NOTICE_RETRY_MS, box.sentAt[0] + HOUR_MS - now))
    const rest = this.deps.restOf(id)
    box.askingSince = rest === 'asking' ? (box.askingSince ?? now) : null
    if (rest !== 'rest') return this.hold(id, box)
    const batch = box.waiting.slice(0, NOTICES_PER_MESSAGE)
    // Out of the box while it is on its way: a notice of the same key posted now is a new one.
    box.waiting = box.waiting.slice(batch.length)
    const sent = await this.deps.send(id, batch.map((n) => n.text).join('\n\n')).catch((): NoticeSent => 'failed')
    if (sent === 'sent') {
      box.tries = 0
      box.sentAt = [...box.sentAt, this.deps.now()]
      for (const n of batch) tell(n.delivered)
    } else {
      if (sent === 'failed') box.tries += 1
      if (box.tries >= NOTICE_TRIES) {
        box.tries = 0
        this.giveUp(id, box, batch, 'unreachable')
      } else {
        const newer = new Set(box.waiting.map((n) => n.key))
        box.waiting = [...batch.filter((n) => !newer.has(n.key)), ...box.waiting]
      }
      // Not now, for as long as the person's own words stand in its box: that has an end too.
      if (sent === 'later') return this.hold(id, box)
    }
    if (box.waiting.length > 0) this.arm(id, box, sent === 'sent' ? NOTICE_GATHER_MS : NOTICE_RETRY_MS)
  }

  /** Not now: what waited too long is given up, the rest is looked at again. */
  private hold(id: string, box: Box): void {
    const now = this.deps.now()
    const asked = box.askingSince !== null && now - box.askingSince >= NOTICE_ASKING_MS
    const lost = box.waiting.filter((n) => asked || now - n.since >= NOTICE_HOLD_MS)
    if (lost.length > 0) this.giveUp(id, box, lost, 'held')
    if (box.waiting.length > 0) this.arm(id, box, NOTICE_RETRY_MS)
    else box.askingSince = null
  }

  private giveUp(id: string, box: Box, lost: readonly AgentNotice[], why: NoticeLost): void {
    box.waiting = box.waiting.filter((n) => !lost.includes(n))
    this.deps.log?.(`[cookrew] ${lost.length} notice(s) not delivered: agent ${id} ${why}`)
    for (const n of lost) tell(() => n.undelivered?.(why))
  }
}

/** A sender's own callback never stops the delivery of the others. */
function tell(callback: (() => void) | undefined): void {
  try {
    callback?.()
  } catch (error) {
    console.error('A notice callback failed:', error)
  }
}
