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
      ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs })
    })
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
        return true
      }
      await tap.stop()
    }
    return false
  }

  /** The card shows another tab: its page is the one recorded now. */
  private async followTab(): Promise<void> {
    if (this.closed || this.viewers === 0) return
    await this.stopTap()
    await this.ensureTap()
  }

  private async stopTap(): Promise<void> {
    this.epoch += 1
    const tap = this.tap
    this.tap = null
    if (tap) await tap.stop().catch((error: unknown) => console.error('Taking the page replica recorder out failed:', error))
  }
}
