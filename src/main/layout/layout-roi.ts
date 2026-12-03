/**
 * WHAT A LAYOUT LIST CANNOT HOLD, AS H.264 (owner 2026-12-02: H.264 for the ROI only,
 * no JPEG fallback, no picture per frame at all).
 *
 * A frame of any origin, a canvas, a video, an embed: the list has an ROI op
 * (9) for its box, and its pixels come from the card's OWN screencast (the
 * frames the card already streams, headless-chrome.ts · frameListeners), cut
 * to the box and encoded per node in the live view's encoder host
 * (cast-encoder.ts · encodeRegion). Nothing but H.264 chunks goes to the
 * phone (`rvideo`); no picture per tick, no JPEG on the wire.
 *
 * Measured in the spike (section 9): a screencast does not disturb trusted
 * input into another site's frame the way a screenshot does
 * (replica-lane.ts), so frames keep coming while the finger works a captcha.
 *
 *   one encoder per node, at a FIXED size (the whole box at up to 2 picture
 *   px per CSS px, at most LAYOUT_VIDEO_SIDE_MAX a side): only the part on the
 *   Mac's screen is redrawn into it, so scrolling never re-creates it;
 *   a picture whose pixels did not change is not sent (skipSame);
 *   at most LAYOUT_ROI_FAR_FPS while no finger is near, every screencast frame
 *   while one is (`lnear`), the newest frame always wins;
 *   one encode in flight per node; key frames on the first chunk, a phone's
 *   `lkeyframe`, an encoder error and every LAYOUT_ROI_KEY_MS;
 *   sessions: the encoder cap is global and shared with the live view, so this
 *   stream holds at most LAYOUT_ROI_MAX_IDLE (LAYOUT_ROI_MAX_LIVE while a live
 *   view encodes); a node past the budget keeps its placeholder.
 */
import { CAST_CODEC } from '../../shared/cast-video'
import { LAYOUT_VIDEO_MAX, LAYOUT_VIDEO_SIDE_MAX, type LayoutVideo } from '../../shared/layout-wire'
import { CAST_ENCODER_MAX_SESSIONS, type CastEncoderHost, type CastEncoderSession } from '../cast-encoder'
import { jpegSize } from '../jpeg-size'

export const LAYOUT_ROI_FAR_FPS = 8
export const LAYOUT_ROI_KEY_MS = 5000
export const LAYOUT_ROI_MAX_IDLE = CAST_ENCODER_MAX_SESSIONS - 1
export const LAYOUT_ROI_MAX_LIVE = 2
export const LAYOUT_ROI_KBPS = 1000
/** Picture px per CSS px of a stream, at most. */
const DENSITY_MAX = 2
/** The screencast quality asked for while an ROI streams (the encoder's input, never sent). */
export const LAYOUT_ROI_SOURCE_QUALITY = 85

export interface RoiRegion {
  /** The ROI's node (its list entry). */
  readonly id: number
  /** Its box in document CSS px. */
  readonly rect: readonly [number, number, number, number]
}

export interface RoiFrameMeta {
  readonly deviceWidth?: number
  readonly deviceHeight?: number
  readonly scrollOffsetY?: number
}

