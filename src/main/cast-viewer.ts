// One viewer of a node-owned browser, whatever carries it.
//
// The WebSocket (a phone, over the LAN or the relay) and the desktop's own
// MessagePort (browser-cast-ipc.ts) see and drive the SAME instance through
// this one class: viewport arbitration, per-frame input mapping, the closed
// input vocabulary (sanitizeInput), copies and device status. The transport
// is a ViewerSink and only decides how bytes leave and when the next frame
// may go.

import { randomUUID } from 'node:crypto'
import { sanitizeInput, sanitizePaste, type CdpInputCommand, type MapContext } from '../shared/cast-input'
import { fieldsInFrame, type FieldReport } from './page-fields'
import { capViewportScale, sanitizeViewportMessage, type ViewportMetrics } from '../shared/cast-viewport'
import { CAST_STATS_TYPE, sanitizeCastStats } from '../shared/cast-stats'
import { appendCastStats, type CastAsks, type CastStatsEntry } from './cast-stats-log'
import { castTuning } from './cast-tuning'
import { CAST_CODEC, VIDEO_ON_TYPE, isVideoKeyAsk, sanitizeCodecs, sanitizeVideoAck } from '../shared/cast-video'
import type { CastEncoderHost } from './cast-encoder'
import { VideoOut } from './cast-video-out'
import type { ViewerWho } from '../shared/remote-access'
import type { CardControl } from './card-control'
import type { UseStatus } from '../shared/use-signal'
import { jpegSize } from './jpeg-size'
import { copyArmed } from './page-copy'
import type { BrowserViewportState } from './browser-viewport'
import type { FrameMeta } from './headless-chrome'
import type { BrowserInstance } from './browser-instance'

/** What a frame carries besides its JPEG. */
export interface OutboundFrameMeta {
  deviceWidth?: number
  deviceHeight?: number
  displayScale: number
  pageScaleFactor: number
  /** Where the page is scrolled to in this picture, so a phone can lead its finger (scroll-lead.ts). */
  scrollY?: number
  mobile: boolean
  revision: number
}

export interface OutboundFrame {
  seq: number
  /** The JPEG as Chrome sent it. */
  base64: string
  /** The same JPEG decoded once and shared by every viewer of this frame. */
  bytes: Buffer
  /** Its pixel size, read from the JPEG once. */
  size?: { width: number; height: number }
  meta: OutboundFrameMeta
}

/** How one viewer's messages leave, and when it can take the next frame. */
export interface ViewerSink {
  /** Small JSON (ready, viewport state, status, copy, error): always sent, in order. */
  sendControl: (message: Record<string, unknown>) => void
  /** May a frame go now? False keeps only the latest and waits for onceReady. */
  frameReady: () => boolean
  sendFrame: (frame: OutboundFrame) => void
  /** Call back once when the next frame may go (a socket's drain, a returned credit). */
  onceReady: (callback: () => void) => void
  /** Tear the transport down; the viewer has already detached. */
  close: () => void
}

/**
 * Chrome's base64 → bytes, once per frame. Every viewer of an instance gets
 * the same string object in turn, so one remembered pair saves a decode per
 * extra viewer (and per jpegSize read).
 */
let lastBase64: string | null = null
let lastBytes: Buffer = Buffer.alloc(0)
function frameBytes(base64: string): Buffer {
  if (base64 !== lastBase64) {
    lastBase64 = base64
    lastBytes = Buffer.from(base64, 'base64')
  }
  return lastBytes
}

const PINCH = 'Input.synthesizePinchGesture'
const MAX_PINCH_STEP = 4
const MIN_PINCH_STEP = 0.25
/** A step takes ~70 ms; one that never answers (a tab switched mid-gesture) must not wedge every later pinch. */
export const PINCH_STEP_TIMEOUT_MS = 500
/** A paste whose page never answers lets the input behind it go after this long. */
export const PASTE_TIMEOUT_MS = 1000
/** Input held behind a paste: a burst of typing, never a backlog. */
const MAX_HELD_INPUT = 256

/** A viewer's live-view report is written down at most this often; the phone sends one every 5 s. */
export const STATS_MIN_INTERVAL_MS = 2000
/** The HTTP relay returns acknowledgements in batched POSTs; the RTC bridge does not. */
export const CAST_ACK_POST_MARKER = 'x-cookrew-cast-ack-post'

