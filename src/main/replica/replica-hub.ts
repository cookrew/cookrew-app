import { randomBytes } from 'node:crypto'
import type { ReplicaIntent, ReplicaTile } from '../../shared/replica-wire'
import { acquirePageBodies } from '../layout/page-bodies'
import type { Fetched, ReplicaFetcher } from './replica-fetch'
import { createReplicaIntents, type ReplicaIntents } from './replica-intents'
import { createPageLane } from './replica-lane'
import { ReplicaResources } from './replica-resources'
import { ReplicaSession } from './replica-session'
import { startReplicaTap, type ReplicaCdp, type ReplicaTap } from './replica-tap'
import { startTilePump, type TilePump, type TilePumpOptions } from './replica-tiles'

/**
 * ONE RECORDER PER CARD, HOWEVER MANY PHONES WATCH IT.
 *
 * The first viewer puts the recorder into the card's active page
 * (replica-tap.ts); every viewer reads the same session (replica-session.ts).
 * When the card shows another tab, the old page's recorder comes out and the
 * new page's goes in: its hello is the next gen, so phones start over from it.
 * The last viewer leaving takes the recorder out after REPLICA_LINGER_MS, so a
 * phone that redials (a network change, a card flipped past and back) finds it
 * still running instead of paying for a new snapshot.
 *
 * A phone's intents (replica-intents.ts) go to the running recorder's page, and
 * only once that recorder has said hello: until then the session's gen is the
 * previous page's, and a node id from it means nothing (or something else) in
 * the page the card shows now.
 *
 * A ref's bytes (replica-resources.ts) come from the same page: a fetcher
 * (replica-fetch.ts) goes in with each recorder and out with it, so a ref is
 * read by the Chrome page that recorded it, or not at all. The refs are salted
 * with a random value per hub: one card's refs open nothing on another, and a
 * ref cannot be matched against a guessed URL.
 *
 * The pixels a replica cannot copy (replica-tiles.ts) come from the same page:
 * a tile pump runs beside the recorder while at least one viewer watches, for
 * the recorder's own gens that have a copy to paint on (`session.live`) AND
 * that some viewer has drawn (`onTile`'s `drawn`, replica-viewer.ts: until a
 * phone has its copy up, no screenshot competes with its snapshot), and stops
 * the moment the last viewer leaves, not after the linger: a screenshot nobody
 * sees is not taken. A viewer arriving, or drawing its copy (`refreshTiles`),
 * has every tile sent again. The tiles' density is the viewer's own ratio as
 * the card's viewport knows it (`viewportState.scale`, the scale the viewport's
 * owner was granted; 1 when none): the replica line carries no ratio of its
 * own.
 * Captures and a phone's intents share one lane (replica-lane.ts): a
 * screenshot taken during trusted input into another site's frame loses that
 * input, so no capture is taken while an intent is pressing the page.
 *
 * LOW DATA is per viewer, but the pump is per card. A viewer that asked for it
 * (`data=low`) is counted while it watches; the pump runs the low plan only
 * while EVERY viewer asked low (allLow). One viewer asking for today's plan
 * keeps today's plan for the whole card, so a phone that said nothing is never
 * throttled by another phone's choice.
 */

export const REPLICA_LINGER_MS = 15_000
const START_ATTEMPTS = 3

/** What a card instance offers the replica (headless-chrome.ts). Absent: this card has no page to record. */
export interface ReplicaSource {
  replicaTarget?(): ReplicaCdp | null
  onActiveTab?(listener: () => void): () => void
  /** The card's viewport (browser-viewport.ts): `scale` is its viewer's device pixel ratio, absent for 1. */
  readonly viewportState?: { readonly scale?: number }
}

interface TileListener {
  readonly hear: (tile: ReplicaTile) => void
  /** Has this viewer a copy of the gen drawn to paint on? */
  readonly drawn: (gen: number) => boolean
}

