// Agent state, from herdr itself — the signal Cookrew otherwise scrapes.
//
// WHAT THIS IS FOR
// ----------------
// turn-tracker decides a turn has ended by reading the screen: the PTY has been
// silent for N ms, the tail shows no spinner, and no "attention" pattern
// matched. Three inferences, each with its own failure mode, all derived from
// pixels an agent happened to paint.
//
// herdr tracks agent lifecycle directly for the panes it hosts: `agent list`
// names every pane that has an agent, with its state and a count of that
// state's changes.
//
// WHY A CACHE AND NOT AN AWAIT
// ----------------------------
// turn-tracker's poll() is synchronous and runs on a timer. Making it async to
// query herdr would restructure the state machine around IO, which is the
// opposite of the goal. So this asks beside the main thread, keeps a map, and
// exposes a SYNCHRONOUS read. The IO is async; the reader is not.
//
// WHY IT ASKS, AND DOES NOT SUBSCRIBE
// -----------------------------------
// herdr has `pane.agent_status_changed` per pane only, and this feed used to
// subscribe to every Cookrew pane on one connection. herdr 0.9.5 serves such a
// subscription by LOOKING at the pane about every 100 ms, a whole pane_get
// with the pane's processes read each time, whether or not anything changed.
// Measured 2026-12-26:
//   - a server in use, 62 Cookrew panes, 46 of them with no agent, two state
//     changes a minute in all: one more subscriber like this feed took herdr
//     from 12.6% of a core to 17.5%, the 46 empty panes alone 3.8 points;
//   - a server of a trial's own, 40 panes and 16 agents: the subscription
//     +4.4 points, `agent list` asked four times a second +0.6, saying the
//     same states.
// The subscription said a change 15-109 ms after it (median 56); a look says
// it within BEAT_MS. Every reader takes a state as a level, and the one that
// acts on it reads the pane first (backend-phase-gate.ts).
//
// Gone with the subscription: its socket and reconnects, the snapshot taken
// behind it and the second one at herdr's answer (a change between the two
// was heard by nobody), a line that outgrew a unix socket's buffer at some 135
// panes, and CLI children run inline at every refresh. An answer here is the
// whole truth of its moment, so there is no window to close.

import { EventEmitter } from 'node:events'

export type HerdrStatus = 'idle' | 'working' | 'blocked' | 'done'

/** What the feed announces on 'retracted': herdr withdrew its state for this session. */
export interface StatusRetraction {
  sessionName: string
}

/** What the feed announces on 'status': herdr has a state for this session. */
export interface StatusObservation {
  sessionName: string
  status: HerdrStatus
}

/** herdr's answer to a question of the feed's, and how it came. */
export interface StatusAnswer {
  /** The envelope as herdr printed it. */
  text: string
  /** Over the socket. An answer that cost a child process is not asked for on the short beat. */
  cheap: boolean
}

/** Asks herdr a read-only question beside the main thread (`agent list`, `pane list`); rejects when there was no answer. */
export type StatusAsk = (args: string[], timeoutMs: number) => Promise<StatusAnswer>

export interface StatusFeedOptions {
  ask: StatusAsk
  /** Between two looks while a state may change soon: an agent works or asks, or the feed was told to watch. */
  beatMs?: number
  /** Between two looks while every agent rests. */
  restMs?: number
  /** Between two looks while herdr gives no answer. */
  retryMs?: number
  /** How long the short beat is kept after `watch`: an agent that was sent a prompt, or is booting, starts within it. */
  watchMs?: number
  now?: () => number
  /** Runs `run` once, `ms` from now; the answer cancels it. A timer that never holds the app open, unless given. */
  schedule?: (run: () => void, ms: number) => () => void
}

/** A state is said within this of its change while anything is at work. */
export const BEAT_MS = 250
/**
 * With every agent at rest and nothing announced (watch), the next change is
 * an agent that starts by itself: said within this.
 */
export const REST_MS = 1000
/** herdr gone: asked again at this pace. */
export const RETRY_MS = 2000
const WATCH_MS = 30_000
/** The fastest beat of answers that cost a child process each (the socket could not be asked). */
export const CHILD_BEAT_MS = 2000
const ASK_TIMEOUT_MS = 2000
/**
 * Unanswered looks in a row before every cached state is dropped. One is a
 * busy moment; a second one, a beat later, is a server that is not there.
 */
const SILENCES_BEFORE_BLANK = 2