export interface CastViewerOptions {
  /** This viewer came through the relay (socket-bridge.ts marks the socket it dials): its scale is the relay's. */
  readonly relayed?: boolean
  /** Its chunks go through HTTP acknowledgement POSTs (socket-bridge.ts). */
  readonly ackPosts?: boolean
  /** Where its live-view reports go; the real log by default (cast-stats-log.ts). */
  readonly report?: (entry: CastStatsEntry) => void
  /** Where H.264 is encoded (cast-encoder.ts). Absent: every viewer gets JPEG. */
  readonly encoder?: CastEncoderHost
  /**
   * True for a card whose session lives only in the desktop browser (the person
   * is signing in to it there; desktop-session-cards.ts). A REMOTE viewer of such
   * a card is VIEW-ONLY: its input is dropped on the Mac until control is
   * positively granted (none yet — fail closed). Wired only on the remote cast
   * path (browser-cast.ts), never the Mac's own in-process viewer, so local Mac
   * input is untouched; absent for ordinary cards, which are unchanged.
   */
  readonly desktopSessionOnly?: (cardId: string) => boolean
  /**
   * Who may drive a desktop-session-only card (card-control.ts). A remote viewer
   * of such a card is view-only until THIS device takes control; input flows only
   * while it holds control, and stops on Stop, hand-back or expiry. Absent: no
   * card is drivable remotely while protected (fail closed).
   */
  readonly control?: CardControl
  /**
   * Where cast input requests and their fate go, for diagnosing "taps do nothing"
   * (cast-input-log.ts). Card id, viewer identity and a short reason only — never a
   * cookie value or a token. Absent in tests.
   */
  readonly log?: (line: string) => void
}

/** A rounded percentile of what was measured; 0 for nothing. */
function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return Math.round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))])
}

/** The largest picture an H.264 viewer is checked for: a 3x phone's whole screen. */
const VIDEO_CHECK_SIZE = { width: 1290, height: 2796 }

/** A viewer no credential named: it can watch what it was let in to, and it can never hold control. */
export const UNNAMED_VIEWER: ViewerWho = { key: 'unnamed', name: 'A paired device', here: false }

export class CastViewer {
  readonly id = randomUUID()
  private seq = 0
  private closed = false
  private latest: OutboundFrame | null = null
  private latestContext: MapContext | null = null
  private deliveredRevision: number | null = null
  private waitingForReady = false
  private instance: BrowserInstance | null = null
  private unsubscribeViewport: (() => void) | null = null
  private ctx: MapContext = { displayScale: 1, viewportWidth: 800, viewportHeight: 600 }
  private readonly frameContexts = new Map<number, { ctx: MapContext; revision: number }>()
  private observedPageScaleFactor = 1
  private hasObservedPageScaleFactor = false
  /** A pinch step is animated in Chrome (~70 ms): one at a time, the rest folded into the next. */
  private pinchBusy = false
  private pressed: { message: Record<string, unknown>; ctx: MapContext } | null = null
  private touching = false
  private pinchPending: CdpInputCommand | null = null
  /** Watching the page's text fields (page-fields.ts) — a phone asks, to raise its keyboard on a tap. */
  private unwatchFields: (() => void) | null = null
  /**
   * While a paste is on its way (a page paste event, then maybe typed text),
   * the input after it waits: a key typed right after ⌘V must land after
   * the pasted text, not before it.
   */
  private held: CdpInputCommand[] | null = null
  private readonly fieldsListener = (report: FieldReport): void => {
    if (this.deliveredRevision === null) return
    const inFrame = fieldsInFrame(report, this.ctx.displayScale)
    this.sink.sendControl({ t: 'fields', revision: this.deliveredRevision, ...inFrame })
  }
  private readonly frameListener = (data: string, meta: FrameMeta): void => this.pushFrame(data, meta)
  private readonly viewportListener = (state: BrowserViewportState): void => this.pushViewportState(state)
  /** A use's device state: a viewer shows "offline — <why>" over the last frame instead of a frozen screen. */
  private readonly statusListener = (status: UseStatus): void =>
    this.sink.sendControl({ t: 'status', ...(this.instance?.statusFor?.(status, this.who) ?? status) })
  /** Its leaving, as the desk asked to hear it. */
  private leave: (() => void) | null = null
  /** When this viewer's own input last reached the page: a copy right after it is theirs (page-copy.ts). */
  private lastInputAt: number | null = null
  /** What went to this viewer since its last report (cast-stats-log.ts · CastSent). */
  private sentFrames = 0
  private sentBytes = 0
  private sentSize: { width: number; height: number } = { width: 0, height: 0 }
  /** The viewport asks it made since its last report, and its last one (cast-stats-log.ts · CastAsks). */
  private askCounts = { offers: 0, claims: 0 }
  private lastAsk: ViewportMetrics | null = null
  private reportedAt = 0
  /** This viewer's pictures as H.264 (cast-video-out.ts); null while it gets JPEG. */
  private video: VideoOut | null = null
  private videoAsked = false
  /** The viewer said it decodes H.264, perhaps before Chrome was up to start it. */
  private wantsVideo = false
  /**
   * The page copied: this viewer's clipboard gets it only if this viewer just
   * acted on the page. A page copying on its own, or after another viewer's
   * click, writes nobody's clipboard here.
   */
  private readonly copyListener = (text: string): void => {
    // On a machine's screen this is the machine's clipboard, so only the viewer
    // actually driving hears it: a watcher's refused taps also set lastInputAt.
    if (this.instance?.mayDrive && !this.instance.mayDrive(this.who)) return
    if (copyArmed(this.lastInputAt, Date.now())) this.sink.sendControl({ t: 'copy', text })
  }

