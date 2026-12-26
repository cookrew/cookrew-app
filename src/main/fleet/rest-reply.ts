// WHETHER AN AGENT AT REST WAS READ, SAID BY ITS MACHINE.
//
// WHAT WAS MEASURED (2026-12-26, one Mac, 252 agents, 244 of them offline). A view draws an agent gone offline as a
// slip while its last reply is unread, so every view asked the ledger of every offline agent for its newest turn as
// it opened (native/app/slip_tail.go): 249 asks, to learn that 178 replies were read, 37 were not and 29 agents had
// never answered. Right after a start those asks waited up to 1.7 s behind one another.
//
// WHAT IS SAID. An offline agent's row in the fleet carries its newest reply's end and whether its person's read is
// kept (shared/fleet.ts · FleetLastReply), from the very turns GET /turns answers with (stream-adapters.ts ·
// turnHistoryOf). A view that is told does not ask. One that is not (a card not read yet, an older machine) asks as
// before, so nothing here has to be ready for a view to be right.
//
// WHEN A CARD IS READ. One card at a time, off the build. A card first seen offline waits for a start's own work
// (REST_SWEEP_DELAY_MS) and then takes its turn, a gap after the one before. A card that goes offline is read at
// once, and once more shortly after: the harness writes a turn's last records after the pane has gone. A mark
// written for a card (a read) reads it at once. A card no longer offline is forgotten: what was true of its last
// rest says nothing of its next.
//
// BETWEEN STARTS. What is known is kept a moment after it changed and taken up by the next start (rest-reply-kept.ts):
// its first snapshot says it, and the cards are read in their turn all the same.

import type { AgentPhase, FleetLastReply } from '../../shared/fleet'
import type { TurnRecord } from '../../shared/turn'

/** An offline agent's newest reply, as its ledger has it. */
export interface RestReply {
  /** When it ended (TurnRecord.endedAt); null when the agent never answered with words. */
  readonly endedAt: number | null
  /** Its person's read of it is kept. */
  readonly seen: boolean
}

/** How long after the first agents are seen the cards first seen offline begin to be read. */
export const REST_SWEEP_DELAY_MS = 5_000
/** The pause between two of those cards. */
export const REST_SWEEP_GAP_MS = 20
/** The second look after a card went offline. */
export const REST_SETTLE_MS = 2_500

const NO_REPLY: RestReply = Object.freeze({ endedAt: null, seen: false })

/**
 * Space as Go's strings.TrimSpace takes it, and nothing else: the app decides that a turn was answered with words
 * by it (native/app/slip_tail.go · slipReplied), and the two must decide the same.
 */
const GO_SPACE_ONLY = /^[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/

/** Whether a turn was answered with words, as the app reads it. */
export const repliedWithWords = (reply: unknown): boolean => typeof reply === 'string' && !GO_SPACE_ONLY.test(reply)

/**
 * The newest turn answered with words, of a card's whole ledger: what the app finds by asking for its newest turn,
 * then eight, thirty-two and all of them while none has words (slip_tail.go).
 */
export function newestReplyOf(turns: readonly TurnRecord[]): RestReply {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]
    if (!repliedWithWords(turn.reply)) continue
    return { endedAt: Number.isFinite(turn.endedAt) ? turn.endedAt : 0, seen: turn.seenAt != null }
  }
  return NO_REPLY
}

/** Reads a card's newest reply from its turns as GET /turns answers them. */
export const restReplyReader =
  (turnsOf: (terminalId: string) => Promise<readonly TurnRecord[]>) =>
  async (terminalId: string): Promise<RestReply> =>
    newestReplyOf(await turnsOf(terminalId))

/** The fact as an offline agent's row carries it. */
export const lastReplyRow = (rest: RestReply): FleetLastReply => ({
  ...(rest.endedAt !== null ? { endedAt: rest.endedAt } : {}),
  ...(rest.endedAt !== null && rest.seen ? { seen: true as const } : {})
})

export interface RestReplyBook {
  /** What is known now, by terminal id: offline cards only. An entry is replaced, never edited. */
  held: () => ReadonlyMap<string, RestReply>
  /** The agents of a build, with their phases: queues the ones worth a read, forgets the ones no longer offline. */
  see: (agents: ReadonlyArray<{ id: string; phase: AgentPhase }>) => void
  /** A mark of this card was written: an offline card is read again at once. */
  touch: (terminalId: string) => void
  onChange: (listener: () => void) => () => void
  close: () => void
}

/** Where what is known is kept between starts (rest-reply-kept.ts). */
export interface RestReplyKeeper {
  /** What the run before knew, by terminal id: read once, as the book is made. */
  load: () => ReadonlyMap<string, RestReply>
  /** Keeps what is known now. May throw: the book says so and goes on. */
  save: (held: ReadonlyMap<string, RestReply>) => void
}

/** How long after what is known changed it is kept: the changes of a sweep are a few writes, not one a card. */
export const REST_KEEP_DELAY_MS = 500

export interface RestReplyBookOptions {
  sweepDelayMs?: number
  sweepGapMs?: number
  settleMs?: number
  keepDelayMs?: number
  /** Absent, nothing is kept and every start begins knowing nothing. */
  kept?: RestReplyKeeper
  /** What is waited for between two cards. Test seam; the real one lets the main thread's other work through. */
  pause?: () => Promise<void>
}

const untilOtherWork = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const frozen = (rest: RestReply): RestReply => Object.freeze({ endedAt: rest.endedAt, seen: rest.seen })

