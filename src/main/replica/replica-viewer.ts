import {
  readReplicaUp,
  REPLICA_AID_MEMORY,
  REPLICA_QUEUE_MAX,
  type ReplicaDown,
  type ReplicaEncoding,
  type ReplicaIntent,
  type ReplicaScroll,
  type ReplicaTile
} from '../../shared/replica-wire'
import type { ReplicaSession } from './replica-session'
import { tileKey } from './replica-tile-key'

/**
 * ONE PHONE WATCHING ONE CARD'S REPLICA, whatever line carries it (replica-route.ts).
 *
 * DOWN: the session's latest gen from its start, then each message as the
 * session makes it, in order, in the encoding this phone asked for (plain
 * unless it can open gzip, shared/replica-wire.ts · ReplicaEncoding). A line that cannot take more holds the rest here
 * and sends it when it drains. A phone more than REPLICA_QUEUE_MAX changes
 * behind gets the gen from its start again instead of the backlog: the start
 * is bounded (one snapshot plus at most a history), the backlog of a stalled
 * line is not.
 *
 * UP: `rresync` (send the gen from its start again), `rscroll` (scroll the
 * card) and `rintent` (do what the finger did, replica-intents.ts). A scroll or
 * an intent for another gen is stale and dropped; a viewer that may not steer
 * the card right now (an agent holds it) is obeyed in neither, and a refused
 * intent is not remembered as done; scrolls are
 * applied at most once per REPLICA_SCROLL_MS, always the newest, which is the
 * design's 20 Hz. Positions are page-relative and never negative here; the
 * page clamps them to what it can scroll (recorder-script.ts).
 *
 * TILES (replica-tiles.ts) go beside the gen, never in its queue: only the
 * newest of each node matters. On a free line one goes at once; on a busy one
 * the newest per node waits and goes after the gen's own messages, once the
 * line drains. A tile of a gen the session has left is never sent. A phone
 * that said it would (`tellsNative`) gets no tile of a gen until it says it has
 * DRAWN that gen's copy (`rnative`, `drawn`): the hub's pump takes no
 * screenshot until some viewer has (replica-hub.ts). An old phone never says
 * it, and is taken as drawn, as before. A tile whose size and bytes equal the
 * last one this phone was sent for that node is not sent again
 * (replica-tile-key.ts): the pump sends every tile again for a phone that has
 * just drawn, and the others already have them.
 */

export const REPLICA_SCROLL_MS = 50

/** How bytes leave for this phone, and when more may go. */
export interface ReplicaLine {
  send(text: string): void
  /** May a message go now? False holds the rest until onceReady. */
  ready(): boolean
  onceReady(callback: () => void): void
}