  constructor(
    private readonly sink: ViewerSink,
    private readonly onClosed: () => void,
    readonly browserId: string,
    private readonly who: ViewerWho = UNNAMED_VIEWER,
    private readonly options: CastViewerOptions = {}
  ) {}

  /**
   * A remote viewer's input to a desktop-session-only card is denied (view-only)
   * until control is positively granted. Phase 1 has no grant, so a protected
   * card is denied to every remote viewer. The Mac's own viewer (who.here) is
   * never denied, and the predicate is absent for ordinary cards and the local
   * in-process path, so they are untouched.
   */
  private remoteInputDeniedReason(): string | null {
    if (this.who.here) return null
    if (this.options.desktopSessionOnly?.(this.browserId) !== true) return null
    const control = this.options.control
    if (!control) return 'no control grant store on the Mac'
    // Fail closed: denied unless this very device positively holds control now.
    const why = control.diagnose(this.browserId, this.who)
    return why === '' ? null : why
  }

  /** One line to the cast input log: card, viewer, what, and the fate/reason. */
  private logInput(verb: string, detail: string): void {
    this.options.log?.(`card=${this.browserId} viewer=${this.who.key}(${this.who.name}) ${verb} ${detail}`)
  }

  /** Why this input cannot be mapped to the page now, or null when it can. */
  private mapMismatch(
    viewport: { transitioning: boolean; agentHeld: boolean; revision: number },
    revision: unknown,
    delivered: number | null,
    needsFrameContext: boolean,
    frameContext: { revision: number } | undefined
  ): string | null {
    if (viewport.transitioning) return 'viewport transitioning'
    if (viewport.agentHeld) return 'an agent holds the viewport'
    if (!Number.isInteger(revision)) return `revision not an integer (${String(revision)})`
    if (revision !== viewport.revision) return `revision ${String(revision)} != viewport ${viewport.revision}`
    if (revision !== delivered) return `revision ${String(revision)} != delivered frame ${String(delivered)} (no frame at this revision yet)`
    if (needsFrameContext && (!frameContext || frameContext.revision !== revision)) {
      return frameContext ? `frame context rev ${frameContext.revision} != revision ${String(revision)}` : `no frame context for frameSeq (the phone's frame is unknown here)`
    }
    return null
  }

  /** Tell this viewer who holds control of the card and whether it is them. */
  private sendControlState(): void {
    const holder = this.options.control?.holder(this.browserId) ?? null
    this.sink.sendControl({
      t: 'control',
      // Whether the card needs control at all: an ordinary card answers false so the
      // phone hides its panel; a desktop-session-only card answers true.
      protected: this.options.desktopSessionOnly?.(this.browserId) === true,
      holder: holder?.name ?? null,
      until: holder?.until ?? null,
      youHold: this.options.control?.holds(this.browserId, this.who) ?? false
    })
  }

  /**
   * The most device scale this viewer may have now: what the instance can
   * stream, held to the tuning for its line. Read again for every ask, so a
   * lowered tuning holds a viewer already watching too.
   */
  private allowedScale(): number {
    const tuning = castTuning()
    const ceiling = this.instance?.scaleCeiling ?? 1
    const relay = this.video ? tuning.relayVideoScaleMax : tuning.relayScaleMax
    return Math.min(ceiling, this.options.relayed ? relay : tuning.scaleMax)
  }

