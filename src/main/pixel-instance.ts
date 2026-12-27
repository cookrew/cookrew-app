import type { CdpInputCommand } from '../shared/cast-input'
import type { ViewportMetrics } from '../shared/cast-viewport'
import type { BrowserTab } from '../shared/model'
import { remoteView, type CardControl, type RemoteState, type ViewerWho } from '../shared/remote-access'
import type { UseStatus } from '../shared/use-signal'
import type { UseTarget } from '../shared/use-url'
import { BrowserViewportCoordinator, type BrowserViewportState } from './browser-viewport'
import type { FrameMeta, HeadlessPageState, HeadlessStopResult } from './headless-chrome'
import type { AxElementRef } from './mac-ax'
import { castTuning } from './cast-tuning'
import { isPictureName } from './named-picture'
import type { FieldReport } from './page-fields'
import { VphoneGestureMapper, isPointerCall, type Gesture, type PointerCall, type ScreenPoints } from './vphone-input'

/**
 * A SCREEN THE AGENT USES, AS A BROWSER INSTANCE (computer, phone, hardware).
 *
 * The vphone card proved the shape: an instance that produces JPEG frames
 * and takes the cast's closed input vocabulary is all the cast, the WebRTC
 * link and both renderers need. This is that instance with the device left
 * out — a PixelDevice says how to open the screen, take one frame and
 * perform one gesture, and this does the rest the same way for every kind:
 *
 *   CADENCE. Polled, fast for a few seconds after any input (the screen is
 *   about to change), slow when nothing happens, with a heartbeat so a viewer
 *   never calls a still screen stale.
 *
 *   STABILITY. A device that fails is NOT an exit. An unplugged phone, a
 *   camera another app holds, a window that closed, a permission not yet
 *   granted: the instance reports `offline` with the sentence that says why,
 *   backs off, and keeps trying — and when the device answers again the same
 *   card is live again, with the same viewers still attached. Exiting would
 *   drop every viewer and leave the owner to reopen a card for a cable that
 *   was wiggled. Only stop() ends it.
 *
 *   REST. A computer's screen holds whatever the owner has open, so with no viewer
 *   it is not read at all: an agent's look takes one frame, and a card left alone for
 *   PIXEL_SESSION_IDLE_MS ends its session and holds no picture. The next use
 *   reconnects. An agent's hand also needs a look of the agent's own: a viewer's frame
 *   is not the agent seeing anything, and a message typed from an old picture goes to
 *   the wrong chat.
 *   Phones and cameras keep slow frames: their thumbnail is read from them.
 *
 *   HONESTY. There is no page: evaluate refuses in words, tabs and resize are
 *   no-ops, the screen is the device's size.
 */

export const PIXEL_FAST_POLL_MS = 150
export const PIXEL_IDLE_POLL_MS = 800

/**
 * A device whose frames are cheap enough to be watched, not sampled: a
 * computer's own screen. Its periods run from the START of one capture to the
 * next (a phone's and a camera's gaps run from the end), so a frame that took
 * 180 ms to take costs no extra wait. After a gesture has LANDED it looks again
 * in settleMs, the time a UI takes to draw what was pressed — not 150 ms after
 * the gesture was queued, which on a slow hand was before it had happened.
 */
export interface PixelPace {
  /** For PIXEL_FAST_WINDOW_MS after input. */
  readonly fastMs: number
  /** While somebody watches and nothing is being pressed. */
  readonly watchedMs: number
  /** After a gesture lands. */
  readonly settleMs: number
}

/**
 * A computer's screen (screen-device.ts). Measured on a Retina Mac
 * (scratchpad/remote-parity): one frame is ~135 ms of screencapture and ~42 ms
 * of fitting, so watched this is 3–4 frames a second where the old 800 ms gap
 * after each frame gave one (cast-stats: p50 1.0 fps), and back to back after
 * input.
 */
export const COMPUTER_PACE: PixelPace = { fastMs: 100, watchedMs: 250, settleMs: 40 }
/**
 * A computer's screen the app STREAMS (shell-stream.ts): a look is the newest
 * frame the system already has, or "same" when nothing changed, so it can be
 * looked at as often as a 30 fps stream has frames (and 20 a second while
 * nothing is pressed). screencapture's pace above stays for when it cannot.
 */
export const STREAM_PACE: PixelPace = { fastMs: 33, watchedMs: 50, settleMs: 16 }
/** The least a paced device waits between two captures, so a slow one still yields. */
export const PIXEL_MIN_GAP_MS = 16
export const PIXEL_FAST_WINDOW_MS = 3000
export const PIXEL_HEARTBEAT_MS = 700
/** Capture times are kept for two of a viewer's reports (5 s each), at 30 pictures a second. */
const CAPTURES_KEPT_MS = 12_000
const CAPTURES_KEPT = 400
/**
 * A phone or camera nobody watches: one frame every few seconds, enough for the
 * card's thumbnail, instead of an adb round trip every 800 ms. A viewer arriving
 * wakes it at once (registerViewportViewer). A computer's screen takes none.
 */
export const PIXEL_UNWATCHED_POLL_MS = 5000
/**
 * How long a computer card outlives its last use. An agent between two steps is
 * usually thinking, and reconnecting is cheap, so this only has to outlast a pause.
 */
export const PIXEL_SESSION_IDLE_MS = 60_000
/** The longest gap between two tries at an offline device. */
export const PIXEL_MAX_BACKOFF_MS = 5000
/**
 * How long one open or one frame may take before the device counts as not
 * answering. A hung adb, a camera another app holds, a screencapture stuck
 * behind a dialog: each is an offline line with a reason, never a card that
 * says "connecting" forever.
 */
export const PIXEL_OPEN_TIMEOUT_MS = 15_000
export const PIXEL_CAPTURE_TIMEOUT_MS = 10_000
/**
 * A device gone for good is looked at about once a minute, not at the offline
 * backoff: each look is a helper process, and a closed window's card can sit
 * in a workspace for days. A viewer arriving looks at once.
 */
export const PIXEL_GONE_POLL_MS = 60_000

/** What a card was bound to no longer exists, as opposed to not answering right now. */
export class DeviceGoneError extends Error {
  constructor(
    readonly gone: NonNullable<UseStatus['gone']>,
    message: string
  ) {
    super(message)
    this.name = 'DeviceGoneError'
  }
}

/** The screen cannot be read right now, for a reason the card should say in full. */
export class DeviceBlockedError extends Error {
  constructor(readonly state: RemoteState) {
    const view = remoteView(state, 'here')
    // What `cookrew browser status` prints, so it stands alone: the title carries the state.
    super(`${view.title}. ${view.sentence}`)
    this.name = 'DeviceBlockedError'
  }
}