/** An agent of `agent list`: the pane it is in, its state, and herdr's count of that state's changes. */
export interface FeedAgent {
  paneId: string
  /** `unknown` is herdr standing behind no state: a retraction, never a state. */
  status: HerdrStatus | 'unknown'
  seq: number | null
}

const isKnown = (status: unknown): status is HerdrStatus =>
  status === 'idle' || status === 'working' || status === 'blocked' || status === 'done'

/**
 * herdr pane id -> Cookrew session name, from a `pane list` envelope: the
 * labelled panes, since an unlabelled one is not a Cookrew terminal. Null when
 * the envelope is not a listing (a refusal, junk): no answer, which is not the
 * same as "no panes".
 */
export function labelsFrom(raw: string): Map<string, string> | null {
  let panes: unknown
  try {
    panes = (JSON.parse(raw) as { result?: { panes?: unknown } } | null)?.result?.panes
  } catch {
    return null
  }
  if (!Array.isArray(panes)) return null
  return new Map(
    panes.flatMap((entry: unknown): [string, string][] => {
      if (entry === null || typeof entry !== 'object') return []
      const { pane_id: paneId, label } = entry as Record<string, unknown>
      return typeof paneId === 'string' && typeof label === 'string' && label.length > 0 ? [[paneId, label]] : []
    })
  )
}

/**
 * The agents of an `agent list` envelope; null when it is not a listing.
 *
 * A state word this file does not know reads as `unknown`. That is the safe
 * side: every reader takes "no state" as "infer", and a state misread as rest
 * ends a turn early and mints a checkpoint from a half-finished reply.
 */
export function agentsFrom(raw: string): FeedAgent[] | null {
  let agents: unknown
  try {
    agents = (JSON.parse(raw) as { result?: { agents?: unknown } } | null)?.result?.agents
  } catch {
    return null
  }
  if (!Array.isArray(agents)) return null
  return agents.flatMap((entry: unknown): FeedAgent[] => {
    if (entry === null || typeof entry !== 'object') return []
    const { pane_id: paneId, agent_status: status, state_change_seq: seq } = entry as Record<string, unknown>
    if (typeof paneId !== 'string') return []
    return [{ paneId, status: isKnown(status) ? status : 'unknown', seq: typeof seq === 'number' ? seq : null }]
  })
}

const unheldTimer = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  // Never hold the app open for a look.
  timer.unref?.()
  return () => clearTimeout(timer)
}

/**
 * Cached agent state, plus a PUSH door for consumers that care about the
 * moment rather than the value.
 *
 * The synchronous read (statusFor) is what turn-tracker's poll needs and the
 * reason this class exists. But "herdr now has a state for this pane" is an
 * EVENT, and one consumer — terminal.booted's boot timer — needs it as one:
 * the first known state on a new pane is the agent becoming reachable. So
 * 'status' is emitted for every state seen for the first time or changed, and
 * for every known state at the look a refresh asks for. `unknown` announces
 * nothing: it is a retraction, and a retraction is not a state.
 */
export class HerdrStatusFeed extends EventEmitter {
  private readonly ask: StatusAsk
  private readonly beatMs: number
  private readonly restMs: number
  private readonly retryMs: number
  private readonly watchMs: number
  private readonly now: () => number
  private readonly schedule: (run: () => void, ms: number) => () => void
  /** Cookrew session name -> latest status. Keyed by LABEL, not pane id. */
  private status = new Map<string, HerdrStatus>()
  /** Cookrew session name -> herdr's count of its state changes at the last look. */
  private seqs = new Map<string, number | null>()
  /** herdr pane id -> Cookrew session name. */
  private labels = new Map<string, string>()
  /** The panes the last answer named an agent in; none after a silence, when every name is to be read again. */
  private listed = new Set<string>()
  private stopped = true
  /** Raised by every stop: an answer of an earlier run is dropped. */
  private run = 0
  private cancelNext: (() => void) | null = null
  private looking: Promise<void> | null = null
  /** Asked to look while a look was out: that answer may be older than the reason for asking. */
  private again = false
  /** The next look announces every state it finds, changed or not (refresh). */
  private announceAll = false
  private refreshQueued = false
  private silences = 0
  private watchUntil = 0
  private cheap = true
  private live = false

  constructor(options: StatusFeedOptions) {
    super()
    this.ask = options.ask
    this.beatMs = options.beatMs ?? BEAT_MS
    this.restMs = options.restMs ?? REST_MS
    this.retryMs = options.retryMs ?? RETRY_MS
    this.watchMs = options.watchMs ?? WATCH_MS
    this.now = options.now ?? Date.now
    this.schedule = options.schedule ?? unheldTimer
  }