  /**
   * The phone can decode H.264: from the next picture on it gets chunks
   * (cast-video.ts), if this Mac can encode them and the tuning has not turned
   * them off. Anything short of that, and it keeps JPEG without being told.
   */
  private async startVideo(): Promise<void> {
    const encoder = this.options.encoder
    const tuning = castTuning()
    if (this.videoAsked || !encoder || !tuning.h264) return
    this.videoAsked = true
    const ok = await encoder.supported(CAST_CODEC, VIDEO_CHECK_SIZE.width, VIDEO_CHECK_SIZE.height)
    const instance = this.instance
    if (!ok || this.closed || !instance) return
    const relayed = this.options.relayed === true
    const session = encoder.open({
      codec: CAST_CODEC,
      bitrate: (relayed ? tuning.relayH264Kbps : tuning.h264Kbps) * 1000,
      framerate: relayed ? 10 : 30
    })
    // As many encoders as the Mac will run are open: this viewer keeps JPEG.
    if (!session) return
    this.video = new VideoOut({
      session,
      codec: CAST_CODEC,
      ackPosts: this.options.ackPosts === true,
      send: (message) => this.sink.sendControl(message),
      ready: () => this.sink.frameReady(),
      onceReady: (callback) => this.sink.onceReady(callback),
      delivered: (frame, context, bytes) => this.videoDelivered(frame, context, bytes),
      failed: (error) => this.stopVideo(error ?? 'the H.264 encoder failed')
    })
    // The encoder's input is the screencast: sharp enough that it is not the blur.
    instance.preferSourceQuality?.(this.id, tuning.h264SourceQuality)
    this.sink.sendControl({ t: VIDEO_ON_TYPE, codec: CAST_CODEC, scaleMax: this.allowedScale() })
  }

  private videoDelivered(frame: OutboundFrame, context: MapContext, bytes: number): void {
    this.sentFrames += 1
    this.sentBytes += bytes
    if (frame.size) this.sentSize = frame.size
    this.ctx = context
    this.deliveredRevision = frame.meta.revision
    this.rememberFrameContext(frame.seq, frame.meta.revision, context)
  }

  /** Back to JPEG, and the viewer told why (`why` absent: it is leaving, nobody to tell). */
  private stopVideo(why?: unknown): void {
    const video = this.video
    if (!video) return
    this.video = null
    video.close()
    this.instance?.preferSourceQuality?.(this.id, null)
    if (why === undefined) return
    console.error('The live view went back to JPEG:', why)
    if (!this.closed) this.sink.sendControl({ t: VIDEO_ON_TYPE, codec: null, scaleMax: this.allowedScale() })
  }

  get isClosed(): boolean {
    return this.closed
  }

  attach(instance: BrowserInstance): void {
    if (this.closed) return
    const refused = instance.refusalFor?.(this.who) ?? null
    if (refused) {
      // Said, then shut: a redial gets the same answer until the desk changes it.
      this.sink.sendControl({ t: 'status', ...refused })
      this.close()
      return
    }
    this.instance = instance
    this.leave = instance.enterViewer?.(this.id, this.who) ?? null
    instance.registerViewportViewer(this.id)
    this.unsubscribeViewport = instance.onViewportState(this.viewportListener)
    const viewport = instance.viewportState
    this.ctx = {
      displayScale: 1,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height
    }
    instance.frameListeners.add(this.frameListener)
    instance.statusListeners?.add(this.statusListener)
    instance.copyListeners?.add(this.copyListener)
    this.reportedAt = Date.now()
    this.sink.sendControl({
      t: 'ready',
      w: viewport.width,
      h: viewport.height,
      mobile: viewport.mobile,
      revision: viewport.revision,
      // How sharp this viewer may ask to be; every ask is held to it again on arrival.
      scaleMax: this.allowedScale()
    })
    this.pushViewportState(viewport)
    if (instance.status) this.statusListener(instance.status)
    if (this.wantsVideo) void this.startVideo()
    // A protected card opens view-only; tell the viewer who (if anyone) controls it.
    if (this.options.desktopSessionOnly?.(this.browserId) === true) this.sendControlState()
  }

  fail(message: string): void {
    if (this.closed) return
    this.sink.sendControl({ t: 'error', msg: message })
    this.close()
  }

