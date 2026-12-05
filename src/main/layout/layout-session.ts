/**
 * ONE PHONE'S LAYOUT STREAM OF ONE CARD (shared/layout-wire.ts says what
 * travels; replica/replica-route.ts lets it in).
 *
 *   start    hooks into the card's active page (layout-page.ts), starts the
 *            strict resource fetcher, joins the card's viewport viewers, says
 *            `lhello`, and captures;
 *   capture  pushed by the page's watcher, at most one at a time and
 *            LAYOUT_MIN_GAP_MS apart, never while the socket is backed up,
 *            and always after every input command sent so far was answered
 *            (so `echo` is true of the picture);
 *   input    the phone's messages, strictly read, on one ordered chain
 *            (layout-input.ts replays them at their own timing);
 *   ROI      frames, canvases and videos as H.264 (layout-roi.ts);
 *   viewport the phone's size and ratio are claimed for the card (`lhi`), so
 *            the Mac lays the page out for the phone; a claim the card refuses
 *            (an agent holds it) leaves the Mac's size, which the list carries.
 *
 * A new top document is the next gen: a new secret book, new tables, new
 * image ids. Another tab made active is taken as a new gen in the new page.
 * A seal (payment, overflow), a page that cannot be hooked, or repeated
 * capture failures: `lpicture`, and the socket closes; the phone shows the
 * picture. Nothing here throws into the daemon: every failure ends in a seal.
 */
import { capViewportScale, sanitizeViewportMessage, type ViewportMetrics } from '../../shared/cast-viewport'
import type { LayoutDown, LayoutPictureReason } from '../../shared/layout-wire'
import { readLayoutUp } from '../../shared/layout-wire'
import type { BrowserViewportState } from '../browser-viewport'
import type { CastEncoderHost } from '../cast-encoder'
import type { ReplicaFetcher } from '../replica/replica-fetch'
import { acquirePageBodies } from './page-bodies'
import type { ReplicaCdp } from '../replica/replica-tap'
import { LayoutDocument, type CaptureViewport } from './layout-capture'
import { LAYOUT_STYLES } from './layout-css'
import { captureSnapshot } from './layout-captures'
import { LayoutImages } from './layout-images'
import { LayoutInput } from './layout-input'
import { startLayoutPage, type LayoutPageHooks, type WatchSignal } from './layout-page'
import { LayoutRoi, type RoiFrameMeta, type RoiRegion } from './layout-roi'

export const LAYOUT_MIN_GAP_MS = 16
/** A capture that took longer than this is not repeated sooner than it took (a heavy page cannot own the loop). */
export const LAYOUT_CAPTURE_SLACK = 1.25
/** A whole list is at most this often per session: a phone asking for one every 10 ms costs 12 MB in 3 s. */
export const LAYOUT_LIST_MIN_MS = 1000

/** How long a whole list asked for now must wait: the end of the minimum spacing. */
export const listWaitMs = (lastListAt: number, now: number): number => Math.max(0, lastListAt + LAYOUT_LIST_MIN_MS - now)
/** Captures that fail in a row before the card is the picture. */
const FAILURES_MAX = 3

/** What a card offers the layout stream (headless-chrome.ts). */
export interface LayoutCard {
  replicaTarget?(): ReplicaCdp | null
  onActiveTab?(listener: () => void): () => void
  readonly viewportState: BrowserViewportState
  readonly scaleCeiling?: number
  readonly frameListeners: Set<(jpegBase64: string, meta: RoiFrameMeta) => void>
  preferSourceQuality?(viewerId: string, quality: number | null): void
  /** The card's viewport changed (its owner, size, ratio, or a transition ended); the answer stops listening. */
  onViewportState?(listener: (state: BrowserViewportState) => void): () => void
  registerViewportViewer(id: string): void
  claimViewport(id: string, metrics: ViewportMetrics): boolean
  unregisterViewportViewer(id: string): void
}

export interface LayoutLine {
  send(text: string): void
  /** Bytes waiting on the socket. */
  backlog(): number
  onceDrained(callback: () => void): void
  /** The socket is to close (after a picture). */
  close(): void
}

export interface LayoutSessionOptions {
  readonly card: LayoutCard
  readonly line: LayoutLine
  readonly viewerId: string
  readonly gzip: boolean
  readonly encoder?: CastEncoderHost
  /** May this viewer drive the card now (no agent holds it, the viewer may steer)? */
  readonly mayDrive: () => boolean
  readonly drainThreshold?: number
  readonly startFetcher?: (cdp: ReplicaCdp) => Promise<ReplicaFetcher>
}

export class LayoutSession {
  private cdp: ReplicaCdp | null = null
  private page: LayoutPageHooks | null = null
  private fetcher: ReplicaFetcher | null = null
  private doc: LayoutDocument | null = null
  private readonly images: LayoutImages
  private readonly input: LayoutInput
  private readonly roi: LayoutRoi
  private gen = 0
  private dirty = false
  private inflight = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastAt = 0
  /** How long the last capture took (snapshot, convert, diff): the next one waits at least that long. */
  private lastCost = 0
  /** When this session last sent a whole list (Date.now()). */
  private lastListAt = 0
  private listWait: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private turned: Promise<void> = Promise.resolve()
  private chain: Promise<void> = Promise.resolve()
  private unwatchTab: (() => void) | null = null
  private unwatchViewport: (() => void) | null = null
  private ended = false