  /**
   * Record a known state and announce it.
   *
   * A consumer timing a boot asks "is the agent there yet", and a pane herdr
   * names again as still-idle at a refresh answers that question just as well
   * as a transition does. The listeners are bounded and cheap; a missed
   * announcement costs a sample, a duplicate costs nothing.
   */
  private record(sessionName: string, status: HerdrStatus): void {
    this.status.set(sessionName, status)
    // A throwing listener (the chain reaches webContents.send, which throws on
    // a torn-down window during quit) must not escape into the look.
    try {
      this.emit('status', { sessionName, status } satisfies StatusObservation)
    } catch (error) {
      console.error('[herdr-status] status listener failed:', error)
    }
  }

  /** herdr withdrew a state: forget it, and say so — a retraction is news too. */
  private retract(sessionName: string): void {
    this.status.delete(sessionName)
    try {
      this.emit('retracted', { sessionName } satisfies StatusRetraction)
    } catch (error) {
      console.error('[herdr-status] retraction listener failed:', error)
    }
  }

  /**
   * The latest status for a Cookrew session, or null when herdr has not said.
   *
   * Null is the important return: it means "no signal", and every caller falls
   * back to inferring. A pane herdr has never reported on, a herdr that does
   * not answer, and a status of `unknown` are all indistinguishable here on
   * purpose — none of them is a fact a turn boundary should be decided on.
   */
  statusFor(sessionName: string): HerdrStatus | null {
    return this.status.get(sessionName) ?? null
  }

  /** True while herdr answers. */
  get connected(): boolean {
    return this.live
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.look()
  }

  stop(): void {
    this.stopped = true
    this.run += 1
    this.cancelNext?.()
    this.cancelNext = null
    this.again = false
    this.announceAll = false
    this.silences = 0
    this.live = false
    this.status.clear()
    this.seqs.clear()
    this.listed.clear()
  }

  /**
   * A state is about to change: a prompt is on its way to an agent, or an
   * agent is starting. Looks now, and keeps the short beat for watchMs, so
   * the change is said as soon as when an agent is already at work.
   */
  watch(): void {
    this.watchUntil = this.now() + this.watchMs
    this.look()
  }

  /**
   * Look now, and announce every state found.
   *
   * Called when Cookrew makes a terminal: the boot timer waits for the first
   * state said of its pane, and takes a state said of a pane that was there
   * already as the sign of a reattach. An agent is about to start in it too.
   */
  refresh(): void {
    this.announceAll = true
    this.watch()
  }

  /**
   * Coalesce a synchronous terminal-spawn burst into one refresh.
   *
   * A workspace switch constructs every incoming PtySession in one call stack.
   * One microtask runs after the burst, when every new pane exists.
   */
  refreshSoon(): void {
    if (this.refreshQueued) return
    this.refreshQueued = true
    queueMicrotask(() => {
      this.refreshQueued = false
      // A microtask has no handler frame above it — an escape here is an
      // uncaught main-process exception, not a failed refresh.
      try {
        this.refresh()
      } catch (error) {
        console.error('[herdr-status] deferred refresh failed:', error)
      }
    })
  }

  /** Settles once no look is out, nor owed to a refresh made while one was. */
  async whenLooked(): Promise<void> {
    while (this.looking) await this.looking
  }

  /** One look at a time: of two questions out at once, the older answer could come last and stand. */
  private look(): void {
    if (this.stopped) return
    if (this.looking) {
      this.again = true
      return
    }
    this.cancelNext?.()
    this.cancelNext = null
    const run = this.run
    this.looking = this.lookOnce(run).then(() => {
      this.looking = null
      if (this.stopped) return
      // A look asked for while this one was out is owed: by a refresh, or by a start after a stop.
      if (this.again) {
        this.again = false
        this.look()
        return
      }
      this.cancelNext = this.schedule(() => {
        this.cancelNext = null
        this.look()
      }, this.delay())
    })
  }