  private pushFrame(base64: string, meta: FrameMeta): void {
    if (this.closed) return
    const viewport = this.instance?.viewportState
    const bytes = frameBytes(base64)
    const size = jpegSize(bytes)
    const deviceWidth = meta.deviceWidth ?? viewport?.width
    const deviceHeight = meta.deviceHeight ?? viewport?.height
    if (
      typeof meta.pageScaleFactor === 'number' &&
      Number.isFinite(meta.pageScaleFactor) &&
      meta.pageScaleFactor > 0
    ) {
      this.observedPageScaleFactor = meta.pageScaleFactor
      this.hasObservedPageScaleFactor = true
    } else if (this.hasObservedPageScaleFactor) {
      // Never pair a new frame with a scale inherited from an older frame.
      return
    }
    let frameContext = this.ctx
    if (deviceWidth && deviceHeight && size && deviceWidth > 0) {
      frameContext = {
        // Frame pixels cover the visual viewport. At pinch zoom, Chromium's
        // deviceWidth remains fixed while each page CSS px occupies
        // pageScaleFactor frame pixels.
        displayScale: (size.width / deviceWidth) * this.observedPageScaleFactor,
        viewportWidth: deviceWidth / this.observedPageScaleFactor,
        viewportHeight: deviceHeight / this.observedPageScaleFactor
      }
    }
    const revision = meta.revision ?? viewport?.revision ?? 1
    const frame: OutboundFrame = {
      seq: (this.seq += 1),
      base64,
      bytes,
      ...(size ? { size } : {}),
      meta: {
        deviceWidth,
        deviceHeight,
        displayScale: frameContext.displayScale,
        pageScaleFactor: this.observedPageScaleFactor,
        ...(typeof meta.scrollOffsetY === 'number' ? { scrollY: meta.scrollOffsetY } : {}),
        mobile: meta.mobile ?? viewport?.mobile ?? false,
        revision
      }
    }
    if (this.video) {
      // H.264: the picture waits, not the chunk (cast-video-out.ts). Until the
      // first chunk is out, JPEG goes on too, so the switch has no frozen picture.
      this.video.offer(frame, frameContext)
      if (this.video.flowing) {
        // A JPEG still waiting for the line must not follow the chunks out.
        this.latest = null
        this.latestContext = null
        return
      }
    }
    if (this.sink.frameReady()) {
      this.latest = null
      this.latestContext = null
      this.deliver(frame, frameContext)
    } else {
      // Keep the latest only: a viewer that is behind skips to now.
      this.latest = frame
      this.latestContext = frameContext
      this.armReady()
    }
  }

  private deliver(frame: OutboundFrame, context: MapContext): void {
    this.sink.sendFrame(frame)
    if (this.closed) return
    this.sentFrames += 1
    this.sentBytes += frame.bytes.length
    if (frame.size) this.sentSize = frame.size
    this.ctx = context
    this.deliveredRevision = frame.meta.revision
    this.rememberFrameContext(frame.seq, frame.meta.revision, context)
  }

  private armReady(): void {
    if (this.waitingForReady) return
    this.waitingForReady = true
    this.sink.onceReady(() => {
      this.waitingForReady = false
      const pending = this.latest
      const context = this.latestContext
      if (!pending || !context || this.closed) return
      this.latest = null
      this.latestContext = null
      this.deliver(pending, context)
    })
  }

  private rememberFrameContext(seq: number, revision: number, ctx: MapContext): void {
    this.frameContexts.set(seq, { ctx, revision })
    // By count, of frames Chrome made, not frames a phone saw: a page at 60 a second on
    // a line at 4 must still have the context of the frame on the phone's screen.
    while (this.frameContexts.size > FRAME_CONTEXTS) {
      const oldest = this.frameContexts.keys().next().value
      if (typeof oldest !== 'number') break
      this.frameContexts.delete(oldest)
    }
  }