  constructor(private readonly options: LayoutSessionOptions) {
    this.images = new LayoutImages({ fetcher: () => this.fetcher, onReady: () => this.schedule() })
    this.input = new LayoutInput({
      send: (method, params) => (this.cdp ? this.cdp.send(method, params) : Promise.reject(new Error('no page'))),
      scrollTo: (y) => this.scrollTo(y),
      allowed: () => options.mayDrive(),
      onRefused: () => this.post({ t: 'lhint', hint: 'readonly' }),
      // A finger from the document before this one lands on nothing.
      gen: () => this.gen
    })
    this.roi = new LayoutRoi({
      ...(options.encoder ? { encoder: options.encoder } : {}),
      frames: (listener) => {
        options.card.frameListeners.add(listener)
        return () => void options.card.frameListeners.delete(listener)
      },
      preferQuality: (quality) => options.card.preferSourceQuality?.(options.viewerId, quality),
      gen: () => this.gen,
      send: (video) => this.post(video)
    })
  }

  async start(): Promise<void> {
    this.options.card.registerViewportViewer(this.options.viewerId)
    this.unwatchTab = this.options.card.onActiveTab?.(() => void this.retarget()) ?? null
    // A viewport change is captured when it lands, whether or not the page says "resize" (the list carries the size).
    this.unwatchViewport =
      this.options.card.onViewportState?.((state) => {
        if (!state.transitioning) this.schedule()
      }) ?? null
    if (!(await this.attach())) return this.picture('page')
    const viewport = this.viewport()
    this.post({ t: 'lhello', v: 1, gen: this.gen, vw: Math.round(viewport.width), vh: Math.round(viewport.height), video: this.options.encoder !== undefined })
    this.schedule()
  }

  /** One message from the phone, as parsed JSON. */
  handle(raw: unknown): void {
    const message = readLayoutUp(raw)
    if (message === null || this.ended) return
    this.chain = this.chain
      .then(async () => {
        if (this.ended) return
        switch (message.t) {
          case 'lhi':
            return this.claim(message.vw, message.vh, message.dpr)
          case 'lnear':
            return this.roi.near(message.on)
          case 'lkeyframe':
            return this.roi.key(message.id)
          case 'lresync': {
            if (message.gen !== this.gen) return
            // At most one whole list a second: a flood of resyncs waits for the same one.
            const wait = listWaitMs(this.lastListAt, Date.now())
            if (wait > 0) {
              this.listWait ??= setTimeout(() => {
                this.listWait = null
                this.doc?.resync()
                this.schedule()
              }, wait)
              return
            }
            this.doc?.resync()
            return this.schedule()
          }
          default:
            return this.input.handle(message)
        }
      })
      .catch((error: unknown) => console.error('A layout stream message failed:', error))
  }

  close(): void {
    if (this.ended) return
    this.ended = true
    if (this.timer) clearTimeout(this.timer)
    if (this.listWait) clearTimeout(this.listWait)
    this.unwatchTab?.()
    this.unwatchViewport?.()
    void this.detach()
    this.options.card.unregisterViewportViewer(this.options.viewerId)
  }

  private viewport(): CaptureViewport {
    const state = this.options.card.viewportState
    return { width: state.width, height: state.height, scale: state.scale ?? 1 }
  }

  private claim(vw: number, vh: number, dpr: number): void {
    // The live view's own reader (bounds, aspect, scale steps), fed in its wire form.
    const asked = sanitizeViewportMessage({ t: 'viewport-claim', width: vw, height: vh, mobile: true, scale: dpr })
    if (!asked || asked.type !== 'claim') return
    const metrics = capViewportScale(asked.metrics, this.options.card.scaleCeiling ?? 1)
    this.options.card.claimViewport(this.options.viewerId, metrics)
    this.schedule()
  }

  private async attach(): Promise<boolean> {
    const cdp = this.options.card.replicaTarget?.() ?? null
    if (cdp === null) return false
    this.gen += 1
    this.images.reset()
    this.doc = new LayoutDocument(this.gen, this.images, this.options.gzip)
    try {
      this.page = await startLayoutPage(cdp, {
        onSignal: (signal) => this.onSignal(signal),
        onNavigated: () => this.newDocument()
      })
    } catch (error) {
      console.error('The layout stream could not go into the card page; it is the picture:', error)
      return false
    }
    this.cdp = cdp
    try {
      // The card's shared fetcher (it has been watching since the page was attached), or one started now.
      this.fetcher = await acquirePageBodies(cdp, this.options.startFetcher)
    } catch (error) {
      console.error('The layout stream cannot read the card page’s images:', error)
    }
    if (this.ended) await this.detach()
    return !this.ended
  }