export interface RoiDeps {
  readonly encoder?: CastEncoderHost
  /** Hear the card's screencast frames; the answer stops listening. */
  readonly frames: (listener: (jpegBase64: string, meta: RoiFrameMeta) => void) => () => void
  /** Ask the card's screencast to be sharp enough to encode from, or let go. */
  readonly preferQuality?: (quality: number | null) => void
  readonly gen: () => number
  readonly send: (video: LayoutVideo) => void
  readonly now?: () => number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

interface Stream {
  readonly session: CastEncoderSession
  readonly w: number
  readonly h: number
  readonly density: number
  needKey: boolean
  lastKeyAt: number
  busy: boolean
}

const even = (value: number): number => Math.max(2, Math.round(value) - (Math.round(value) % 2))

/** The fixed picture size of a box and its density (picture px per CSS px). */
export function roiPictureSize(rect: readonly number[]): { w: number; h: number; density: number } {
  const [, , w, h] = rect
  const density = Math.min(DENSITY_MAX, Math.sqrt((2048 * 1024) / Math.max(1, w * h)), LAYOUT_VIDEO_SIDE_MAX / Math.max(1, w), LAYOUT_VIDEO_SIDE_MAX / Math.max(1, h))
  return { w: Math.min(LAYOUT_VIDEO_SIDE_MAX, even(w * density)), h: Math.min(LAYOUT_VIDEO_SIDE_MAX, even(h * density)), density }
}

/** The part of a box on the Mac's screen: source rect in JPEG px, dest rect in picture px; null when none. */
export function roiCut(
  rect: readonly number[],
  view: { readonly scrollY: number; readonly width: number; readonly height: number; readonly k: number },
  density: number
): { source: [number, number, number, number]; dest: [number, number, number, number] } | null {
  const [x, y, w, h] = rect
  const vy = y - view.scrollY
  const x0 = Math.max(0, x)
  const y0 = Math.max(0, vy)
  const x1 = Math.min(view.width, x + w)
  const y1 = Math.min(view.height, vy + h)
  if (x1 - x0 < 2 || y1 - y0 < 2) return null
  return {
    source: [x0 * view.k, y0 * view.k, (x1 - x0) * view.k, (y1 - y0) * view.k],
    dest: [(x0 - x) * density, (y0 - vy) * density, (x1 - x0) * density, (y1 - y0) * density]
  }
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, Math.max(0, ms))
  return () => clearTimeout(timer)
}

export class LayoutRoi {
  private regions: RoiRegion[] = []
  private streams = new Map<number, Stream>()
  private readonly opening = new Set<number>()
  private seqs = new Map<number, number>()
  private unlisten: (() => void) | null = null
  private nearUntil = 0
  private lastSentAt = 0
  private held: { jpeg: string; meta: RoiFrameMeta } | null = null
  private cancelHeld: (() => void) | null = null
  private scrollY = 0
  private view = { width: 0, height: 0 }
  private gen = -1
  private stopped = false
  private readonly started: number
  private readonly now: () => number
  private readonly schedule: (run: () => void, ms: number) => () => void

  constructor(private readonly deps: RoiDeps) {
    this.now = deps.now ?? Date.now
    this.schedule = deps.schedule ?? defaultSchedule
    this.started = this.now()
  }

  /** The ROIs of the newest list, where the Mac's tab is scrolled, and its viewport. */
  update(regions: readonly RoiRegion[], scrollY: number, view: { width: number; height: number }): void {
    if (this.stopped || !this.deps.encoder) return
    const gen = this.deps.gen()
    if (gen !== this.gen) {
      this.closeAll()
      this.seqs.clear()
      this.gen = gen
    }
    this.scrollY = scrollY
    this.view = view
    this.regions = regions.filter((r) => r.rect[2] >= 8 && r.rect[3] >= 8 && this.onScreen(r.rect)).slice(0, LAYOUT_ROI_MAX_IDLE)
    const ids = new Set(this.regions.map((r) => r.id))
    for (const [id, stream] of this.streams) {
      const region = this.regions.find((r) => r.id === id)
      const size = region ? roiPictureSize(region.rect) : null
      if (!ids.has(id) || !size || size.w !== stream.w || size.h !== stream.h) this.close(id)
    }
    if (this.regions.length > 0 && !this.unlisten) {
      this.unlisten = this.deps.frames((jpeg, meta) => this.onFrame(jpeg, meta))
      this.deps.preferQuality?.(LAYOUT_ROI_SOURCE_QUALITY)
    } else if (this.regions.length === 0 && this.unlisten) {
      this.unlisten()
      this.unlisten = null
      this.deps.preferQuality?.(null)
    }
  }

  /** A finger is in or near an ROI: every frame while it is (and a little after). */
  near(on: boolean): void {
    this.nearUntil = on ? this.now() + 60_000 : this.now() + 1500
  }

  /** The phone's decoder needs a key frame for this node. */
  key(id: number): void {
    const stream = this.streams.get(id)
    if (stream) stream.needKey = true
  }

  stop(): void {
    this.stopped = true
    this.cancelHeld?.()
    this.unlisten?.()
    this.unlisten = null
    if (this.regions.length > 0) this.deps.preferQuality?.(null)
    this.closeAll()
  }

  private onScreen(rect: readonly number[]): boolean {
    const vy = rect[1] - this.scrollY
    return vy + rect[3] > 0 && vy < this.view.height && rect[0] + rect[2] > 0 && rect[0] < this.view.width
  }