  /** One message from the viewer, already parsed: a viewport intent or input. */
  handleMessage(raw: unknown): void {
    if (this.closed) return
    // Said as the line opens, which can be before Chrome is up: kept until attach.
    const codecs = sanitizeCodecs(raw)
    if (codecs) {
      this.wantsVideo = codecs.h264
      if (this.instance && this.wantsVideo) void this.startVideo()
      // A phone whose decoder gave up: back to JPEG, said so, and not started again.
      else if (!codecs.h264) this.stopVideo('the viewer could not decode it')
      return
    }
    const instance = this.instance
    if (!instance) return
    const viewportMessage = sanitizeViewportMessage(raw)
    if (viewportMessage) {
      if (viewportMessage.type === 'release') instance.releaseViewport(this.id)
      else {
        this.countAsk(viewportMessage.type, viewportMessage.metrics)
        const metrics = capViewportScale(viewportMessage.metrics, this.allowedScale())
        if (viewportMessage.type === 'offer') instance.offerViewport(this.id, metrics)
        else instance.claimViewport(this.id, metrics)
      }
      this.pushViewportState(instance.viewportState)
      return
    }
    if (typeof raw !== 'object' || raw === null) return
    const input = raw as Record<string, unknown>
    if (input.t === 'visibility') {
      instance.viewerHidden?.(this.id, input.hidden === true)
      return
    }
    if (input.t === CAST_STATS_TYPE) {
      this.recordStats(raw)
      return
    }
    const acked = sanitizeVideoAck(raw)
    if (acked !== null) {
      this.video?.ack(acked)
      return
    }
    if (isVideoKeyAsk(raw)) {
      this.video?.keyAsked(input.backlog === true)
      return
    }
    if (input.t === 'watch-fields') {
      if (!this.unwatchFields && instance.watchFields) this.unwatchFields = instance.watchFields(this.fieldsListener)
      return
    }
    if (input.t === 'unwatch-fields') {
      this.unwatchFields?.()
      this.unwatchFields = null
      return
    }
    // The phone asks for the control state on attach; answer with sendControlState
    // (it says protected too), so the Take control panel appears without a push.
    if (input.t === 'control-state') {
      const protectedCard = this.options.desktopSessionOnly?.(this.browserId) === true
      this.sendControlState()
      this.logInput('control-state', `protected=${protectedCard}`)
      return
    }
    // Take control / Stop of a desktop-session-only card. Keyed on THIS viewer's
    // proven identity (never a device id in the message), and only for a card
    // that is actually protected — for anything else it is a no-op. The answer is
    // logged, so "the phone asked but was refused" shows up rather than vanishing.
    if (input.t === 'take-control' || input.t === 'stop-control') {
      const protectedCard = this.options.desktopSessionOnly?.(this.browserId) === true
      if (input.t === 'take-control') {
        const answer = protectedCard ? this.options.control?.take(this.browserId, this.who) : undefined
        const said = answer === undefined ? 'no control store / card not protected' : answer.ok ? `ok until=${new Date(answer.until).toISOString()}` : `refused: ${answer.error}`
        this.logInput('take-control', `protected=${protectedCard} ${said}`)
        if (protectedCard) this.sendControlState()
      } else {
        const ended = protectedCard ? this.options.control?.stop(this.browserId) : false
        this.logInput('stop-control', `protected=${protectedCard} ended=${ended === true}`)
        if (protectedCard) this.sendControlState()
      }
      return
    }
    const revision = input.revision
    const frameSeq = input.frameSeq
    const needsFrameContext = !POINTLESS.has(input.t as string)
    const frameContext = Number.isInteger(frameSeq)
      ? this.frameContexts.get(frameSeq as number)
      : undefined
    const releasesActivePointer = input.t === 'up' || input.t === 'touchend' || input.t === 'touchcancel'
    // DEFENSIVE: a remote viewer of a desktop-session-only card is view-only —
    // its input never reaches the Mac's real browser until control is positively
    // granted. Only a release that LIFTS an actual press this viewer already put
    // down passes (so a pointer can never stick); a stray release with nothing
    // outstanding is refused too, so NO input reaches the page once control is
    // gone. The Mac's own in-process viewer and ordinary cards are untouched.
    const releaseLiftsPress = releasesActivePointer && (this.pressed !== null || this.touching)
    if (!releaseLiftsPress) {
      const denied = this.remoteInputDeniedReason()
      if (denied !== null) {
        this.logInput(`input:${String(input.t)}`, `DROP no-control: ${denied} (press=${this.pressed !== null} touch=${this.touching})`)
        return
      }
    }
    const viewport = instance.viewportState
    // A release is cleanup: it lands whatever has happened to the page since, or a
    // finger stays down in Chrome. Anything else must map to the delivered frame.
    if (!releasesActivePointer) {
      const whyMap = this.mapMismatch(viewport, revision, this.deliveredRevision, needsFrameContext, frameContext)
      if (whyMap !== null) {
        this.logInput(`input:${String(input.t)}`, `DROP map-failure: ${whyMap}`)
        return
      }
    }
    const pasted = sanitizePaste(raw)
    if (pasted !== null) {
      this.paste(instance, pasted)
      this.logInput(`input:${String(input.t)}`, `OK paste revision=${String(revision)}`)
      this.lastInputAt = Date.now()
      return
    }
    const commands = sanitizeInput(raw, frameContext?.ctx ?? this.ctx)
    if (!commands) {
      this.logInput(`input:${String(input.t)}`, 'DROP sanitizeInput: unknown or ill-formed message')
      return
    }
    this.logInput(`input:${String(input.t)}`, `OK revision=${String(revision)} frameSeq=${String(frameSeq)}`)
    for (const command of commands) this.dispatch(instance, command)
    this.lastInputAt = Date.now()
    this.remember(raw as Record<string, unknown>, frameContext?.ctx ?? this.ctx)
  }

