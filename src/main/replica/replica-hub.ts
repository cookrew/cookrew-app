import { randomBytes } from 'node:crypto'
import type { ReplicaIntent } from '../../shared/replica-wire'
import { startReplicaFetcher, type Fetched, type ReplicaFetcher } from './replica-fetch'
import { createReplicaIntents, type ReplicaIntents } from './replica-intents'
import { ReplicaResources } from './replica-resources'
import { ReplicaSession } from './replica-session'
import { startReplicaTap, type ReplicaCdp, type ReplicaTap } from './replica-tap'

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
 */

export const REPLICA_LINGER_MS = 15_000
const START_ATTEMPTS = 3

/** What a card instance offers the replica (headless-chrome.ts). Absent: this card has no page to record. */
export interface ReplicaSource {
  replicaTarget?(): ReplicaCdp | null
  onActiveTab?(listener: () => void): () => void
}

export interface ReplicaHubOptions {
  readonly startTap?: (cdp: ReplicaCdp, onPayload: (payload: string) => void) => Promise<ReplicaTap>
  readonly startFetcher?: (cdp: ReplicaCdp) => Promise<ReplicaFetcher>
  readonly resourceCacheBytes?: number
  readonly lingerMs?: number
  readonly flushMs?: number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ReplicaHub {
  readonly session: ReplicaSession
  private viewers = 0
  private tap: ReplicaTap | null = null
  private fetcher: ReplicaFetcher | null = null
  private readonly resources: ReplicaResources
  private intents: ReplicaIntents | null = null
  private starting: Promise<boolean> | null = null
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

  /** A viewer arrives. False: this card cannot be recorded (no page, or the recorder would not go in). */
  async enter(): Promise<boolean> {
    if (this.closed) return false
    this.viewers += 1
    this.cancelLinger?.()
    this.cancelLinger = null
    const running = await this.ensureTap()
    if (!running) this.leave()
    return running
  }

  /** A viewer leaves; the last one starts the linger. */
  leave(): void {
    if (this.viewers === 0) return
    this.viewers -= 1
    if (this.viewers > 0 || this.closed || this.cancelLinger) return
    this.cancelLinger = (this.options.schedule ?? defaultSchedule)(() => {
      this.cancelLinger = null
      if (this.viewers === 0) void this.stopTap()
    }, this.options.lingerMs ?? REPLICA_LINGER_MS)
  }

  /** Do a phone's intent on the recorded page; `allowed` is asked again at each step (an agent may take the card). */
  act(intent: ReplicaIntent, allowed: () => boolean = () => true): void {
    void this.intents?.act(intent, allowed).catch((error: unknown) => console.error('A page replica intent failed:', error))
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
    await this.stopTap()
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
      current: () => (epoch === this.epoch && this.session.gen > before ? this.session.gen : null)
    })
  }

  /** The card shows another tab: its page is the one recorded now. */
  private async followTab(): Promise<void> {
    if (this.closed || this.viewers === 0) return
    await this.stopTap()
    await this.ensureTap()
  }

  /** The page's fetcher, beside its recorder; without one the replica runs and its refs give nothing. */
  private async startFetcher(cdp: ReplicaCdp, epoch: number): Promise<void> {
    let fetcher: ReplicaFetcher
    try {
      fetcher = await (this.options.startFetcher ?? startReplicaFetcher)(cdp)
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
    this.resources.clear()
    if (tap) await tap.stop().catch((error: unknown) => console.error('Taking the page replica recorder out failed:', error))
    if (fetcher) await fetcher.stop().catch((error: unknown) => console.error('Taking the page replica fetcher out failed:', error))
  }
}