/** What the run before knew; nothing when it cannot be read. */
function keptBefore(keeper: RestReplyKeeper | undefined): ReadonlyMap<string, RestReply> {
  if (keeper === undefined) return new Map()
  try {
    return new Map([...keeper.load()].map(([id, rest]) => [id, frozen(rest)]))
  } catch (error) {
    console.error('What was known of the agents at rest was not read:', error)
    return new Map()
  }
}

type Timer = ReturnType<typeof setTimeout>

export function createRestReplyBook(
  read: (terminalId: string) => Promise<RestReply | null>,
  options: RestReplyBookOptions = {}
): RestReplyBook {
  const sweepDelayMs = options.sweepDelayMs ?? REST_SWEEP_DELAY_MS
  const sweepGapMs = options.sweepGapMs ?? REST_SWEEP_GAP_MS
  const settleMs = options.settleMs ?? REST_SETTLE_MS
  const keepDelayMs = options.keepDelayMs ?? REST_KEEP_DELAY_MS
  const pause = options.pause ?? untilOtherWork
  const keeper = options.kept
  let held: ReadonlyMap<string, RestReply> = keptBefore(keeper)
  /** The cards of the last build, and the offline ones among them. */
  let cards: ReadonlySet<string> = new Set()
  let offline: ReadonlySet<string> = new Set()
  /** Read at once, in the order asked. */
  const soon = new Set<string>()
  /** First seen offline: read in their turn, a gap apart. */
  const later = new Set<string>()
  const settles = new Map<string, Timer>()
  const listeners = new Set<() => void>()
  let sweepTimer: Timer | null = null
  let swept = false
  let draining: Promise<void> | null = null
  let keepTimer: Timer | null = null
  let closed = false

  const tell = (): void => {
    for (const listener of listeners) listener()
  }

  const keepNow = (): void => {
    try {
      keeper?.save(held)
    } catch (error) {
      console.error('What is known of the agents at rest was not kept:', error)
    }
  }

  /** What is known is replaced, and kept a moment later: every change of that moment in one write. */
  const hold = (next: ReadonlyMap<string, RestReply>): void => {
    held = next
    if (keeper === undefined || keepTimer !== null) return
    keepTimer = setTimeout(() => {
      keepTimer = null
      keepNow()
    }, keepDelayMs)
    keepTimer.unref?.()
  }

  const drop = (id: string): void => {
    if (!held.has(id)) return
    hold(new Map([...held].filter(([one]) => one !== id)))
    tell()
  }

  const readOne = async (id: string): Promise<void> => {
    let reply: RestReply | null = null
    try {
      reply = await read(id)
    } catch (error) {
      console.error("An agent's newest reply was not read:", error)
    }
    // It left while it was read: what was read is its last rest's.
    if (closed || !offline.has(id)) return
    // A card that could not be read is not spoken for: a view asks its ledger.
    if (reply === null) return drop(id)
    const before = held.get(id)
    if (before !== undefined && before.endedAt === reply.endedAt && before.seen === reply.seen) return
    hold(new Map(held).set(id, frozen(reply)))
    tell()
  }

  const drain = (): Promise<void> => {
    if (draining !== null) return draining
    const run = async (): Promise<void> => {
      try {
        while (!closed) {
          const [id] = soon
          if (id === undefined) break
          soon.delete(id)
          await readOne(id)
          await pause()
        }
      } finally {
        draining = null
      }
    }
    draining = run()
    return draining
  }

  const armSweep = (): void => {
    if (closed || sweepTimer !== null || later.size === 0) return
    sweepTimer = setTimeout(sweep, swept ? sweepGapMs : sweepDelayMs)
    sweepTimer.unref?.()
  }

  /** The next card first seen offline takes its turn. */
  const sweep = (): void => {
    sweepTimer = null
    swept = true
    if (closed) return
    const [id] = later
    if (id === undefined) return
    later.delete(id)
    soon.add(id)
    void drain().then(armSweep)
  }

  const atOnce = (id: string): void => {
    later.delete(id)
    soon.add(id)
    void drain()
  }

  const unsettle = (id: string): void => {
    const timer = settles.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    settles.delete(id)
  }

  return {
    held: () => held,
    see: (agents) => {
      if (closed) return
      const nextCards = new Set(agents.map((agent) => agent.id))
      const nextOffline = new Set(agents.flatMap((agent) => (agent.phase === 'offline' ? [agent.id] : [])))
      for (const id of nextOffline) {
        if (offline.has(id)) continue
        if (!cards.has(id)) {
          later.add(id) // first seen, and offline already
          continue
        }
        // It went offline: now, and once more when the harness has written its last.
        atOnce(id)
        unsettle(id)
        // Cleared when the card is woken, and with the book: it fires for a card still offline.
        const timer = setTimeout(() => {
          settles.delete(id)
          atOnce(id)
        }, settleMs)
        timer.unref?.()
        settles.set(id, timer)
      }
      for (const id of offline) {
        if (nextOffline.has(id)) continue
        soon.delete(id)
        later.delete(id)
        unsettle(id)
      }
      cards = nextCards
      offline = nextOffline
      // Dropped without a word: the row of a card that is not offline carries none of this.
      if ([...held.keys()].some((id) => !nextOffline.has(id))) hold(new Map([...held].filter(([id]) => nextOffline.has(id))))
      armSweep()
    },
    touch: (terminalId) => {
      if (offline.has(terminalId)) atOnce(terminalId)
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    close: () => {
      closed = true
      soon.clear()
      later.clear()
      if (sweepTimer !== null) clearTimeout(sweepTimer)
      sweepTimer = null
      for (const timer of settles.values()) clearTimeout(timer)
      settles.clear()
      // A change still waiting to be kept is kept now.
      if (keepTimer === null) return
      clearTimeout(keepTimer)
      keepTimer = null
      keepNow()
    }
  }
}