export interface ReplicaHubOptions {
  readonly startTap?: (cdp: ReplicaCdp, onPayload: (payload: string) => void) => Promise<ReplicaTap>
  readonly startFetcher?: (cdp: ReplicaCdp) => Promise<ReplicaFetcher>
  readonly resourceCacheBytes?: number
  readonly lingerMs?: number
  readonly flushMs?: number
  readonly schedule?: (run: () => void, ms: number) => () => void
  readonly startTiles?: (options: TilePumpOptions) => TilePump
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ReplicaHub {
  readonly session: ReplicaSession
  private viewers = 0
  /** How many of `viewers` asked for the low-data tile plan. */
  private lowViewers = 0
  private tap: ReplicaTap | null = null
  private fetcher: ReplicaFetcher | null = null
  private readonly resources: ReplicaResources
  private intents: ReplicaIntents | null = null
  private tiles: TilePump | null = null
  /** The running recorder's tile pump settings: a pump starts from these whenever viewers come. */
  private tileSource: Omit<TilePumpOptions, 'send' | 'schedule'> | null = null
  private readonly tileListeners = new Set<TileListener>()
  /** The card page's hands (intents) and eyes (tile captures), never at once. */
  private readonly lane = createPageLane()
  private starting: Promise<boolean> | null = null
  /** The last stop, and the queue of them: a start waits for it, so the epoch never moves under a new recorder. */
  private stopping: Promise<void> = Promise.resolve()
  /** Which recorder may still speak: a replaced one's late payloads are dropped. */
  private epoch = 0
  private cancelLinger: (() => void) | null = null
  private unwatchTabs: (() => void) | null = null
  private closed = false

  constructor(
    private readonly source: ReplicaSource,
    private readonly options: ReplicaHubOptions = {}
  ) {
    this.session = new ReplicaSession({
      checkpoint: () => void this.tap?.checkpoint().catch((error: unknown) => console.error('A page replica checkpoint failed:', error)),
      salt: randomBytes(16).toString('hex'),
      ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs })
    })
    this.resources = new ReplicaResources({
      urlFor: (gen, ref) => this.session.urlFor(gen, ref),
      fetcher: () => this.fetcher,
      ...(options.resourceCacheBytes === undefined ? {} : { cacheBytes: options.resourceCacheBytes })
    })
  }

  /** The bytes a ref of `gen` stands for, read by the card page now recorded. */
  resource(gen: number, ref: string): Promise<Fetched> {
    return this.resources.get(gen, ref)
  }

  /**
   * A viewer arrives; `dataLow` is what its socket asked for (replica-wire.ts ·
   * replicaDataAsked). False: this card cannot be recorded (no page, or the
   * recorder would not go in).
   */
  async enter(dataLow = false): Promise<boolean> {
    if (this.closed) return false
    this.viewers += 1
    if (dataLow) this.lowViewers += 1
    this.cancelLinger?.()
    this.cancelLinger = null
    // A stop still running (the linger of the viewer before, inline at 0 ms) would move the epoch under the
    // recorder that is about to start: every intent would then be stale (replica-intents.ts · current). Wait it out.
    await this.stopping
    const running = await this.ensureTap()
    if (!running) {
      this.leave(dataLow)
      return false
    }
    this.tiles?.refresh()
    this.startTiles()
    return true
  }

  /**
   * Hear every tile the card's pump makes; the answer stops listening. `drawn`
   * says whether this viewer has the gen's copy drawn: the pump runs for a gen
   * only while one listener has. Absent: always (a viewer that never says).
   */
  onTile(listener: (tile: ReplicaTile) => void, drawn: (gen: number) => boolean = () => true): () => void {
    const entry: TileListener = { hear: listener, drawn }
    this.tileListeners.add(entry)
    return () => void this.tileListeners.delete(entry)
  }

  /** A viewer has just drawn its copy: the pump sends every tile again on its next round. */
  refreshTiles(): void {
    this.tiles?.refresh()
  }

  /** A viewer leaves (`dataLow` must match what it entered with); the last one starts the linger. */
  leave(dataLow = false): void {
    if (this.viewers === 0) return
    this.viewers -= 1
    if (dataLow && this.lowViewers > 0) this.lowViewers -= 1
    if (this.viewers === 0) this.stopTiles()
    if (this.viewers > 0 || this.closed || this.cancelLinger) return
    this.cancelLinger = (this.options.schedule ?? defaultSchedule)(() => {
      this.cancelLinger = null
      if (this.viewers === 0) void this.queueStop()
    }, this.options.lingerMs ?? REPLICA_LINGER_MS)
  }

  /** Do a phone's intent on the recorded page; `allowed` is asked again at each step (an agent may take the card). */
  act(intent: ReplicaIntent, allowed: () => boolean = () => true): void {
    const intents = this.intents
    if (!intents) return
    void this.lane.input(() => intents.act(intent, allowed)).catch((error: unknown) => console.error('A page replica intent failed:', error))
  }

  scroll(id: number, x: number, y: number): void {
    void this.tap?.scroll(id, x, y).catch((error: unknown) => console.error('A page replica scroll failed:', error))
  }

  async close(): Promise<void> {
    this.closed = true
    this.cancelLinger?.()
    this.cancelLinger = null
    this.unwatchTabs?.()
    this.unwatchTabs = null
    await this.queueStop()
  }

  /** Stops one after another (a linger and a close may both want one), so none runs beside a start. */
  private queueStop(): Promise<void> {
    const next = this.stopping.then(() => this.stopTap())
    this.stopping = next.catch(() => undefined)
    return next
  }

  private ensureTap(): Promise<boolean> {
    if (this.tap) return Promise.resolve(true)
    if (!this.starting) {
      this.starting = this.startTap().finally(() => {
        this.starting = null
      })
    }
    return this.starting
  }

  private async startTap(): Promise<boolean> {
    if (!this.unwatchTabs && this.source.onActiveTab) this.unwatchTabs = this.source.onActiveTab(() => void this.followTab())
    // The tab can change while the recorder goes in: then it goes again, into the page now active.
    for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
      const cdp = this.source.replicaTarget?.() ?? null
      if (cdp === null) return false
      const epoch = (this.epoch += 1)
      // Read before the recorder goes in: on a loaded page it says hello before the tap is handed back.
      const before = this.session.gen
      let tap: ReplicaTap
      try {
        tap = await (this.options.startTap ?? startReplicaTap)(cdp, (payload) => {
          if (epoch === this.epoch) this.session.accept(payload)
        })
      } catch (error) {
        console.error('The page replica recorder could not go into the card page:', error)
        return false
      }
      if (this.closed || this.viewers === 0) {
        await tap.stop()
        return false
      }
      if (epoch === this.epoch) {
        this.tap = tap
        this.intents = this.intentsFor(tap, epoch, before)
        this.tileSource = this.tilesFor(tap, epoch, before)
        this.startTiles()
        await this.startFetcher(cdp, epoch)
        return true
      }
      await tap.stop()
    }
    return false
  }

  /**
   * This recorder's page takes intents for the gens it starts: none before its
   * first hello, none once replaced. `before` is the session's gen when it was
   * started; only this recorder's payloads are taken since (the epoch), so any
   * later gen is its own.
   */
  private intentsFor(tap: ReplicaTap, epoch: number, before: number): ReplicaIntents {
    return createReplicaIntents(tap, {
      current: () => (epoch === this.epoch && this.session.gen > before ? this.session.gen : null),
      masked: (id) => this.session.masked(id)
    })
  }

  /** The pump's view of this recorder's page: tiles only for its own gens that have a copy to paint on, drawn by a viewer. */
  private tilesFor(tap: ReplicaTap, epoch: number, before: number): Omit<TilePumpOptions, 'send' | 'schedule'> {
    return {
      page: {
        rois: () => tap.control('rois', []),
        capture: async (clip, quality) => (await this.lane.capture(() => tap.capture(clip, quality))) ?? null
      },
      gen: () => {
        const gen = this.session.gen
        return epoch === this.epoch && gen > before && this.session.live && this.drawnByAnyone(gen) ? gen : null
      },
      density: () => this.source.viewportState?.scale ?? 1
    }
  }

  private drawnByAnyone(gen: number): boolean {
    for (const listener of this.tileListeners) if (listener.drawn(gen)) return true
    return false
  }

  /**
   * The stricter tile plan runs only while EVERY viewer asked low. One viewer
   * that asked for today's plan (or said nothing: an old phone) keeps it for
   * the whole card, so no phone is throttled by another's choice.
   */
  private allLow(): boolean {
    return this.viewers > 0 && this.lowViewers === this.viewers
  }

  /** A pump for the running recorder, once, while someone watches. */
  private startTiles(): void {
    if (this.tiles || !this.tileSource || this.viewers === 0 || this.closed) return
    this.tiles = (this.options.startTiles ?? startTilePump)({
      ...this.tileSource,
      low: () => this.allLow(),
      send: (tile) => {
        for (const listener of [...this.tileListeners]) listener.hear(tile)
      },
      ...(this.options.schedule ? { schedule: this.options.schedule } : {})
    })
  }

  private stopTiles(): void {
    this.tiles?.stop()
    this.tiles = null
  }

  /** The card shows another tab: its page is the one recorded now. */
  private async followTab(): Promise<void> {
    if (this.closed || this.viewers === 0) return
    await this.queueStop()
    await this.ensureTap()
  }

  /** The page's fetcher, beside its recorder; without one the replica runs and its refs give nothing. */
  private async startFetcher(cdp: ReplicaCdp, epoch: number): Promise<void> {
    let fetcher: ReplicaFetcher
    try {
      // The page's shared fetcher (layout/page-bodies.ts): stopping this one never disables the domain under another.
      fetcher = await (this.options.startFetcher ?? acquirePageBodies)(cdp)
    } catch (error) {
      console.error('The page replica cannot read the card page’s resources:', error)
      return
    }
    // Replaced while it started: it belongs to a page no longer recorded.
    if (epoch !== this.epoch) return void (await fetcher.stop())
    this.fetcher = fetcher
  }

  private async stopTap(): Promise<void> {
    this.epoch += 1
    const tap = this.tap
    const fetcher = this.fetcher
    this.tap = null
    this.fetcher = null
    this.intents = null
    this.tileSource = null
    this.stopTiles()
    this.resources.clear()
    if (tap) await tap.stop().catch((error: unknown) => console.error('Taking the page replica recorder out failed:', error))
    if (fetcher) await fetcher.stop().catch((error: unknown) => console.error('Taking the page replica fetcher out failed:', error))
  }
}