/** The remote desk as one card sees it (remote-desk.ts · remoteGate). */
export interface RemoteGate {
  /** What stands in the way of reading the screen; null when nothing does. */
  blocked(options?: { afterFailure?: boolean }): Promise<RemoteState | null>
  /** Why nothing may drive this machine. */
  inputRefusal(): string | null
  /** Why an agent's hand may not, which Stop also holds. */
  agentRefusal(): string | null
  /** This viewer holds control of this card, right now. */
  mayDrive(who: ViewerWho): boolean
  cardControl(who: ViewerWho): CardControl
  /** Why this viewer may not watch; null when it may. */
  admit(who: ViewerWho): { readonly message: string; readonly state: RemoteState } | null
  /** A viewer arrived; the answer is its leaving. */
  enter(viewerId: string, who: ViewerWho): () => void
}

export function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s`)), ms)
  })
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export interface PixelFrame {
  /** Base64 JPEG; or, asked for by name (CaptureWant.named), the picture's name (named-picture.ts). */
  readonly jpeg: string
  /** A named picture's size in pixels, which its bytes would have said. */
  readonly size?: { readonly width: number; readonly height: number }
  /** The screen in points, when the device knows it changed (a resized window, a rotated phone). */
  readonly points?: ScreenPoints
  /** What the picture is of, when that can change under the card: a window's id. */
  readonly subject?: number
}

/** A screen's controls as an agent reads them (mac-ax.ts · formatAxTree), and what each ref stands for. */
export interface ElementTree {
  /** The app and window the tree is of. */
  readonly header: string
  readonly lines: readonly string[]
  readonly refs: ReadonlyMap<string, AxElementRef>
  /** Lines past the cap. */
  readonly more: number
  /** The app had more elements than were read. */
  readonly truncated: boolean
  /** The window it is of: the refs are good while the card still shows it. */
  readonly subject: number
}

export type ElementAction = { readonly kind: 'click' } | { readonly kind: 'fill' } | { readonly kind: 'menu' } | { readonly kind: 'action'; readonly name: string }

export interface ElementOutcome {
  /** Through accessibility (the pointer stayed where it was), or a click at the element's middle. */
  readonly how: 'accessibility' | 'pointer'
  readonly value?: string | number | boolean | null
}

/**
 * What the viewers want of the next frame's source, when one of them is
 * encoding it again (cast-viewer.ts · preferSourceQuality: an H.264 viewer).
 * A JPEG at q70 fitted to 1920 is fine to look at, but encoded again its
 * blocks become the video's, and a Retina screen's text is a third of its
 * pixels. Absent: the device's own defaults.
 */
export interface CaptureWant {
  /** JPEG quality of the source picture; absent: the device's own. */
  readonly quality?: number
  /** Every one that looks encodes it, in the app that has it: its name will do (named-picture.ts). */
  readonly named?: boolean
  /** Its long side at most, in pixels. */
  readonly maxSide: number
}

/**
 * The sizes a computer's screen is captured at for its viewers: the least of these that has every
 * pixel the largest of them shows. Few, as each change is another stream and a key frame; none
 * smaller, as a pinch brings a part of it nearer the next moment. The device never enlarges.
 */
export const PIXEL_SHOWN_SIDES = [1280, 1600, 1920, 2560] as const
/** What a screen is captured at for viewers that get JPEG, and at most: SCREEN_FRAME_MAX_SIDE. */
export const PIXEL_JPEG_MAX_SIDE = 1920

/** The long side a view shows of a picture of `points`, contained in its box: in its own pixels. */
export function shownSide(points: ScreenPoints, view: ViewportMetrics): number | null {
  if (view.scale === undefined || !(points.width > 0) || !(points.height > 0)) return null
  const fit = Math.min(view.width / points.width, view.height / points.height)
  return Math.max(points.width, points.height) * fit * view.scale
}

/** A screen watched as H.264 is captured this sharp (Retina text stays text) and this large at most. */
export const PIXEL_VIDEO_MAX_SIDE = 2560

export interface PixelDevice {
  readonly target: UseTarget
  /** Takes any key with any modifiers; absent: the named keys, and ⌘/Ctrl with a letter or digit. */
  readonly keyCombos?: boolean
  /** The controls on the screen, with refs. Absent: pixels only. */
  elements?: () => Promise<ElementTree>
  /** One control, through accessibility where it can be. */
  actOnElement?: (ref: AxElementRef, action: ElementAction, value?: string) => Promise<ElementOutcome>
  /** Opens the device and answers its screen in points; throws the sentence a viewer should read. */
  open(): Promise<ScreenPoints>
  capture(want?: CaptureWant): Promise<PixelFrame>
  /** A picture of a few KB (BrowserInstance.preview). Absent: this device gives none. */
  preview?(): Promise<PixelFrame>
  /** Somebody new looks: what was refused for the last ones may be tried again. */
  viewerCame?(): void
  /** How often its pictures were refused by name since the app began. */
  readonly nameRefusals?: number
  /** One gesture in points. `subject`: the window it was aimed at. Absent: the screen is watched, never driven. */
  perform?: (gesture: Gesture, subject?: number) => Promise<void>
  /**
   * A pointer held down, moved and let go as the viewer does it. Absent: a
   * drag is one swipe, sent after its release.
   */
  pointer?: (call: PointerCall) => Promise<void>
  /** Why input is refused, when it is (computer input is off unless the owner turned it on). */
  inputRefusal?: () => string | null
  navigate?: (url: string) => Promise<void>
  title?: () => string
  close?: () => Promise<void>
  /** A computer's screen: every viewer and every input goes through this. Absent on phones and cameras. */
  readonly remote?: RemoteGate
  /** What the machine's clipboard holds, read after a viewer's own copy chord (a promise where the app is asked: Windows under MyGo). */
  readClipboard?: () => string | Promise<string>
  /** The session ended: forget where things were. */
  rest?: () => void
  /** Throws what stands in the way, and takes no frame. */
  probe?: () => Promise<void>
  /** Watched at this pace, not polled at a phone's (COMPUTER_PACE). */
  readonly pace?: PixelPace
  /**
   * What has the keyboard focus, as a page's field report in the device's
   * POINTS (cast-viewer.ts scales them to the frame): a phone raises its
   * keyboard for a field (T4). Absent where nothing can tell.
   */
  focusedField?: () => Promise<FieldReport | null>
}

/** A gesture lands; the app it landed in moves its focus a moment later. */
export const FOCUS_SETTLE_MS = 80
/** An app that does not answer about its focus gives no field, never a hung watch. */
export const FOCUS_READ_TIMEOUT_MS = 1500

export interface PixelInstanceOptions {
  readonly url: string
  readonly device: PixelDevice
  readonly now?: () => number
  readonly schedule?: (fn: () => void, ms: number) => () => void
  /** How long a copy chord gets to land in the clipboard. */
  readonly copyDelayMs?: number
  /** The card went blind: nothing it showed before may stand in for now. */
  readonly onBlocked?: () => void
  /** The session ended: what it held open can go. */
  readonly onRest?: () => void
}

/** Who is asking when an agent reads a screen: never at the Mac, so Stop and a served workspace reach it. */
const AGENT_VIEWER: ViewerWho = { key: 'agent', name: 'An agent', here: false }
const COPY_DELAY_MS = 200
const RESTING = 'Nothing is being captured: take a screenshot to reconnect'
const LOOK_FIRST = 'Take a screenshot first: the screen may have changed since you last saw it'
const SNAPSHOT_FIRST = 'Take a snapshot first: refs (e1, e2…) come from the latest snapshot of this card'
/** An app with thousands of elements takes seconds to read: longer than a frame, never for ever. */
export const PIXEL_ELEMENTS_TIMEOUT_MS = 25_000
/** The most a copy carries to a viewer: a clipboard can hold a whole file. */
const MAX_COPY_CHARS = 64 * 1024

const FALLBACK_POINTS: ScreenPoints = { width: 800, height: 600 }

const sameRemote = (a: RemoteState | undefined, b: RemoteState | undefined): boolean =>
  a?.id === b?.id && a?.then === b?.then && a?.detail === b?.detail && a?.waiting === b?.waiting && a?.until === b?.until

/** A live drag with no move and no release for this long is let go. */
export const DRAG_QUIET_MS = 10_000

const isCopyChord = (gesture: Gesture): boolean =>
  gesture.method === 'input.key' && gesture.params.mods === 'cmd' && (gesture.params.name === 'c' || gesture.params.name === 'x')

export class PixelInstance {
  readonly frameListeners = new Set<(jpegBase64: string, meta: FrameMeta) => void>()
  readonly statusListeners = new Set<(status: UseStatus) => void>()
  readonly copyListeners = new Set<(text: string) => void>()
  onExit: () => void = () => undefined
  onPageState: (tabId: string, state: HeadlessPageState) => boolean | void = () => undefined
  onTabOpened: (tab: BrowserTab) => void = () => undefined
  onTabClosed: (tabId: string) => void = () => undefined

  private readonly now: () => number
  private readonly scheduleFn: (fn: () => void, ms: number) => () => void
  private readonly viewportCoordinator: BrowserViewportCoordinator
  private mapper: VphoneGestureMapper
  /** The newest move of a live drag still waiting its turn in the input queue. */
  private waitingMove: { latest: PointerCall } | null = null
  /** The viewer's scroll the device has not been handed yet: the next one on the same spot is added to it. */
  private waitingScroll: { latest: Gesture } | null = null
  private dragRelease: ReturnType<typeof setTimeout> | null = null
  private points: ScreenPoints = FALLBACK_POINTS
  private cancel: (() => void) | null = null
  private closed = false
  private opened = false
  private polling = false
  private ticking: Promise<void> | null = null
  private readonly viewers = new Set<string>()
  /** Viewers that encode the frames again, and the source quality each wants (preferSourceQuality). */
  private readonly sourceQuality = new Map<string, number>()
  /** How large each viewer shows the picture, as it last said (a computer's screen). */
  private readonly shownBy = new Map<string, ViewportMetrics>()
  /** The new pictures of late and how long each was in the making, for the viewers' reports. */
  private captured: readonly { readonly at: number; readonly ms: number; readonly named: boolean }[] = []
  /** Viewers that take a picture's name for it (takesNames). */
  private readonly byName = new Set<string>()
  /** The next picture is wanted in its bytes, whoever looks. */
  private plain = false
  /** Viewers whose page is hidden: still connected, looking at nothing. */
  private readonly hidden = new Set<string>()
  private subject: number | null = null
  /** What the agent itself last saw; null when that is nothing. */
  private seen: { readonly subject: number | null } | null = null
  /** The refs of the latest snapshot, and the window they are of; null once anything moved on. */
  private elementRefs: { readonly refs: ReadonlyMap<string, AxElementRef>; readonly subject: number } | null = null
  private restCancel: (() => void) | null = null
  /** Gestures on their way: a session never ends under a hand. */
  private acting = 0
  private latest: string | null = null
  private lastEmitAt = 0
  private lastFrameAt: number | null = null
  private lastInputAt = Number.NEGATIVE_INFINITY
  private failures = 0
  private pollAgainSoon = false
  private inputQueue: Promise<void> = Promise.resolve()
  /** Viewers watching for text fields (a phone's keyboard · watchFields). */
  private readonly fieldListeners = new Set<(report: FieldReport) => void>()
  private focusReading = false
  private focusAgain = false
  private statusNow: UseStatus

  constructor(private readonly opts: PixelInstanceOptions) {
    this.now = opts.now ?? Date.now
    this.scheduleFn =
      opts.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms)
        return () => clearTimeout(timer)
      })
    this.mapper = this.mapperFor(this.points)
    this.viewportCoordinator = new BrowserViewportCoordinator(
      { ...FALLBACK_POINTS, mobile: this.mobile },
      async () => undefined
    )
    this.statusNow = { state: 'connecting', message: null, use: opts.device.target.use, input: this.inputAllowed() }
  }

  get status(): UseStatus {
    return this.statusNow
  }

  private get mobile(): boolean {
    return this.opts.device.target.use === 'phone'
  }

  private mapperFor(points: ScreenPoints): VphoneGestureMapper {
    const computer = this.opts.device.target.use === 'computer'
    return new VphoneGestureMapper(this.now, points, { wheelAsScroll: computer, chords: computer, clickRows: computer, rightClick: computer, liveDrag: this.opts.device.pointer !== undefined })
  }

  private inputAllowed(): boolean {
    return this.opts.device.perform !== undefined && (this.opts.device.inputRefusal?.() ?? null) === null
  }

  /** A computer's screen: read only for a viewer or a look. */
  get rests(): boolean {
    return this.opts.device.remote !== undefined
  }

  get resting(): boolean {
    return this.statusNow.state === 'resting'
  }

  private get watched(): boolean {
    if (this.viewers.size === 0) return this.frameListeners.size > 0
    return [...this.viewers].some((viewer) => !this.hidden.has(viewer))
  }

  private get keepsLooking(): boolean {
    return !this.rests || this.watched
  }

  /** Never throws for an unavailable device: the card opens offline and recovers by itself. */
  async start(): Promise<void> {
    if (this.closed) throw new Error('this card is closed')
    if (this.polling || this.cancel !== null || this.opened) return
    if (!this.keepsLooking) return this.setStatus('resting', RESTING)
    await this.tick()
  }

  // MARK: frames

  private schedule(ms: number): void {
    if (this.closed || !this.keepsLooking) return
    this.cancel?.()
    this.cancel = this.scheduleFn(() => {
      this.cancel = null
      void this.tick()
    }, ms)
  }

  private cadence(): number {
    if (this.statusNow.gone) return PIXEL_GONE_POLL_MS
    if (this.failures > 0) {
      return Math.min(PIXEL_MAX_BACKOFF_MS, PIXEL_IDLE_POLL_MS * 2 ** Math.min(this.failures - 1, 6))
    }
    const pace = this.opts.device.pace
    if (this.now() - this.lastInputAt < PIXEL_FAST_WINDOW_MS) return pace?.fastMs ?? PIXEL_FAST_POLL_MS
    if (this.frameListeners.size === 0) return PIXEL_UNWATCHED_POLL_MS
    return pace?.watchedMs ?? PIXEL_IDLE_POLL_MS
  }

  /** A paced device's next look, counted from when this one began; anything else's, from now. */
  private nextDelay(startedAt: number, soon: boolean): number {
    const pace = this.opts.device.pace
    if (!pace) return soon ? PIXEL_FAST_POLL_MS : this.cadence()
    if (soon) return pace.settleMs
    const period = this.cadence()
    if (this.failures > 0 || this.statusNow.gone || this.frameListeners.size === 0) return period
    return Math.max(PIXEL_MIN_GAP_MS, period - (this.now() - startedAt))
  }

  private tick(): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.ticking) {
      this.pollAgainSoon = true
      return this.ticking
    }
    this.ticking = this.poll().finally(() => {
      this.ticking = null
    })
    return this.ticking
  }

  private async poll(): Promise<void> {
    this.polling = true
    const startedAt = this.now()
    try {
      if (!this.opened) {
        this.adoptPoints(await withDeadline(this.opts.device.open(), PIXEL_OPEN_TIMEOUT_MS, 'the device'))
        this.opened = true
      }
      const want = this.captureWant()
      const askedAt = this.now()
      this.plain = false
      const frame = await withDeadline(want ? this.opts.device.capture(want) : this.opts.device.capture(), PIXEL_CAPTURE_TIMEOUT_MS, 'the device')
      if (frame.points) this.adoptPoints(frame.points)
      this.subject = frame.subject ?? null
      this.failures = 0
      this.lastFrameAt = this.now()
      this.setStatus('live', null)
      const changed = frame.jpeg !== this.latest
      if (changed) {
        const taken = { at: this.now(), ms: this.now() - askedAt, named: isPictureName(frame.jpeg) }
        this.captured = [...this.captured.filter((c) => taken.at - c.at < CAPTURES_KEPT_MS), taken].slice(-CAPTURES_KEPT)
      }
      if (isPictureName(frame.jpeg) && !this.allByName) {
        // Somebody who takes no names came while it was on its way: it goes to nobody, and the next is a JPEG for all.
        this.plain = true
        this.pollAgainSoon = true
      } else {
        const due = this.now() - this.lastEmitAt >= PIXEL_HEARTBEAT_MS
        this.latest = frame.jpeg
        if (changed || due) this.emit(frame.jpeg, frame.size)
      }
    } catch (error) {
      this.failed(error)
    } finally {
      this.polling = false
    }
    const soon = this.pollAgainSoon && this.failures === 0
    this.pollAgainSoon = false
    this.schedule(this.nextDelay(startedAt, soon))
  }

  private failed(error: unknown): void {
    this.failures += 1
    // A device that failed after opening may come back a different size
    // (another phone on the cable, the window reopened): open it again.
    this.opened = false
    // Whatever the agent saw is from before this.
    this.seen = null
    this.elementRefs = null
    const remote = error instanceof DeviceBlockedError ? { ...error.state, lastSeenAt: this.lastFrameAt } : undefined
    // Never a stale picture standing in for a screen that cannot be read.
    if (remote) this.blind()
    this.setStatus('offline', error instanceof Error ? error.message : String(error), error instanceof DeviceGoneError ? error.gone : undefined, remote)
  }

  private adoptPoints(points: ScreenPoints): void {
    if (!(points.width > 0 && points.height > 0)) return
    if (points.width === this.points.width && points.height === this.points.height) return
    this.points = { width: Math.round(points.width), height: Math.round(points.height) }
    // A drag in flight ends with the screen it was on.
    this.point(this.mapper.cancel())
    this.mapper = this.mapperFor(this.points)
    this.viewportCoordinator.setDefault({ ...this.points, mobile: this.mobile })
  }

  private blind(): void {
    this.latest = null
    this.opts.onBlocked?.()
  }

  private setStatus(state: UseStatus['state'], message: string | null, gone?: UseStatus['gone'], remote?: RemoteState): void {
    const input = this.inputAllowed()
    const prev = this.statusNow
    if (prev.state === state && prev.message === message && prev.input === input && prev.gone === gone && sameRemote(prev.remote, remote)) return
    this.statusNow = { state, message, use: this.opts.device.target.use, input, ...(gone ? { gone } : {}), ...(remote ? { remote } : {}) }
    this.tellStatus()
  }

  private tellStatus(): void {
    for (const listener of this.statusListeners) {
      try {
        listener(this.statusNow)
      } catch {
        // A viewer's listener never stops the device.
      }
    }
  }

  /** Something the viewers read changed outside the device: a grant, the machine switch. */
  refreshStatus(): void {
    if (this.closed) return
    this.statusNow = { ...this.statusNow, input: this.inputAllowed() }
    this.tellStatus()
  }

  /** Counts as a use: the session lasts this long past it. */
  private armRest(): void {
    if (this.closed || !this.rests || this.watched) return
    this.restCancel?.()
    this.restCancel = this.scheduleFn(() => {
      this.restCancel = null
      this.rest()
    }, PIXEL_SESSION_IDLE_MS)
  }

  private rest(): void {
    if (this.closed || this.watched || this.resting) return
    if (this.ticking || this.acting > 0) return this.armRest()
    this.opened = false
    this.failures = 0
    this.seen = null
    this.elementRefs = null
    this.blind()
    this.opts.device.rest?.()
    this.setStatus('resting', RESTING)
    this.opts.onRest?.()
  }

  /** True when it was resting. */
  private wakeFromRest(): boolean {
    this.restCancel?.()
    this.restCancel = null
    if (!this.resting) return false
    this.setStatus('connecting', null)
    return true
  }

  /** The lock lifted, or something else this card was waiting for: a watched card looks now, not at the next backoff. */
  wake(): void {
    if (!this.closed && !this.polling) this.schedule(PIXEL_FAST_POLL_MS)
  }

  /** This viewer's own reading of a status: who may drive is not the same for everyone. */
  statusFor(status: UseStatus, who: ViewerWho): UseStatus {
    const remote = this.opts.device.remote
    if (!remote) return status
    return { ...status, input: status.input && remote.mayDrive(who), control: remote.cardControl(who) }
  }

  mayDrive(who: ViewerWho): boolean {
    return this.opts.device.remote?.mayDrive(who) ?? true
  }

  /** The status a viewer who may not watch is left with; null when it may. */
  refusalFor(who: ViewerWho): UseStatus | null {
    const refusal = this.opts.device.remote?.admit(who) ?? null
    if (!refusal) return null
    return { state: 'offline', message: refusal.message, use: this.opts.device.target.use, input: false, remote: refusal.state }
  }

  enterViewer(viewerId: string, who: ViewerWho): (() => void) | null {
    return this.opts.device.remote?.enter(viewerId, who) ?? null
  }

  /** Input here needs a viewer with a name: a route with none is refused, not ignored. */
  get needsViewer(): boolean {
    return this.opts.device.remote !== undefined
  }

  private emit(jpeg: string, named?: { readonly width: number; readonly height: number }): void {
    this.lastEmitAt = this.now()
    const meta = named ? { ...this.frameMeta(), named } : this.frameMeta()
    for (const listener of this.frameListeners) listener(jpeg, meta)
  }

  private frameMeta(): FrameMeta {
    return {
      deviceWidth: this.points.width,
      deviceHeight: this.points.height,
      pageScaleFactor: 1,
      mobile: this.mobile,
      revision: this.viewportCoordinator.state.revision
    }
  }

  /** A picture of its own for one viewer that has just come, in turn with the others' and not sent to them. */
  async preview(): Promise<{ readonly jpeg: string; readonly meta: FrameMeta } | null> {
    const { device } = this.opts
    while (this.ticking) await this.ticking
    if (this.closed || !device.preview) return null
    const take = async (): Promise<PixelFrame> => {
      if (!this.opened) {
        this.adoptPoints(await device.open())
        this.opened = true
      }
      return device.preview!()
    }
    const taking = withDeadline(take(), PIXEL_CAPTURE_TIMEOUT_MS, 'the device')
    this.ticking = taking.then(() => undefined, () => undefined).finally(() => {
      this.ticking = null
      this.schedule(PIXEL_MIN_GAP_MS)
    })
    try {
      const frame = await taking
      if (frame.points) this.adoptPoints(frame.points)
      return { jpeg: frame.jpeg, meta: this.frameMeta() }
    } catch {
      return null // the viewers' own look finds the same, and says it
    }
  }

  // MARK: input

  dispatchInput(method: CdpInputCommand['method'], params: CdpInputCommand['params'], who?: ViewerWho): void {
    if (this.closed || !this.inputAllowed()) return
    const remote = this.opts.device.remote
    // The last gate, so every route is behind it: a viewer holding control, on
    // a screen that is live. A caller with no name for its viewer gets nothing.
    if (remote && (who === undefined || !remote.mayDrive(who) || this.statusNow.state !== 'live')) return
    const calls = this.mapper.mapLive({ method, params } as CdpInputCommand)
    if (calls.length === 0) return
    // Asked again per gesture: a queue can outlast the grant that filled it.
    const stillAllowed = remote && who ? () => remote.mayDrive(who) : undefined
    const pointers = calls.filter(isPointerCall)
    if (pointers.length > 0) this.point(pointers, stillAllowed)
    const gestures = calls.filter((call): call is Gesture => !isPointerCall(call))
    if (gestures.length === 0) return
    this.perform(gestures, false, stillAllowed)
    if (gestures.some(isCopyChord)) this.readCopyLater()
  }

  /**
   * A live drag's pointer, in the same queue as every gesture so nothing
   * overtakes anything. Moves are not a backlog: one that has not been handed
   * to the device yet is replaced by the next, so the pointer is where the
   * viewer's is, however slow the hand. A release is never refused.
   */
  private point(calls: readonly PointerCall[], stillAllowed?: () => boolean): void {
    const device = this.opts.device
    if (!device.pointer || calls.length === 0) return
    this.lastInputAt = this.now()
    this.waitingScroll = null
    const hand = (take: () => PointerCall): void => {
      this.inputQueue = this.inputQueue
        .then(() => {
          const call = take()
          return call.method !== 'input.up' && stillAllowed && !stillAllowed() ? undefined : device.pointer?.(call)
        })
        .then(
          () => undefined,
          () => undefined
        )
    }
    for (const call of calls) {
      if (call.method !== 'input.move') {
        this.waitingMove = null
        hand(() => call)
      } else if (this.waitingMove) {
        this.waitingMove.latest = call
      } else {
        const waiting = { latest: call }
        this.waitingMove = waiting
        hand(() => {
          if (this.waitingMove === waiting) this.waitingMove = null
          return waiting.latest
        })
      }
    }
    this.schedule(PIXEL_FAST_POLL_MS)
    const queued = this.inputQueue
    const pace = device.pace
    if (pace) void queued.then(() => this.lookAfterInput(queued, pace))
    this.armDragRelease()
  }

  /** A drag whose viewer went quiet (it left, its line dropped) lets go: no button stays held for good. */
  private armDragRelease(): void {
    if (this.dragRelease) clearTimeout(this.dragRelease)
    this.dragRelease = null
    if (this.closed || !this.mapper.dragging) return
    this.dragRelease = setTimeout(() => {
      this.dragRelease = null
      if (!this.closed) this.point(this.mapper.cancel())
    }, DRAG_QUIET_MS)
  }

  /** The chord went to the machine; what it copied is in the machine's clipboard a moment later. */
  private readCopyLater(): void {
    const read = this.opts.device.readClipboard
    if (!read) return
    const deliver = (all: string): void => {
      const text = this.closed ? '' : all.slice(0, MAX_COPY_CHARS)
      if (text.length === 0) return
      for (const listener of this.copyListeners) listener(text)
    }
    const heard = (): void => {
      if (this.closed) return
      const got = read()
      // A read answered at once is delivered at once, as it always was; one the app answers, when it does.
      if (typeof got === 'string') deliver(got)
      else void got.then(deliver, () => undefined)
    }
    const after = this.opts.copyDelayMs ?? COPY_DELAY_MS
    void this.inputQueue.then(() => setTimeout(heard, after))
  }

  /**
   * The agent's path: gestures already in points (headless-browser-command).
   * Resolves once the device has taken them, so `cookrew browser tap` can say
   * it happened; a refused gesture is a thrown sentence.
   */
  async act(gestures: readonly Gesture[]): Promise<void> {
    if (this.closed) throw new Error('this card is closed')
    const refusal = this.opts.device.inputRefusal?.() ?? this.opts.device.remote?.agentRefusal() ?? null
    if (refusal) throw new Error(refusal)
    if (!this.opts.device.perform) throw new Error(`a ${this.opts.device.target.use} camera is watched, not driven`)
    if (this.rests && (this.seen === null || this.seen.subject !== this.subject)) throw new Error(LOOK_FIRST)
    if (!this.opened) throw new Error(this.rests ? LOOK_FIRST : (this.statusNow.message ?? 'the device is not connected yet'))
    this.acting += 1
    this.armRest()
    try {
      // Stop can land while these wait their turn behind each other.
      await this.perform(gestures, true, () => (this.opts.device.remote?.agentRefusal() ?? null) === null)
    } finally {
      this.acting -= 1
      this.armRest()
    }
  }

  /** Any key with any modifiers (a Mac); otherwise the named keys, and ⌘/Ctrl with a letter or digit. */
  get keyCombos(): boolean {
    return this.opts.device.keyCombos === true
  }

  /** Whether this screen lists its controls (a Mac window or display): `snapshot` prints them, refs act on them. */
  get hasElements(): boolean {
    return this.opts.device.elements !== undefined
  }

  private handRefusal(): string | null {
    return this.opts.device.inputRefusal?.() ?? this.opts.device.remote?.agentRefusal() ?? null
  }

  /**
   * The controls on the screen, for `snapshot`. After a look of the agent's own,
   * and behind the same doors as the hand: reading them takes the Accessibility
   * grant that drives, so it is never more than an agent here could already do.
   */
  async elements(): Promise<ElementTree> {
    if (this.closed) throw new Error('this card is closed')
    const device = this.opts.device
    if (!device.elements) throw new Error('This screen has no element list: use screenshot and tap')
    this.agentRefused()
    const refusal = this.handRefusal()
    if (refusal) throw new Error(refusal)
    if (this.rests && this.seen === null) throw new Error(LOOK_FIRST)
    this.acting += 1
    this.armRest()
    try {
      const tree = await withDeadline(device.elements(), PIXEL_ELEMENTS_TIMEOUT_MS, 'the accessibility reader')
      this.elementRefs = { refs: tree.refs, subject: tree.subject }
      return tree
    } finally {
      this.acting -= 1
      this.armRest()
    }
  }

  /** A ref of the latest snapshot, while the card still shows what it was of. */
  elementRef(word: string): AxElementRef | null {
    const held = this.elementRefs
    if (held === null || this.seen === null) return null
    if (this.subject !== null && this.seen.subject !== this.subject) return null
    return held.refs.get(word) ?? null
  }

  /**
   * One ref from the latest snapshot, acted on. Refused like any gesture of the
   * agent's (the switch, Accessibility, Stop), and only while the card still
   * shows what the snapshot was of; the device checks the element is still
   * the same one. In line with the other gestures: never overtakes a tap.
   */
  async actOnElement(word: string, action: ElementAction, value?: string): Promise<{ readonly ref: AxElementRef; readonly outcome: ElementOutcome }> {
    if (this.closed) throw new Error('this card is closed')
    const device = this.opts.device
    if (!device.actOnElement) throw new Error('This screen has no element list: use screenshot and tap')
    const refusal = this.handRefusal()
    if (refusal) throw new Error(refusal)
    const held = this.elementRefs
    if (held === null || this.seen === null) throw new Error(SNAPSHOT_FIRST)
    if (this.subject !== null && this.seen.subject !== this.subject) throw new Error(`The window on this card has changed. ${SNAPSHOT_FIRST}`)
    const ref = held.refs.get(word)
    if (!ref) throw new Error(held.refs.size === 0 ? `The latest snapshot listed no elements: use tap` : `No ${word} in the latest snapshot: it has e1–e${held.refs.size}`)
    this.acting += 1
    this.armRest()
    this.lastInputAt = this.now()
    try {
      const run = this.inputQueue.then(() => {
        const late = this.handRefusal()
        if (late) throw new Error(late)
        return device.actOnElement?.(ref, action, value) ?? Promise.reject(new Error('This screen has no element list'))
      })
      this.inputQueue = run.then(
        () => undefined,
        () => undefined
      )
      const outcome = await run
      this.schedule(PIXEL_FAST_POLL_MS)
      return { ref, outcome }
    } finally {
      this.acting -= 1
      this.armRest()
    }
  }

  private perform(gestures: readonly Gesture[], surface = false, stillAllowed?: () => boolean): Promise<void> {
    const device = this.opts.device
    if (!device.perform) return Promise.resolve()
    this.lastInputAt = this.now()
    // An agent aims at what it saw, which a viewer's frame may have moved on from.
    const aimedAt = surface ? (this.seen?.subject ?? undefined) : undefined
    let failure: unknown = null
    // Scrolls are a way to go, not a backlog: those that wait behind a slow hand are one
    // scroll of their sum, however many messages a line delivered at once.
    if (!surface && this.addToWaitingScroll(gestures)) return this.inputQueue
    // Serialised: a tap must never overtake the swipe before it. Called ON
    // the device: a class's perform reads its own fields (adb's serial).
    for (const gesture of gestures) {
      const waiting = { latest: gesture }
      this.waitingScroll = !surface && gesture.method === 'input.scroll' ? waiting : null
      const hand = (): Promise<void> | undefined => {
        if (this.waitingScroll === waiting) this.waitingScroll = null
        return stillAllowed && !stillAllowed() ? undefined : device.perform?.(waiting.latest, aimedAt)
      }
      this.inputQueue = this.inputQueue.then(hand).then(
        () => undefined,
        (error: unknown) => {
          failure = failure ?? error
        }
      )
    }
    this.schedule(PIXEL_FAST_POLL_MS)
    const queued = this.inputQueue
    const pace = device.pace
    // What the press did, as soon as it can have been drawn: unless more
    // gestures queued behind this one, which will look when they land.
    if (pace) void queued.then(() => this.lookAfterInput(queued, pace))
    // Where the focus went: a tap on a text field raises a phone's keyboard.
    if (device.focusedField) {
      void queued.then(() => {
        if (this.inputQueue === queued) setTimeout(() => void this.readFocus(), FOCUS_SETTLE_MS)
      })
    }
    return queued.then(() => {
      if (surface && failure !== null) throw failure instanceof Error ? failure : new Error(String(failure))
    })
  }

  /** Adds a lone scroll to the one still waiting on the same spot; false when there is none to add to. */
  private addToWaitingScroll(gestures: readonly Gesture[]): boolean {
    const waiting = this.waitingScroll
    const [next] = gestures
    if (!waiting || gestures.length !== 1 || next.method !== 'input.scroll') return false
    const before = waiting.latest.params
    const p = next.params
    if (p.x !== before.x || p.y !== before.y) return false
    waiting.latest = { ...next, params: { ...p, dx: Number(before.dx) + Number(p.dx), dy: Number(before.dy) + Number(p.dy) } }
    return true
  }

  private lookAfterInput(landed: Promise<void>, pace: PixelPace): void {
    if (this.closed || this.inputQueue !== landed) return
    if (this.polling) {
      // The frame being taken may predate the press: take another right after it.
      this.pollAgainSoon = true
      return
    }
    this.schedule(pace.settleMs)
  }

  // MARK: the BrowserInstance contract

  async syncTabs(_tabs: BrowserTab[], _activeTabId: string): Promise<void> {
    // One screen; tabs are the card's, not the device's.
  }

  async resize(_width: number, _height: number): Promise<void> {
    // The screen is the device's; the card scales the frame to fit.
  }

  /**
   * What is held, and never a capture: thumbnails poll this. Except while the viewers' picture has only a name: then one
   * is taken at their size, or this Mac's own tile of the screen would stand on a picture from before they came.
   * Once nobody watches none is taken: a tile is no reason to read a screen, and the stream it would start is seen.
   */
  async snapshot(): Promise<string | null> {
    const refused = (): boolean => (this.opts.device.remote?.admit(AGENT_VIEWER) ?? null) !== null
    if (refused()) return null
    if (this.latest === null || this.heldJpeg !== null || !this.watched) return this.heldJpeg
    const frame = await this.takeApart(() => this.captureWant()?.maxSide ?? PIXEL_JPEG_MAX_SIDE)
    return refused() ? null : (frame?.jpeg ?? null) // Stop can land while it is taken
  }

  /** The last picture where it is one, and not a name for one. */
  private get heldJpeg(): string | null {
    return this.latest !== null && isPictureName(this.latest) ? null : this.latest
  }

  private async readNow(): Promise<void> {
    if (this.ticking) await this.ticking
    await this.tick()
  }

  private agentRefused(): void {
    const refusal = this.opts.device.remote?.admit(AGENT_VIEWER)
    if (!refusal) return
    this.seen = null
    this.elementRefs = null
    throw new Error(refusal.message)
  }

  /** The screen as it is now, for an agent. Null with the status saying why; Stop is thrown. */
  async look(): Promise<string | null> {
    if (this.closed) return null
    this.agentRefused()
    if (!this.keepsLooking) {
      this.wakeFromRest()
      try {
        await this.readNow()
      } finally {
        this.armRest()
      }
      this.agentRefused()
    } else if (((this.captureWant()?.maxSide ?? PIXEL_JPEG_MAX_SIDE) < PIXEL_JPEG_MAX_SIDE || this.heldJpeg === null) && this.statusNow.state === 'live') {
      const whole = await this.lookWhole()
      this.agentRefused() // Stop can land while it is taken
      if (whole !== null) return whole
      if (this.heldJpeg === null) {
        // The viewers' picture has only a name: the next of theirs is a JPEG, and answers.
        this.plain = true
        await this.readNow()
        this.agentRefused()
      }
    }
    // An old picture never answers for a screen that could not be read.
    const frame = this.statusNow.state === 'live' ? this.heldJpeg : null
    this.seen = frame === null ? null : { subject: this.subject }
    return frame
  }

  /**
   * A look while the viewers' picture is smaller than an agent reads a screen at: one of its own, in
   * turn with theirs and not sent to them, who would be shown it and then their own again. Null when
   * it could not be taken: that says nothing of the viewers' stream, whose picture answers instead.
   */
  private async lookWhole(): Promise<string | null> {
    const frame = await this.takeApart(() => PIXEL_JPEG_MAX_SIDE)
    if (!frame) return null
    this.subject = frame.subject ?? null
    this.seen = { subject: this.subject }
    return frame.jpeg
  }

  /** A JPEG in turn with the viewers' pictures and not sent to them; null when it could not be taken. */
  private async takeApart(side: () => number): Promise<PixelFrame | null> {
    while (this.ticking) await this.ticking
    const taking = withDeadline(this.opts.device.capture({ maxSide: side() }), PIXEL_CAPTURE_TIMEOUT_MS, 'the device')
    this.ticking = taking.then(() => undefined, () => undefined).finally(() => {
      this.ticking = null
      this.schedule(PIXEL_FAST_POLL_MS)
    })
    try {
      return await taking
    } catch (error) {
      // Locked, or the grant gone: no held picture stands in for that. The viewers' own look finds it now, and says it.
      if (error instanceof DeviceBlockedError) await this.readNow()
      return null
    }
  }

  /**
   * For `status`: with no viewer nothing is polling, so what it last knew may be old.
   * It takes no frame and wakes nothing: an agent polling this must not become a
   * capture loop on the owner's window, and it is shown no picture, so it is no look.
   */
  async check(): Promise<void> {
    const { device } = this.opts
    if (this.closed || this.keepsLooking || this.resting || !device.probe || device.remote?.admit(AGENT_VIEWER)) return
    try {
      await withDeadline(device.probe(), PIXEL_OPEN_TIMEOUT_MS, 'the device')
      // Clear again, with no session to be live in: the next look opens one.
      if (this.opened) this.setStatus('live', null)
      else this.rest()
    } catch (error) {
      this.failed(error)
    }
  }

  /** A viewer's page went out of sight, or came back. Its line stays up. */
  viewerHidden(id: string, hidden: boolean): void {
    if (this.closed || !this.viewers.has(id) || this.hidden.has(id) === hidden) return
    if (hidden) {
      this.hidden.add(id)
      this.idleIfUnwatched()
      return
    }
    this.hidden.delete(id)
    const rested = this.wakeFromRest()
    if (rested) void this.tick()
    else if (!this.polling) this.schedule(PIXEL_FAST_POLL_MS)
  }

  private idleIfUnwatched(): void {
    if (this.keepsLooking) return
    this.cancel?.()
    this.cancel = null
    this.armRest()
  }

  async evaluate(_expression: string): Promise<unknown> {
    throw new Error(`'${this.opts.url}' is a screen, not a web page — script cannot run there; use tap, type, key, scroll and screenshot`)
  }

  async navigate(url: string): Promise<void> {
    if (!this.opts.device.navigate) {
      throw new Error(`'${this.opts.url}' cannot open addresses; create another card for '${url}'`)
    }
    await this.opts.device.navigate(url)
    this.schedule(PIXEL_FAST_POLL_MS)
  }

  async pageInfo(): Promise<HeadlessPageState & { viewport: string }> {
    return {
      url: this.opts.url,
      title: this.opts.device.title?.() ?? this.opts.url,
      viewport: `${this.points.width}x${this.points.height}`
    }
  }

  /**
   * A viewer (a phone) wants to know where text fields are: told now, and
   * again after every gesture lands (FOCUS_SETTLE_MS later). Only the focused
   * field is known on a screen, so a tap on a field nobody focused yet raises
   * the keyboard when that tap has focused it (MobileBrowserFrame.tsx ·
   * FOCUS_RAISE_WINDOW_MS); a tap on it again raises it inside the tap.
   */
  watchFields(listener: (report: FieldReport) => void): () => void {
    this.fieldListeners.add(listener)
    void this.readFocus()
    return () => {
      this.fieldListeners.delete(listener)
    }
  }

  private async readFocus(): Promise<void> {
    const read = this.opts.device.focusedField
    if (!read || this.closed || this.fieldListeners.size === 0) return
    if (this.focusReading) {
      this.focusAgain = true
      return
    }
    this.focusReading = true
    try {
      const report = await withDeadline(read.call(this.opts.device), FOCUS_READ_TIMEOUT_MS, 'the focus')
      if (report && !this.closed) for (const listener of [...this.fieldListeners]) listener(report)
    } catch {
      // A focus that cannot be read is no field: ⌨ still types.
    } finally {
      this.focusReading = false
    }
    if (this.focusAgain) {
      this.focusAgain = false
      await this.readFocus()
    }
  }

  registerViewportViewer(id: string, looking = true): void {
    this.viewers.add(id)
    this.opts.device.viewerCame?.()
    if (!looking) {
      this.hidden.add(id)
      this.viewportCoordinator.registerViewer(id)
      // It is told of a screen on its way, not of a resting one; and one that never looks lets it rest again.
      this.wakeFromRest()
      this.idleIfUnwatched()
      return
    }
    const rested = this.wakeFromRest()
    this.viewportCoordinator.registerViewer(id)
    // A viewer arrived at a card that was idling unwatched: a frame now.
    if (rested) void this.tick()
    else if (!this.closed && !this.polling) this.schedule(PIXEL_FAST_POLL_MS)
  }

  /** A computer's screen is captured as large as it is shown; a phone's is its own size whoever looks. */
  get sizedByViewers(): boolean {
    return this.opts.device.target.use === 'computer'
  }

  offerViewport(id: string, metrics: ViewportMetrics): void {
    // How near a viewer looks is no change of the viewport: it would be another revision, and input
    // is refused until a frame of that one is out.
    const { scale: _shown, ...box } = metrics
    this.viewportCoordinator.offer(id, this.sizedByViewers ? box : metrics)
    if (this.sizedByViewers && this.viewers.has(id)) this.shownBy.set(id, metrics)
  }

  claimViewport(_id: string, _metrics: ViewportMetrics): boolean {
    // Nobody reshapes a device's screen: the viewer fits the frame.
    return false
  }

  releaseViewport(id: string): void {
    this.viewportCoordinator.release(id)
  }

  /**
   * A viewer encodes these frames again (H.264): it wants them sharper. The
   * sharpest any viewer asks for is what is captured; null lets go.
   */
  preferSourceQuality(viewerId: string, quality: number | null): void {
    if (quality === null) this.sourceQuality.delete(viewerId)
    else this.sourceQuality.set(viewerId, Math.max(1, Math.min(100, Math.round(quality))))
  }

  /** The quality frames are being captured at for the viewers' report; 0: the device's own. */
  get frameQualityInUse(): number {
    return this.captureWant()?.quality ?? 0
  }

  capturesSince(at: number): readonly { readonly ms: number; readonly named: boolean }[] {
    return this.captured.filter((c) => c.at > at)
  }

  get nameRefusals(): number {
    return this.opts.device.nameRefusals ?? 0
  }

  /** A viewer whose pictures are H.264 now, and nothing else: a name will do for it. */
  takesNames(viewerId: string, takes: boolean): void {
    if (takes && this.viewers.has(viewerId)) this.byName.add(viewerId)
    else this.byName.delete(viewerId)
  }

  /** Every one that listens takes names: no byte of the picture is needed here. */
  private get allByName(): boolean {
    const looking = [...this.viewers].filter((id) => !this.hidden.has(id))
    return looking.length > 0 && this.frameListeners.size === looking.length && looking.every((id) => this.byName.has(id))
  }

  /** What the next frame is captured at; null: the device's own defaults. */
  private captureWant(): CaptureWant | null {
    const video = this.sourceQuality.size > 0
    const most = video ? PIXEL_VIDEO_MAX_SIDE : PIXEL_JPEG_MAX_SIDE
    const maxSide = Math.min(most, this.shownStep() ?? most)
    if (!video) return maxSide === most ? null : { maxSide }
    const named = !this.plain && this.allByName && castTuning().screenByName
    return { quality: Math.max(...this.sourceQuality.values()), maxSide, ...(named ? { named } : {}) }
  }

  /** The step that serves every viewer that looks; null while one of them has not said how large it shows it. */
  private shownStep(): number | null {
    const looking = [...this.viewers].filter((id) => !this.hidden.has(id))
    const sides = looking.map((id) => {
      const view = this.shownBy.get(id)
      return view ? shownSide(this.points, view) : null
    })
    if (sides.length === 0 || sides.includes(null)) return null
    const largest = Math.max(...(sides as number[]))
    return PIXEL_SHOWN_SIDES.find((side) => side >= Math.floor(largest)) ?? PIXEL_VIDEO_MAX_SIDE
  }

  unregisterViewportViewer(id: string): void {
    this.viewers.delete(id)
    this.sourceQuality.delete(id)
    this.byName.delete(id)
    this.shownBy.delete(id)
    this.hidden.delete(id)
    this.viewportCoordinator.unregisterViewer(id)
    this.idleIfUnwatched()
  }

  onViewportState(listener: (state: BrowserViewportState) => void): () => void {
    return this.viewportCoordinator.onState(listener)
  }

  beginAgentViewportActivity(): Promise<() => void> {
    return this.viewportCoordinator.beginAgentActivity()
  }

  get viewport(): { width: number; height: number } {
    return { ...this.points }
  }

  get viewportState(): BrowserViewportState {
    return this.viewportCoordinator.state
  }

  get processId(): number | null {
    return null
  }

  get stopped(): boolean {
    return this.closed
  }

  async stop(): Promise<HeadlessStopResult> {
    if (this.closed) return { pid: null, forced: false }
    this.closed = true
    if (this.dragRelease) clearTimeout(this.dragRelease)
    this.dragRelease = null
    this.cancel?.()
    this.cancel = null
    this.restCancel?.()
    this.restCancel = null
    this.viewportCoordinator.dispose()
    this.statusListeners.clear()
    try {
      await this.opts.device.close?.()
    } catch {
      // Closing a device that already went away is not a failure.
    }
    if (this.rests) this.opts.onRest?.()
    return { pid: null, forced: false }
  }
}