  /**
   * The viewer's live-view numbers (shared/cast-stats.ts), written beside what
   * was sent it over the same stretch. Numbers only; a malformed one, or one
   * sooner than STATS_MIN_INTERVAL_MS after the last, is dropped.
   */
  private recordStats(raw: unknown): void {
    const phone = sanitizeCastStats(raw)
    const now = Date.now()
    const elapsed = now - this.reportedAt
    if (!phone || elapsed < STATS_MIN_INTERVAL_MS) return
    const sent = {
      frames: this.sentFrames,
      kbps: Math.round((this.sentBytes / 1024 / (elapsed / 1000)) * 10) / 10,
      width: this.sentSize.width,
      height: this.sentSize.height
    }
    this.reportedAt = now
    this.sentFrames = 0
    this.sentBytes = 0
    const asks = this.takeAsks()
    const measured = this.video?.takeMeasured()
    ;(this.options.report ?? appendCastStats)({
      at: new Date(now).toISOString(),
      browserId: this.browserId,
      viewer: this.who.key,
      relayed: this.options.relayed === true,
      phone,
      sent,
      // The Mac's half of the wait (cast-video-out.ts): encoding, a picture held for
      // the window, and how long the phone took to say it had a chunk.
      ...(measured
        ? {
            video: {
              windowKB: measured.windowKB,
              encodeP50: percentile(measured.encodeMs, 50),
              encodeP95: percentile(measured.encodeMs, 95),
              waitP50: percentile(measured.waitMs, 50),
              waitP95: percentile(measured.waitMs, 95),
              ackP50: percentile(measured.ackMs, 50),
              ackP95: percentile(measured.ackMs, 95),
              keyAsks: measured.keyAsks,
              keyFrames: measured.keyFrames,
              writeOffs: measured.writeOffs,
              lineResets: measured.lineResets,
              staleDrops: measured.staleDrops,
              inputResyncs: measured.inputResyncs,
              speedKBps: measured.speedKBps,
              rttMs: measured.rttMs,
              gain: measured.gain
            }
          }
        : {}),
      // What the phone asked for, so a view that flips size says whose ask it was.
      ...(asks ? { asks } : {}),
      // What is in force, not what the file says now: a quality change waits
      // for the next stream start, and a comparison must not be told otherwise.
      inUse: { scaleMax: this.allowedScale(), quality: this.instance?.frameQualityInUse ?? 0 }
    })
  }

  /** One viewport ask from this viewer, as it arrived (before its scale is held to the cap). */
  private countAsk(kind: 'offer' | 'claim', metrics: ViewportMetrics): void {
    const { offers, claims } = this.askCounts
    this.askCounts = kind === 'offer' ? { offers: offers + 1, claims } : { offers, claims: claims + 1 }
    this.lastAsk = metrics
  }

  /** The window's asks for its report, counted from zero again; null for a viewer that never asked. */
  private takeAsks(): CastAsks | null {
    const last = this.lastAsk
    const counts = this.askCounts
    this.askCounts = { offers: 0, claims: 0 }
    if (!last) return null
    return { ...counts, width: last.width, height: last.height, scale: last.scale ?? 1 }
  }

  /** What is held down in Chrome on this viewer's behalf, for a viewer that leaves mid-press. */
  private remember(input: Record<string, unknown>, ctx: MapContext): void {
    if (input.t === 'down') this.pressed = { message: { ...input, t: 'up' }, ctx }
    else if (input.t === 'up') this.pressed = null
    else if (input.t === 'touchstart') this.touching = true
    else if (input.t === 'touchend' || input.t === 'touchcancel') this.touching = false
  }

  private letGo(): void {
    const instance = this.instance
    if (!instance) return
    const releases = [
      ...(this.touching ? [sanitizeInput({ t: 'touchcancel' }, this.ctx)] : []),
      ...(this.pressed ? [sanitizeInput(this.pressed.message, this.pressed.ctx)] : [])
    ]
    this.touching = false
    this.pressed = null
    for (const commands of releases) for (const command of commands ?? []) this.dispatch(instance, command)
  }