  private async lookOnce(run: number): Promise<void> {
    const announce = this.announceAll
    this.announceAll = false
    try {
      const answer = await this.ask(['agent', 'list'], ASK_TIMEOUT_MS)
      const agents = agentsFrom(answer.text)
      if (agents === null) throw new Error('herdr agent list: not a listing')
      // An agent in a pane the last answer named none in: the pane may be new,
      // and herdr may have given a new pane the id of one since closed. Its
      // name is read now, after the answer that named it.
      const labels = agents.some((agent) => !this.listed.has(agent.paneId)) ? await this.readLabels() : null
      if (run !== this.run) return
      if (labels !== null) this.labels = labels
      this.listed = new Set(agents.map((agent) => agent.paneId))
      this.cheap = answer.cheap
      this.silences = 0
      this.live = true
      this.take(agents, announce)
    } catch {
      if (run !== this.run) return
      // What this look owed is owed by the next one that is answered.
      this.announceAll ||= announce
      this.silent()
    }
  }

  private async readLabels(): Promise<Map<string, string>> {
    const labels = labelsFrom((await this.ask(['pane', 'list'], ASK_TIMEOUT_MS)).text)
    if (labels === null) throw new Error('herdr pane list: not a listing')
    return labels
  }

  /**
   * One answer, the whole truth of its moment: what changed is announced, and
   * a state held for a session the answer does not name is withdrawn.
   *
   * herdr's count says that a state changed between two looks even when the
   * same word stands at both (working, done, working again inside one beat).
   * That is announced as the state it is now, so whoever keeps an agent's
   * clock hears that it moved.
   */
  private take(agents: FeedAgent[], announceAll: boolean): void {
    // By session name, the last pane wearing it: two panes under one name
    // would otherwise be announced against each other at every look. A pane
    // Cookrew does not own is not an error — it is simply not ours to record.
    const named = new Map<string, FeedAgent>()
    for (const agent of agents) {
      const label = this.labels.get(agent.paneId)
      if (label !== undefined) named.set(label, agent)
    }
    const counted = this.seqs
    this.seqs = new Map([...named].map(([label, agent]) => [label, agent.seq]))
    for (const [label, agent] of named) {
      const held = this.status.get(label)
      if (agent.status === 'unknown') {
        // unknown ERASES: herdr retracting a state must not leave the old one
        // behind, or a stale `working` blocks turn finalization forever.
        if (held !== undefined) this.retract(label)
        continue
      }
      const moved = counted.get(label) !== agent.seq
      if (held !== agent.status || moved || announceAll) this.record(label, agent.status)
    }
    // Its agent went, or its pane: herdr stands behind no state for it.
    for (const label of [...this.status.keys()]) if (!named.has(label)) this.retract(label)
  }

  /**
   * herdr gave no answer. Twice in a row, every cached state is a GUESS about
   * a world that has moved on — and the server dying mid-`working` is
   * precisely when the guess is wrong. Callers treat an empty map as "no
   * signal" and fall back to inference, which is strictly better than a stale
   * fact. Nothing is announced; the next answer says every state again.
   */
  private silent(): void {
    this.silences += 1
    // Whatever answers next may be another server, with pane ids of its own.
    this.listed.clear()
    if (this.silences < SILENCES_BEFORE_BLANK) return
    this.live = false
    this.status.clear()
    this.seqs.clear()
  }

  private delay(): number {
    // One silence is asked about again a beat later; from the second on, at the pace of a server that is away.
    if (this.silences >= SILENCES_BEFORE_BLANK) return this.retryMs
    if (this.silences > 0) return Math.min(this.beatMs, this.retryMs)
    const wanted = this.now() < this.watchUntil || this.atWork() ? this.beatMs : this.restMs
    return this.cheap ? wanted : Math.max(wanted, CHILD_BEAT_MS)
  }

  /** An agent whose state ends by itself: a turn that finishes, a question that is answered. */
  private atWork(): boolean {
    for (const status of this.status.values()) if (status === 'working' || status === 'blocked') return true
    return false
  }
}

/**
 * The process-wide feed, mirroring pty.ts's `setMultiplexer`/`multiplexer`.
 *
 * A singleton because the consumer is turn-tracker's poll timer, which has no
 * route to an injected instance and must not grow one just to read a status.
 */
let activeFeed: HerdrStatusFeed | null = null

export function setStatusFeed(feed: HerdrStatusFeed | null): void {
  activeFeed?.stop()
  activeFeed = feed
}

export function statusFeed(): HerdrStatusFeed | null {
  return activeFeed
}

/**
 * herdr's view of an agent, or null when there is none.
 *
 * Null is the answer whenever anything is uncertain — no feed, no herdr, a
 * pane never reported on, or a status of `unknown`. Callers infer in that case,
 * exactly as they always have.
 */
export function agentStatus(sessionName: string): HerdrStatus | null {
  return activeFeed?.statusFor(sessionName) ?? null
}