export interface ReplicaViewerOptions {
  readonly scroll: (id: number, x: number, y: number) => void
  /**
   * Do what the finger did, on the real page (replica-intents.ts): the Mac
   * performs it with trusted input. Absent leaves the replica read-only.
   */
  readonly act?: (intent: ReplicaIntent) => void
  /** May this viewer move the card now? */
  readonly maySteer: () => boolean
  /** What this phone's socket asked for (replicaEncodingAsked); plain by default. */
  readonly encoding?: ReplicaEncoding
  /** This phone will say when its copy is drawn (replicaTellsNative); until then it gets no tile. */
  readonly tellsNative?: boolean
  /** This phone has just drawn a copy of a gen it had not: the card's tiles are wanted again. */
  readonly onNative?: () => void
  readonly now?: () => number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

type SessionView = Pick<ReplicaSession, 'gen' | 'replay' | 'subscribe'>

/** A scroll intent as the card takes it: whole pixels, never negative. */
export function clampScroll(intent: ReplicaScroll): { id: number; x: number; y: number } {
  return { id: intent.id, x: Math.max(0, Math.round(intent.x)), y: Math.max(0, Math.round(intent.y)) }
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export class ReplicaViewer {
  private queue: ReplicaDown[] = []
  /** Changes queued live since the queue was last empty. */
  private behind = 0
  private waiting = false
  private closed = false
  private unsubscribe: (() => void) | null = null
  private lastScrollAt = Number.NEGATIVE_INFINITY
  private heldScroll: { id: number; x: number; y: number } | null = null
  private cancelScroll: (() => void) | null = null
  /** The newest tile per node, waiting for the line. */
  private heldTiles = new Map<number, ReplicaTile>()
  /** The gen this phone last said it drew (rnative). */
  private nativeGen: number | null = null
  /** What this phone was sent of each node of `sentGen`, by tile key. */
  private sentGen = -1
  private sentKeys: ReadonlyMap<number, string> = new Map()

  constructor(
    private readonly line: ReplicaLine,
    private readonly session: SessionView,
    private readonly options: ReplicaViewerOptions
  ) {}

  start(): void {
    if (this.closed || this.unsubscribe) return
    this.enqueue(this.session.replay(this.encoding))
    this.unsubscribe = this.session.subscribe((message) => this.live(message), this.encoding)
  }

  /** One message from the phone, already parsed from JSON. */
  handle(raw: unknown): void {
    if (this.closed) return
    const message = readReplicaUp(raw)
    if (message === null) return
    if (message.t === 'rresync') return this.restart()
    if (message.gen !== this.session.gen) return
    // Drawing is not steering: an agent holding the card does not stop the phone's tiles.
    if (message.t === 'rnative') return this.native(message.gen)
    // While an agent holds the card nothing from the phone moves or presses it.
    if (!this.options.maySteer()) return
    if (message.t === 'rintent') return this.act(message)
    this.steer(clampScroll(message))
  }

  /** Has this phone a copy of `gen` drawn to paint tiles on? An old phone, which never says, is taken as yes. */
  drawn(gen: number): boolean {
    return this.options.tellsNative !== true || this.nativeGen === gen
  }

  /** The newest picture of one node (replica-tiles.ts), for the gen on screen. */
  tile(tile: ReplicaTile): void {
    if (this.closed || tile.gen !== this.session.gen || !this.drawn(tile.gen)) return
    this.heldTiles = new Map(this.heldTiles).set(tile.id, tile)
    if (this.queue.length === 0 && !this.waiting) this.pump()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.heldTiles = new Map()
    this.unsubscribe?.()
    this.unsubscribe = null
    this.cancelScroll?.()
    this.cancelScroll = null
    this.heldScroll = null
    this.queue = []
  }

  private live(message: ReplicaDown): void {
    if (this.closed) return
    if (message.t === 'rmut' && this.queue.length > 0) {
      this.behind += 1
      if (this.behind > REPLICA_QUEUE_MAX) return this.restart()
    }
    this.enqueue([message])
  }

  private native(gen: number): void {
    if (this.nativeGen === gen) return
    this.nativeGen = gen
    this.options.onNative?.()
  }

  /** Action ids already done for this gen: a repeated intent (a resend) must not be done twice. */
  private readonly done = new Set<number>()

  private act(intent: ReplicaIntent): void {
    if (this.options.act === undefined || this.done.has(intent.aid)) return
    this.done.add(intent.aid)
    if (this.done.size > REPLICA_AID_MEMORY) this.done.delete(this.done.values().next().value as number)
    try {
      this.options.act(intent)
    } catch {
      // A page that refuses one intent keeps its replica: the next one may land.
    }
  }

  private restart(): void {
    this.done.clear()
    this.queue = []
    this.behind = 0
    this.enqueue(this.session.replay(this.encoding))
  }

  private get encoding(): ReplicaEncoding {
    return this.options.encoding ?? 'plain'
  }

  private enqueue(messages: readonly ReplicaDown[]): void {
    this.queue = [...this.queue, ...messages]
    this.pump()
  }

  private pump(): void {
    const queue = this.queue
    let sent = 0
    while (!this.closed && sent < queue.length && this.line.ready()) {
      this.line.send(JSON.stringify(queue[sent]))
      sent += 1
    }
    // A send can close the viewer (a dead socket) or restart it: only what this pass took leaves the queue.
    if (this.queue === queue) this.queue = queue.slice(sent)
    if (this.queue.length === 0) this.behind = 0
    if (this.queue.length === 0) this.sendTiles()
    if (this.closed || (this.queue.length === 0 && this.heldTiles.size === 0) || this.waiting) return
    this.waiting = true
    this.line.onceReady(() => {
      this.waiting = false
      this.pump()
    })
  }

  /** The waiting tiles of the current gen, while the line takes them; the rest wait for the next drain. */
  private sendTiles(): void {
    for (const [id, tile] of this.heldTiles) {
      if (this.closed || !this.line.ready()) return
      this.heldTiles = new Map([...this.heldTiles].filter(([key]) => key !== id))
      if (tile.gen === this.session.gen && this.fresh(tile)) this.line.send(JSON.stringify(tile))
    }
  }

  /** Is this picture new to this phone? If so it is remembered as sent. */
  private fresh(tile: ReplicaTile): boolean {
    if (tile.gen !== this.sentGen) {
      this.sentGen = tile.gen
      this.sentKeys = new Map()
    }
    const key = tileKey(tile)
    if (this.sentKeys.get(tile.id) === key) return false
    this.sentKeys = new Map(this.sentKeys).set(tile.id, key)
    return true
  }

  private steer(intent: { id: number; x: number; y: number }): void {
    const now = (this.options.now ?? Date.now)()
    const wait = this.lastScrollAt + REPLICA_SCROLL_MS - now
    if (wait <= 0 && this.cancelScroll === null) return this.apply(intent, now)
    this.heldScroll = intent
    if (this.cancelScroll !== null) return
    this.cancelScroll = (this.options.schedule ?? defaultSchedule)(() => {
      this.cancelScroll = null
      const held = this.heldScroll
      this.heldScroll = null
      if (held && !this.closed && this.options.maySteer()) this.apply(held, (this.options.now ?? Date.now)())
    }, Math.max(0, wait))
  }

  private apply(intent: { id: number; x: number; y: number }, now: number): void {
    this.lastScrollAt = now
    this.options.scroll(intent.id, intent.x, intent.y)
  }
}