  private paste(instance: BrowserInstance, text: string): void {
    if (!instance.paste) {
      this.dispatch(instance, { method: 'Input.insertText', params: { text } })
      return
    }
    if (this.held) {
      // A paste behind a paste: it waits its turn like any other input.
      this.held.push({ method: 'Input.insertText', params: { text } })
      return
    }
    this.held = []
    this.video?.input()
    let timer: ReturnType<typeof setTimeout> | null = null
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PASTE_TIMEOUT_MS)
    })
    void Promise.race([instance.paste(text).catch(() => undefined), deadline]).then(() => {
      if (timer) clearTimeout(timer)
      const waiting = this.held ?? []
      this.held = null
      if (this.closed || this.instance !== instance) return
      for (const command of waiting) this.dispatch(instance, command)
    })
  }

  /** A screen the desk guards is told who is asking; a web page has no such question. */
  private drive(instance: BrowserInstance, command: CdpInputCommand): Promise<void> | void {
    this.video?.input()
    return instance.needsViewer ? instance.dispatchInput(command.method, command.params, this.who) : instance.dispatchInput(command.method, command.params)
  }

  private dispatch(instance: BrowserInstance, command: CdpInputCommand): void {
    if (this.held) {
      if (this.held.length < MAX_HELD_INPUT) this.held.push(command)
      return
    }
    if (command.method !== PINCH) {
      void this.drive(instance, command)
      return
    }
    if (this.pinchBusy) {
      this.pinchPending = foldPinch(this.pinchPending, command)
      return
    }
    this.pinchBusy = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const step = Promise.resolve(this.drive(instance, command)).catch(() => undefined)
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PINCH_STEP_TIMEOUT_MS)
    })
    void Promise.race([step, deadline]).then(() => {
      if (timer) clearTimeout(timer)
      this.pinchBusy = false
      const next = this.pinchPending
      this.pinchPending = null
      if (!next || this.closed || this.instance !== instance) return
      // The folded step was accepted against an older state: the same gate again before it goes.
      const viewport = instance.viewportState
      if (viewport.transitioning || viewport.agentHeld || viewport.revision !== this.deliveredRevision) return
      this.dispatch(instance, next)
    })
  }

  private pushViewportState(state: BrowserViewportState): void {
    this.sink.sendControl({
      t: 'viewport-state',
      width: state.width,
      height: state.height,
      mobile: state.mobile,
      revision: state.revision,
      owner: state.ownerId === this.id ? 'self' : state.ownerId ? 'other' : 'none',
      viewerCount: state.viewerCount,
      agentHeld: state.agentHeld,
      transitioning: state.transitioning
    })
  }

  close = (): void => {
    if (this.closed) return
    this.letGo()
    this.closed = true
    this.latest = null
    this.latestContext = null
    this.deliveredRevision = null
    this.pinchPending = null
    this.held = null
    this.unwatchFields?.()
    this.unwatchFields = null
    this.stopVideo()
    this.frameContexts.clear()
    this.instance?.frameListeners.delete(this.frameListener)
    this.instance?.statusListeners?.delete(this.statusListener)
    this.instance?.copyListeners?.delete(this.copyListener)
    this.unsubscribeViewport?.()
    this.unsubscribeViewport = null
    this.instance?.unregisterViewportViewer(this.id)
    this.instance = null
    this.leave?.()
    this.leave = null
    try {
      this.sink.close()
    } catch {
      // Transport already closed.
    }
    this.onClosed()
  }
}

/** Input with no point on the page: it needs no painted frame to map against. */
const FRAME_CONTEXTS = 1024

const POINTLESS = new Set(['key', 'touchend', 'touchcancel', 'text', 'compose', 'paste'])

/** Two pinch steps as one: scales multiply, the newest anchor wins. */
export function foldPinch(pending: CdpInputCommand | null, next: CdpInputCommand): CdpInputCommand {
  if (!pending) return next
  const a = typeof pending.params.scaleFactor === 'number' ? pending.params.scaleFactor : 1
  const b = typeof next.params.scaleFactor === 'number' ? next.params.scaleFactor : 1
  return {
    method: next.method,
    params: {
      ...next.params,
      scaleFactor: Math.min(Math.max(a * b, MIN_PINCH_STEP), MAX_PINCH_STEP)
    }
  }
}