  private onFrame(jpeg: string, meta: RoiFrameMeta): void {
    if (this.stopped) return
    this.held = { jpeg, meta }
    const gap = this.now() < this.nearUntil ? 0 : 1000 / LAYOUT_ROI_FAR_FPS
    const wait = this.lastSentAt + gap - this.now()
    if (wait <= 0) return this.encodeHeld()
    if (!this.cancelHeld) this.cancelHeld = this.schedule(() => this.encodeHeld(), wait)
  }

  private encodeHeld(): void {
    this.cancelHeld?.()
    this.cancelHeld = null
    const held = this.held
    this.held = null
    if (!held || this.stopped) return
    this.lastSentAt = this.now()
    const size = jpegSize(Buffer.from(held.jpeg.slice(0, 4096), 'base64'))
    const deviceWidth = held.meta.deviceWidth ?? this.view.width
    if (!size || !(deviceWidth > 0)) return
    const view = {
      scrollY: typeof held.meta.scrollOffsetY === 'number' ? held.meta.scrollOffsetY : this.scrollY,
      width: deviceWidth,
      height: held.meta.deviceHeight ?? this.view.height,
      k: size.width / deviceWidth
    }
    for (const region of this.regions) void this.encodeOne(region, held.jpeg, view)
  }

  private cap(): number {
    return (this.deps.encoder?.stats?.().live ?? 0) > 0 ? LAYOUT_ROI_MAX_LIVE : LAYOUT_ROI_MAX_IDLE
  }

  private async encodeOne(region: RoiRegion, jpeg: string, view: { scrollY: number; width: number; height: number; k: number }): Promise<void> {
    const encoder = this.deps.encoder
    if (!encoder) return
    const size = roiPictureSize(region.rect)
    let stream = this.streams.get(region.id)
    if (!stream) {
      // Counted before the await: nodes of one frame open at once, and every one of them must see the others.
      if (this.streams.size + this.opening.size >= this.cap() || this.opening.has(region.id)) return
      this.opening.add(region.id)
      let ok = false
      try {
        ok = await encoder.supported(CAST_CODEC, size.w, size.h)
      } finally {
        this.opening.delete(region.id)
      }
      if (!ok || this.stopped || this.streams.has(region.id) || this.streams.size >= this.cap()) return
      const session = encoder.open({ codec: CAST_CODEC, bitrate: LAYOUT_ROI_KBPS * 1000, framerate: 30 }, 'roi')
      if (!session || !session.encodeRegion) {
        session?.close()
        return
      }
      stream = { session, w: size.w, h: size.h, density: size.density, needKey: true, lastKeyAt: 0, busy: false }
      this.streams.set(region.id, stream)
    }
    if (stream.busy) return
    const cut = roiCut(region.rect, view, stream.density)
    if (!cut) return
    const gen = this.gen
    const key = stream.needKey || this.now() - stream.lastKeyAt >= LAYOUT_ROI_KEY_MS
    stream.busy = true
    try {
      const chunk = await stream.session.encodeRegion!(jpeg, key, Math.round((this.now() - this.started) * 1000), { width: stream.w, height: stream.h }, { ...cut, skipSame: true })
      if (this.stopped || gen !== this.gen || this.streams.get(region.id) !== stream || chunk === null) return
      if (chunk.data.length > LAYOUT_VIDEO_MAX) {
        stream.needKey = true
        return
      }
      if (chunk.key) {
        stream.lastKeyAt = this.now()
        stream.needKey = false
      }
      const seq = (this.seqs.get(region.id) ?? 0) + 1
      this.seqs.set(region.id, seq)
      this.deps.send({ t: 'rvideo', gen, id: region.id, seq, w: stream.w, h: stream.h, key: chunk.key, rect: region.rect, data: chunk.data })
    } catch (error) {
      if (this.stopped) return
      console.error('A layout stream ROI encoder failed; its node keeps its placeholder:', error)
      this.close(region.id)
    } finally {
      stream.busy = false
    }
  }

  private close(id: number): void {
    const stream = this.streams.get(id)
    this.streams.delete(id)
    stream?.session.close()
  }

  private closeAll(): void {
    for (const id of [...this.streams.keys()]) this.close(id)
  }
}