  private async detach(): Promise<void> {
    this.input.release()
    this.roi.update([], 0, { width: 0, height: 0 })
    if (this.ended) {
      this.input.stop()
      this.roi.stop()
    }
    const page = this.page
    const fetcher = this.fetcher
    this.page = null
    this.fetcher = null
    this.cdp = null
    await page?.stop().catch(() => undefined)
    await fetcher?.stop().catch(() => undefined)
  }

  /** The card shows another tab: the stream follows it as a new gen. */
  private async retarget(): Promise<void> {
    if (this.ended) return
    await this.detach()
    if (this.ended) return
    if (!(await this.attach())) return this.picture('page')
    const viewport = this.viewport()
    this.post({ t: 'lhello', v: 1, gen: this.gen, vw: Math.round(viewport.width), vh: Math.round(viewport.height), video: this.options.encoder !== undefined })
    this.schedule()
  }

  private newDocument(): void {
    if (this.ended) return
    this.gen += 1
    this.images.reset()
    this.doc = new LayoutDocument(this.gen, this.images, this.options.gzip)
    this.turned = Promise.resolve()
    this.schedule()
  }

  private onSignal(signal: WatchSignal): void {
    if (signal === 'p') {
      this.doc?.book.markPayment()
      return this.picture('payment')
    }
    if (signal === 'f1' || signal === 'f0') this.post({ t: 'lfocus', editable: signal === 'f1' })
    if (signal === 's') {
      const doc = this.doc
      const page = this.page
      // Read back before the next capture (the capture awaits it); a field that cannot be read seals the document.
      this.turned = this.turned.then(async () => {
        if (!doc || !page) return
        try {
          doc.book.stick(await page.takeTurned())
        } catch (error) {
          console.error('A field that stopped being secret could not be read; the card is the picture:', error)
          doc.sealWith('broken')
        }
      })
    }
    this.schedule()
  }

  private scrollTo(y: number): Promise<number> {
    return this.page ? this.page.scrollTo(y) : Promise.resolve(y)
  }

  private schedule(): void {
    this.dirty = true
    if (this.ended || this.inflight || this.timer) return
    const gap = Math.max(LAYOUT_MIN_GAP_MS, Math.ceil(this.lastCost * LAYOUT_CAPTURE_SLACK))
    this.timer = setTimeout(() => void this.run(), Math.max(0, this.lastAt + gap - Date.now()))
  }

  private async run(): Promise<void> {
    this.timer = null
    if (!this.dirty || this.ended) return
    if (this.options.line.backlog() > (this.options.drainThreshold ?? 256 * 1024)) {
      // The phone's line is behind: the next capture waits for it, and is newer when it goes.
      this.inflight = true
      this.options.line.onceDrained(() => {
        this.inflight = false
        this.schedule()
      })
      return
    }
    this.dirty = false
    this.inflight = true
    const started = Date.now()
    try {
      await this.capture()
      this.failures = 0
    } catch (error) {
      this.failures += 1
      if (this.failures >= FAILURES_MAX) {
        console.error('The layout stream failed to capture the card page; it is the picture:', error)
        this.picture('broken')
      } else this.dirty = true
    } finally {
      this.lastCost = Date.now() - started
      this.inflight = false
      this.lastAt = Date.now()
      if (this.dirty) this.schedule()
    }
  }

  private async capture(): Promise<void> {
    const cdp = this.cdp
    const doc = this.doc
    if (!cdp || !doc) return
    await this.turned
    await this.input.settled()
    const echo = this.input.echo
    const viewport = this.viewport()
    // One capture per card, shared by every phone watching it (layout-captures.ts).
    const raw = await captureSnapshot(cdp, LAYOUT_STYLES)
    // The page moved on to another document (or tab) while this was taken: it is nobody's now.
    if (this.doc !== doc || this.ended) return
    const outcome = doc.take(raw, echo, viewport)
    if (outcome.kind === 'sealed') return this.picture(outcome.reason)
    if (outcome.kind === 'messages') {
      for (const message of outcome.messages) {
        if (message.t === 'lupd' && message.kind === 'list') this.lastListAt = Date.now()
        this.post(message)
      }
    }
    const list = outcome.list
    if (list) {
      this.input.setScrollY(list.sy)
      // Frames, canvases and video first in the encoder budget; then images with no bytes to have, from the card's
      // screen. An image still on its way ('imgwait') is only a placeholder: its bytes are coming.
      const regions: RoiRegion[] = []
      const images: RoiRegion[] = []
      for (const entry of list.e) {
        if (entry.g === 1) continue
        for (const op of entry.o) {
          if (op[0] !== 9 || op[5] === 'imgwait') continue
          const region: RoiRegion = { id: entry.n, rect: [op[1] as number, op[2] as number, op[3] as number, op[4] as number] }
          if (op[5] === 'img') images.push(region)
          else regions.push(region)
        }
      }
      regions.push(...images)
      this.roi.update(regions, list.sy, { width: list.vw, height: list.vh })
    }
  }

  private post(message: LayoutDown): void {
    if (!this.ended) this.options.line.send(JSON.stringify(message))
  }

  private picture(reason: LayoutPictureReason): void {
    if (this.ended) return
    this.post({ t: 'lpicture', reason })
    this.close()
    this.options.line.close()
  }
}
