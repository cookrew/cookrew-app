import type { MapContext } from '../shared/cast-input'
import { VIDEO_FRAME_TYPE } from '../shared/cast-video'
import type { CastEncoderSession, EncodedChunk } from './cast-encoder'
import type { OutboundFrame } from './cast-viewer'
import { LineEstimate, type SentChunk } from './cast-line-estimate'

/**
 * The newest picture, not the oldest chunk (cast-video-out.ts).
 *
 * A capture that has not been encoded is dropped when a newer one arrives or
 * the viewer's input reaches the page. An encoded chunk still waiting for
 * transport credit is dropped on input too, because it would otherwise send a
 * stale reference first; the next chunk then starts a key frame. Chunks already
 * handed to the transport keep their credit, so recovery never floods the line.
 *
 * Flight is capped by one measured round trip of bytes, the wait for its acknowledgement included (floor VIDEO_WINDOW_MIN,
 * ceiling VIDEO_WINDOW_MAX). A key or a chunk larger than the cap goes alone.
 * The HTTP relay's batched acknowledgement POSTs need its older, larger pacing
 * window for passive motion; input and sharpening always use the tight cap.
 */
export const VIDEO_WINDOW_MIN = 16 * 1024
export const VIDEO_WINDOW_START = 96 * 1024
export const VIDEO_WINDOW_MAX = 512 * 1024
const MAX_INFLIGHT_MS = 4000
const RELAY_MIN_INFLIGHT_MS = 800
const UNKNOWN_RTT_MS = 250
/** Headroom over speed x round trip in the tight budget, so it can find a faster line (BBR's probe gain). */
const TIGHT_CWND_GAIN = 1.25
const MAX_REPORTED_COUNT = 100_000
/** An unacknowledged chunk stops counting after this many of the fastest round trips lately, within [VIDEO_ACK_TIMEOUT_MS, 2x that]. */
const LOST_AFTER_RTTS = 2.5
/** Measurements kept between reports, at most: a viewer whose reports never come must not grow them forever. */
const MEASURED_MAX = 1000
/** Chunks in flight whatever their size: a run of tiny refreshes is no reason to send forty. */
export const VIDEO_WINDOW_MAX_CHUNKS = 24
/**
 * On a long line the cap grows to what a 30 fps page sends in CHUNK_CAP_RTTS of
 * its round trip, up to VIDEO_WINDOW_MAX_CHUNKS_LONG. At 24 a caret and its
 * sharpening refreshes filled it on a 2 s line, and capped there a few hundred
 * bytes a second read as the line's speed (owner 2026-11-25, "帧率也很低").
 */
export const VIDEO_WINDOW_MAX_CHUNKS_LONG = 96
const SOURCE_FPS = 30
const CHUNK_CAP_RTTS = 1.5
/** An acknowledgement this late was lost: the chunk stops counting against the window. */
export const VIDEO_ACK_TIMEOUT_MS = 2500
/**
 * Up to this many refreshes of a picture at rest, ended early once one comes
 * back smaller than VIDEO_REFRESH_SETTLED_BYTES: the encoder has nothing left
 * to add. Measured 11-24 on real Chrome: two fixed refreshes left one run of
 * three 5.3 levels (of 255) from its source, its last refresh still 15 KB.
 */
export const VIDEO_REFRESHES = 4
export const VIDEO_REFRESH_SETTLED_BYTES = 1500
export const VIDEO_REFRESH_MS = 150
/**
 * Key frames a viewer asks for come at most this often. A key frame is the
 * dearest thing to make (~250 KB at 2x) and `vkey` is any paired device's to
 * send; a phone whose chain broke waits this long at most, dropping deltas.
 */
export const VIDEO_KEY_MIN_MS = 1000
/**
 * An encode that has not answered by now never will: the viewer goes back to
 * JPEG rather than stay on its last picture (review 11-24). The first is
 * longer: setting the encoder up took ~3 s on real Chrome.
 */
export const VIDEO_ENCODE_TIMEOUT_MS = 5000
export const VIDEO_FIRST_ENCODE_TIMEOUT_MS = 10_000
/** Within one revision a picture this much larger or smaller is a new size, not jitter. */
const SIZE_JITTER_PX = 4

/** One stretch of the sender's measurements and counts (cast-viewer.ts writes them into the report). */
export interface VideoMeasured {
  readonly encodeMs: number[]
  readonly waitMs: number[]
  readonly ackMs: number[]
  readonly windowKB: number
  readonly keyAsks: number
  readonly keyFrames: number
  readonly writeOffs: number
  readonly lineResets: number
  readonly staleDrops: number
  readonly inputResyncs: number
  /** The line estimate as it stood at the report: 0 while nothing is known. */
  readonly speedKBps: number
  readonly rttMs: number
  readonly gain: number
  /** The encoder's aim now, kbps; absent when the viewer was opened with none. */
  readonly aimKbps?: number
}

export interface VideoOutDeps {
  readonly session: CastEncoderSession
  readonly codec: string
  /** Acknowledgements come back through the HTTP relay in batched POSTs. */
  readonly ackPosts?: boolean
  /** A message to the viewer, in order (the sink's sendControl). */
  readonly send: (message: Record<string, unknown>) => void
  /** May the line take more now, and a call back when it can (the sink's own backpressure). */
  readonly ready: () => boolean
  readonly onceReady: (callback: () => void) => void
  /** A chunk for this picture went out: the viewer's frame context is now this one. */
  readonly delivered: (frame: OutboundFrame, context: MapContext, bytes: number, made?: { readonly width: number; readonly height: number }) => void
  /** The encoder failed: the viewer goes back to JPEG. */
  readonly failed: (error: unknown) => void
  readonly now?: () => number
  /**
   * What the encoder was opened to aim for. With a session that can change its
   * aim (CastEncoderSession.rate), the aim follows the line (adaptRate); without
   * one, only the window paces it, as before.
   */
  readonly aim?: { readonly bitrate: number; readonly framerate: number }
}

/**
 * THE ENCODER'S AIM FOLLOWS THE LINE. The window alone (above) slows a slow
 * line down to fewer frames, but each one is still encoded for the first
 * aim: on a 1 Mbps line a 4 Mbps aim made 50-130 KB scroll frames that took a
 * second each, where a lower aim makes more, smaller ones (Alma's WebRTC does
 * the same with its congestion control). The aim is a share of the measured
 * speed, never above what the viewer opened with nor below VIDEO_RATE_MIN_BPS,
 * changed at most once a VIDEO_RATE_EVERY_MS and only by a real step.
 */
export const VIDEO_RATE_SHARE = 0.7
export const VIDEO_RATE_MIN_BPS = 250_000
/**
 * A phone's page is small enough for less: 368x638 of text scrolling at 150 kbps loses 2 dB to 250 and no
 * picture (VideoToolbox, 2026-12-27; at 100, 7 dB), and a 20 KB/s line draws 8 pictures a second of it, not 4.
 * In bits a second for each pixel, as VIDEO_SHARP_ON: a larger page would have pictures dropped, and keeps the 250.
 */
export const VIDEO_RATE_SMALL_MIN_BPS = 150_000
export const VIDEO_RATE_MIN_PER_PIXEL = 0.64
export const VIDEO_RATE_EVERY_MS = 1000
export const VIDEO_RATE_STEP = 0.2
/** Below this aim, frames are fewer and sharper: 15 a second, not 30. */
export const VIDEO_RATE_SLOW_BPS = 1_000_000

/**
 * A PICTURE SHARPER THAN ITS AIM CAN CARRY IS ENCODED AT THE PAGE'S OWN SIZE. A
 * page of text at 2x scrolling (368x638, 10 a second, VideoToolbox, 2026-12-27):
 * at 250 and 400 kbps the encoder has no coarser picture to make and drops
 * three and two of every four; at 560 and 800 it drops none. At 1x it drops
 * none from 250 up. So the measure is bits a second for each pixel: below
 * VIDEO_SHARP_OFF the picture goes at 1x, from VIDEO_SHARP_ON sharp again; a
 * change is a key frame, so the two differ. The viewer is told the picture's
 * size as captured: its input is aimed in it.
 */
export const VIDEO_SHARP_ON = 0.6
export const VIDEO_SHARP_OFF = 0.48

/** The most scale a page of this size may have for an encoder opened at `bitrate` to carry it, in half steps, never under 1. */
export function carriedScale(width: number, height: number, bitrate: number): number {
  if (!(width > 0) || !(height > 0)) return 1
  return Math.max(1, Math.floor(Math.sqrt(bitrate / VIDEO_SHARP_ON / (width * height)) * 2) / 2)
}

/** The aim for a line of this speed (bytes a second), for an encoder opened at `aim` and pictures of `pixels`. */
export function aimFor(bytesPerSecond: number, aim: { bitrate: number; framerate: number }, pixels = Infinity): { bitrate: number; framerate: number } {
  const least = Math.min(VIDEO_RATE_MIN_BPS, Math.max(VIDEO_RATE_SMALL_MIN_BPS, pixels * VIDEO_RATE_MIN_PER_PIXEL))
  const bitrate = Math.round(Math.min(aim.bitrate, Math.max(least, bytesPerSecond * 8 * VIDEO_RATE_SHARE)))
  return { bitrate, framerate: bitrate < VIDEO_RATE_SLOW_BPS ? Math.min(aim.framerate, 15) : aim.framerate }
}

interface Picture {
  readonly frame: OutboundFrame
  readonly context: MapContext
  readonly at: number
  readonly refresh: boolean
}

interface PreparedChunk {
  readonly picture: Picture
  readonly chunk: EncodedChunk
  readonly width: number
  readonly height: number
  /** The size it was encoded at (VIDEO_SHARP_OFF). */
  readonly made: { readonly width: number; readonly height: number }
  readonly bytes: number
}

const EMPTY_COUNTS = { keyAsks: 0, keyFrames: 0, writeOffs: 0, lineResets: 0, staleDrops: 0, inputResyncs: 0 }

export class VideoOut {
  private pending: Picture | null = null
  private last: Picture | null = null
  private encoding: Picture | null = null
  private prepared: PreparedChunk | null = null
  private discardEncoding = false
  private awaitingCapture = false
  private lastInputAt: number | null = null
  private lastKeyNumber = 0
  private ignoreSamplesThrough = 0
  private needKey = true
  private closed = false
  private count = 0
  private refreshes = 0
  private waitingReady = false
  private readonly inFlight = new Map<number, SentChunk>()
  /** When the last key frame went out; null before the first, which never waits. */
  private lastKeyAt: number | null = null
  /** The size pictures are encoded at in this viewport revision: the largest seen, so a two-row jitter is no new size. */
  private canvas: { revision: number; width: number; height: number } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private freshTimer: ReturnType<typeof setTimeout> | null = null
  private readonly started: number
  /** Bytes the phone may have unacknowledged; learned from how long acknowledgements take. */
  private relayWindow = VIDEO_WINDOW_START
  private lastDeltaBytes = 0
  /** The line's speed and round trip, from the phone's acknowledgements. */
  private line = new LineEstimate()
  /**
   * What the pacing did this stretch, for the viewer's report (owner 2026-11-26: a desktop-sized page fell
   * to the window floor on the phone, and the simulation did not show why). Counts only, no addresses.
   */
  private counted = EMPTY_COUNTS
  /** The current estimate's forgets already counted. */
  private forgetsCounted = 0
  /** What this stretch measured, for the viewer's report (cast-stats-log.ts). */
  private measured = { encodeMs: [] as number[], waitMs: [] as number[], ackMs: [] as number[] }
  /** The encoder's aim now, when it has been changed (adaptRate); when it last was. */
  private aimed: { bitrate: number; framerate: number } | null = null
  private aimedAt = Number.NEGATIVE_INFINITY
  /** Pictures go at the page's own size: the aim cannot carry them sharp (VIDEO_SHARP_OFF). */
  private coarse = false
  /** The pixels of the last picture sent, as it was encoded; no small page until one went. */
  private madePixels = Infinity

  /** The aim the encoder has now: the one it was opened with until the line changed it. */
  get aimNow(): { bitrate: number; framerate: number } | null {
    return this.aimed ?? (this.deps.aim ? { ...this.deps.aim } : null)
  }

  /** The encoder's aim follows the measured line (VIDEO_RATE_SHARE). */
  private adaptRate(now: number): void {
    const aim = this.deps.aim
    const session = this.deps.session
    if (!aim || !session.rate || now - this.aimedAt < VIDEO_RATE_EVERY_MS) return
    const speed = this.line.bytesPerSecond
    if (!(speed > 0)) return
    const next = aimFor(speed, aim, this.madePixels)
    const current = this.aimed ?? aim
    if (Math.abs(next.bitrate - current.bitrate) / current.bitrate < VIDEO_RATE_STEP && next.framerate === current.framerate) return
    this.aimed = next
    this.aimedAt = now
    session.rate(next.bitrate, next.framerate)
  }

  constructor(private readonly deps: VideoOutDeps) {
    this.started = this.now()
  }

  /**
   * A first chunk has gone out. Until then no JPEG goes either, for KEY_WAIT_MS
   * at most (cast-viewer.ts · keyAwaited): the app's encoder has its key frame in
   * 40 ms, 0.8 s the first time, and a JPEG on the line before it only delays it.
   */
  get flowing(): boolean {
    return this.count > 0
  }

  /** A clock that only goes forward: encoder timestamps are made from it. */
  private now(): number {
    return (this.deps.now ?? (() => performance.now()))()
  }

  /** The newest picture from the screencast. */
  offer(frame: OutboundFrame, context: MapContext): void {
    if (this.closed) return
    const last = this.last
    const same = last !== null && last.frame.base64 === frame.base64 && last.frame.meta.revision === frame.meta.revision
    if (same && !this.pending && !this.prepared && !this.awaitingCapture && !this.needKey &&
        this.refreshes >= VIDEO_REFRESHES && !this.encoding) {
      // Chrome's heartbeat. The line is alive and the picture is already sharp.
      this.deps.send({ t: 'same', seq: frame.seq, revision: frame.meta.revision })
      this.deps.delivered(frame, context, 0)
      return
    }
    const refresh = same && !this.awaitingCapture
    if (this.freshTimer) clearTimeout(this.freshTimer)
    this.freshTimer = null
    this.awaitingCapture = false
    if (this.pending) this.countFreshness('staleDrops')
    this.pending = { frame, context, at: this.now(), refresh }
    this.clearRefresh()
    this.pump()
  }

  /** The viewer's input is being dispatched. Wait for a later capture. */
  input(): void {
    if (this.closed) return
    const now = this.now()
    const rtt = this.freshnessMs()
    this.lastInputAt = now
    this.clearRefresh()
    this.awaitingCapture = true
    this.armFreshFallback(rtt)
    if (this.pending) this.countFreshness('staleDrops')
    this.pending = null

    // A chunk normally takes one RTT to be acknowledged. Another RTT without
    // its receipt is evidence of an old queue, even if the estimate is stale:
    // only then is what is encoded thrown away and the view resynced by a key.
    // An encoded delta otherwise goes out: it is a few KB, and a key frame on
    // every input cost the phone a new decoder (~250 ms) and the line far more
    // than the deltas it replaced (CMHK, 2026-11-30).
    const delayed = [...this.inFlight].some(([n, sent]) => n > this.lastKeyNumber && now - sent.at > 2 * rtt)
    if (!delayed) return
    if (this.encoding && !this.discardEncoding && !this.needKey) {
      this.discardEncoding = true
      this.countFreshness('staleDrops')
    }
    if (this.prepared) {
      this.prepared = null
      this.countFreshness('staleDrops')
    }
    this.requireInputKey()
  }

  private freshnessMs(): number {
    return Math.min(MAX_INFLIGHT_MS, this.line.roundTripMs || UNKNOWN_RTT_MS)
  }

  /** Put the last picture back on its way. A click that changes nothing may draw no capture. */
  private armFreshFallback(rtt: number): void {
    if (this.freshTimer) clearTimeout(this.freshTimer)
    this.freshTimer = setTimeout(() => {
      this.freshTimer = null
      if (this.closed || !this.awaitingCapture) return
      this.awaitingCapture = false
      if (!this.pending && !this.prepared && !this.encoding && this.last) {
        this.pending = { ...this.last, at: this.now(), refresh: true }
      }
      this.pump()
    }, Math.min(MAX_INFLIGHT_MS, Math.max(500, rtt * 2)))
  }

  private requireInputKey(): void {
    if (!this.needKey) this.countFreshness('inputResyncs')
    this.needKey = true
  }

  private countFreshness(kind: 'staleDrops' | 'inputResyncs'): void {
    this.addCount(kind)
  }

  private addCount(kind: keyof typeof EMPTY_COUNTS, by = 1): void {
    this.counted = { ...this.counted, [kind]: Math.min(MAX_REPORTED_COUNT, this.counted[kind] + by) }
  }

  /**
   * The phone has this chunk and every one before it. One sample per
   * acknowledgement, from its newest chunk: the older ones it covers waited for
   * the acknowledgement to be sent (on the relay, behind a POST), and read as
   * slow they would look like a queue that is not there (review 11-24).
   */
  ack(n: number): void {
    if (n > this.count) return
    const newest = this.inFlight.get(n)
    let acked = 0
    for (const [sent, info] of this.inFlight) {
      if (sent > n) break
      if (sent > this.ignoreSamplesThrough) acked += info.bytes
      this.inFlight.delete(sent)
    }
    if (newest && n > this.ignoreSamplesThrough) this.learn(newest, acked)
    // ANY acknowledgement says the phone is there, one for a chunk already written off or cleared by a key
    // frame asked for included. Ignored, such a phone read as silent while it acknowledged, every chunk was
    // written off before its acknowledgement came, and the sender poured into a line it had stopped measuring
    // (review 2026-11-25: a 33 s queue after a network change).
    else this.line.heard(this.now())
    this.pump()
  }

  /** Bound the estimated serialization delay to one round trip of bytes. */
  private learn(newest: SentChunk, acked: number): void {
    const now = this.now()
    this.measure('ackMs', now - newest.at)
    this.line.acked(now, newest, acked)
    if (!this.deps.ackPosts || this.line.bytesPerSecond <= 0) return
    // The passive HTTP relay needs credit for batched acknowledgements and
    // room to discover the line rate. Interaction and sharpening use the cap below.
    const budgetMs = (this.line.roundTripMs + this.line.ackGapMs(now)) * this.line.gain
    const duration = Math.min(MAX_INFLIGHT_MS, Math.max(RELAY_MIN_INFLIGHT_MS, budgetMs))
    const startupCap = this.line.gain > 1 && this.line.lastRoundBytes > 0 ? 2 * this.line.lastRoundBytes : Infinity
    const bytes = Math.round(this.line.bytesPerSecond * duration / 1000)
    this.relayWindow = Math.max(VIDEO_WINDOW_MIN, Math.min(VIDEO_WINDOW_MAX, startupCap, bytes))
  }

  private measure(kind: 'encodeMs' | 'waitMs' | 'ackMs', value: number): void {
    const list = this.measured[kind]
    list.push(value)
    if (list.length > MEASURED_MAX) list.splice(0, list.length - MEASURED_MAX)
  }

  /**
   * The window now, in bytes (for tests and the viewer's report). The tight budget is the line's speed x round
   * trip times the line's startup gain while it is still being found, and TIGHT_CWND_GAIN after: the speed is
   * measured from acknowledgements this window paces, so a window of exactly speed x round trip can never
   * measure more than it already allows. It locked the direct link at its 16 KB floor and 1-3 fps on CMHK
   * (owner, 2026-11-30), slower than the relay. 1.25 (BBR's probe gain) finds the line with ~0.1 s of queue
   * in the line simulator; 2 drew no more frames there and kept ~0.3 s queued.
   *
   * The round trip is the fastest one, and the typical acknowledgement comes later by the gap between two: on the
   * relay they leave one POST at a time. Left out, a finger's window came to less than one such round and the
   * speed measured under it fell to 14 KB/s on a relay that took a 59 KB key frame in under a second (12-25).
   */
  get windowBytes(): number {
    if (!this.tightBudget(this.now())) return this.relayWindow
    const gain = Math.max(TIGHT_CWND_GAIN, this.line.gain)
    const roundMs = Math.min(MAX_INFLIGHT_MS, this.freshnessMs() + this.line.ackGapMs(this.now()))
    const bytes = Math.floor(this.line.bytesPerSecond * gain * roundMs / 1000)
    return Math.min(VIDEO_WINDOW_MAX, Math.max(VIDEO_WINDOW_MIN, bytes))
  }

  private tightBudget(now: number): boolean {
    return !this.deps.ackPosts || this.prepared?.picture.refresh === true || this.pending?.refresh === true ||
      (this.lastInputAt !== null && now - this.lastInputAt < this.freshnessMs())
  }

  /** Chunks unacknowledged at most: VIDEO_WINDOW_MAX_CHUNKS, more on a line whose round trip needs them. */
  private maxChunks(): number {
    const needed = Math.ceil((this.line.roundTripMs / 1000) * SOURCE_FPS * CHUNK_CAP_RTTS)
    return Math.min(VIDEO_WINDOW_MAX_CHUNKS_LONG, Math.max(VIDEO_WINDOW_MAX_CHUNKS, needed))
  }

  /** When an unacknowledged chunk stops counting: a few of the fastest round trips lately, within [VIDEO_ACK_TIMEOUT_MS, 2x that]. */
  private lostAfter(): number {
    const took = this.line.tookMs(this.now())
    if (took.length === 0) return VIDEO_ACK_TIMEOUT_MS
    return Math.min(2 * VIDEO_ACK_TIMEOUT_MS, Math.max(VIDEO_ACK_TIMEOUT_MS, Math.min(...took) * LOST_AFTER_RTTS))
  }

  /** The median acknowledgement round trip of the last ten seconds (0 before any): the line, for cast-profile.ts. */
  ackP50(): number {
    const recent = this.line.tookMs(this.now())
    if (recent.length === 0) return 0
    recent.sort((a, b) => a - b)
    return Math.round(recent[Math.min(recent.length - 1, Math.floor(recent.length / 2))])
  }

  /** What this stretch measured, then a fresh one: encode time, how long a picture waited, acknowledgement round trips. */
  takeMeasured(): VideoMeasured {
    this.countForgets()
    const out = {
      ...this.measured,
      ...this.counted,
      windowKB: Math.round(this.windowBytes / 1024),
      speedKBps: Math.round(this.line.bytesPerSecond / 1024),
      rttMs: Math.round(this.line.roundTripMs),
      gain: this.line.gain,
      ...(this.aimNow ? { aimKbps: Math.round(this.aimNow.bitrate / 1000) } : {})
    }
    this.measured = { encodeMs: [], waitMs: [], ackMs: [] }
    this.counted = EMPTY_COUNTS
    return out
  }

  /** The estimate's own line forgets (a new network) since last counted, into this stretch's resets. */
  private countForgets(): void {
    this.addCount('lineResets', this.line.forgets - this.forgetsCounted)
    this.forgetsCounted = this.line.forgets
  }

  /** The phone's chain broke: the next chunk starts it again. */
  keyAsked(backlog = false): void {
    this.needKey = true
    const newest = this.prepared?.picture ?? this.encoding ?? this.last
    this.prepared = null
    this.addCount('keyAsks')
    if (!backlog) {
      // A reconnect may bring a different line. A slow decoder leaves the estimate intact.
      this.countForgets()
      this.addCount('lineResets')
      this.forgetsCounted = 0
      this.relayWindow = Math.min(this.relayWindow, VIDEO_WINDOW_START)
      this.line = new LineEstimate()
      // A new line may be faster: back to the opening aim until it is measured again.
      if (this.aimed && this.deps.aim && this.deps.session.rate) {
        this.aimed = null
        this.aimedAt = Number.NEGATIVE_INFINITY
        this.deps.session.rate(this.deps.aim.bitrate, this.deps.aim.framerate)
      }
      // Keep charging transport credit during recovery. Samples from the old line are stale.
      this.ignoreSamplesThrough = this.count
    }
    if (!this.pending && newest && !this.awaitingCapture) {
      this.pending = { ...newest, at: this.now(), refresh: false }
    }
    this.pump()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.pending = null
    this.prepared = null
    this.last = null
    if (this.timer) clearTimeout(this.timer)
    this.clearRefresh()
    if (this.freshTimer) clearTimeout(this.freshTimer)
    this.freshTimer = null
    this.timer = null
    this.deps.session.close()
  }

  private clearRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    this.refreshTimer = null
  }

  private pump(): void {
    if (this.closed || this.encoding || (!this.pending && !this.prepared)) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = this.now()
    const lostAfter = this.lostAfter()
    const heard = (sent: SentChunk): number => Math.max(sent.at, this.line.lastAckAt)
    // Slow acknowledgements still count. Only silence can expire the old credit.
    for (const [n, sent] of this.inFlight) {
      if (now - heard(sent) < lostAfter) continue
      this.inFlight.delete(n)
      this.addCount('writeOffs')
    }
    const bytes = [...this.inFlight.values()].reduce((sum, sent) => sum + sent.bytes, 0)
    const window = this.windowBytes
    if (this.flightFull(bytes, window, now)) {
      const oldest = Math.min(...[...this.inFlight.values()].map(heard))
      this.wakeAfter(Math.max(10, oldest + lostAfter - now))
      return
    }
    const keyWait = this.needKey && this.lastKeyAt !== null ? this.lastKeyAt + VIDEO_KEY_MIN_MS - now : 0
    if (keyWait > 0) {
      this.wakeAfter(keyWait)
      return
    }
    if (!this.deps.ready()) {
      if (this.waitingReady) return
      this.waitingReady = true
      this.deps.onceReady(() => {
        this.waitingReady = false
        this.pump()
      })
      return
    }
    if (this.prepared) {
      const prepared = this.prepared
      this.prepared = null
      this.send(prepared, bytes, window)
      this.pump()
    } else if (this.pending) {
      const picture = this.pending
      this.pending = null
      this.measure('waitMs', now - picture.at)
      this.encode(picture)
    }
  }

  private flightFull(bytes: number, window: number, now: number): boolean {
    if (this.inFlight.size === 0) return false
    if (this.needKey || this.line.probeDue(now) || this.inFlight.size >= this.maxChunks() || bytes >= window) return true
    if (!this.tightBudget(now)) return false
    // Reserve the last delta's size during input to avoid encoding a reference
    // that would sit behind the window and have to be discarded at the next input.
    const reserve = this.lastInputAt !== null && now - this.lastInputAt < this.freshnessMs() ? this.lastDeltaBytes : 0
    return bytes + (this.prepared?.bytes ?? reserve) > window
  }

  private wakeAfter(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      this.pump()
    }, ms)
  }

  /** The size a picture is encoded at: its own, or the page's while the aim cannot carry it sharp. */
  private encodedSize(frame: OutboundFrame, size: { width: number; height: number }): { width: number; height: number } {
    const perPixel = (this.aimNow?.bitrate ?? Infinity) / (size.width * size.height)
    this.coarse = perPixel < (this.coarse ? VIDEO_SHARP_ON : VIDEO_SHARP_OFF)
    const page = frame.meta.deviceWidth
    const scale = frame.size && page ? frame.size.width / page : 1
    if (!this.coarse || !(scale > 1) || !this.deps.session.encodeRegion) return size
    // Even sides, as the encoder makes them: the picture must fill its canvas.
    const side = (px: number): number => Math.max(2, 2 * Math.floor(px / scale / 2))
    return { width: side(size.width), height: side(size.height) }
  }

  private encode(picture: Picture): void {
    const { frame } = picture
    if (!frame.size) return this.pump()
    const size = this.canvasFor(frame.meta.revision, frame.size)
    this.encoding = picture
    this.discardEncoding = false
    const key = this.needKey
    const encodeStart = this.now()
    this.adaptRate(encodeStart)
    const timestamp = Math.max(0, Math.round((encodeStart - this.started) * 1000))
    const made = this.encodedSize(frame, size)
    const { session } = this.deps
    const encoded = made === size || !session.encodeRegion
      ? session.encode(frame.base64, key, timestamp, size)
      : session.encodeRegion(frame.base64, key, timestamp, made, { source: [0, 0, size.width, size.height], dest: [0, 0, made.width, made.height], skipSame: false })
    const limit = this.count === 0 ? VIDEO_FIRST_ENCODE_TIMEOUT_MS : VIDEO_ENCODE_TIMEOUT_MS
    let watchdog: ReturnType<typeof setTimeout> | null = null
    const hung = new Promise<never>((_, reject) => {
      watchdog = setTimeout(() => reject(new Error(`the H.264 encoder did not answer in ${limit} ms`)), limit)
    })
    Promise.race([encoded, hung])
      .finally(() => {
        if (watchdog) clearTimeout(watchdog)
      })
      .then(
        (chunk) => {
          this.encoding = null
          if (this.closed) return
          this.measure('encodeMs', this.now() - encodeStart)
          if (chunk && !this.discardEncoding && (!this.needKey || chunk.key)) {
            const bytes = Math.floor((chunk.data.length * 3) / 4)
            this.prepared = { picture, chunk, ...size, made, bytes }
          }
          this.pump()
        },
        (error: unknown) => {
          this.encoding = null
          if (!this.closed) this.deps.failed(error)
        }
      )
  }

  private send(prepared: PreparedChunk, unacknowledged: number, window: number): void {
    const { picture, chunk, width, height, made, bytes } = prepared
    const { frame } = picture
    const n = ++this.count
    const now = this.now()
    const limit = { chunks: this.inFlight.size, maxChunks: this.maxChunks(), key: chunk.key }
    // Budget-limited sharpening is app-limited for rate discovery on the relay.
    const estimateWindow = this.deps.ackPosts ? this.relayWindow : window
    this.inFlight.set(n, this.line.sent(now, bytes, unacknowledged, estimateWindow, limit))
    if (chunk.key) {
      this.addCount('keyFrames')
      this.needKey = false
      this.lastKeyAt = now
      this.lastKeyNumber = n
    }
    this.deps.send({
      t: VIDEO_FRAME_TYPE,
      seq: frame.seq,
      n,
      key: chunk.key,
      codec: this.deps.codec,
      w: width,
      h: height,
      data: chunk.data,
      meta: frame.meta
    })
    this.madePixels = made.width * made.height
    this.deps.delivered(frame, picture.context, bytes, made)
    const repeat = this.last !== null && this.last.frame.base64 === frame.base64
    if (!repeat) this.refreshes = 0
    else this.refreshes = bytes < VIDEO_REFRESH_SETTLED_BYTES ? VIDEO_REFRESHES : this.refreshes + 1
    if (!chunk.key && !picture.refresh) this.lastDeltaBytes = bytes
    this.last = picture
    this.scheduleRefresh()
  }

  /**
   * The size to encode this picture at. Measured 11-24: within one viewport
   * revision a resting screencast alternated 780x1400 and 780x1398, and every
   * change of size set the encoder up again with a key frame of ~265 KB. A new
   * revision starts over; within one, the largest picture seen stands.
   */
  private canvasFor(revision: number, size: { width: number; height: number }): { width: number; height: number } {
    const kept = this.canvas
    const jitter =
      kept !== null &&
      Math.abs(size.width - kept.width) <= SIZE_JITTER_PX &&
      Math.abs(size.height - kept.height) <= SIZE_JITTER_PX
    if (!kept || kept.revision !== revision || !jitter) {
      // A new revision, or a picture really another size: drawn into the corner of
      // the old one it would leave stale content around it and taps would miss.
      this.canvas = { revision, ...size }
    } else if (size.width > kept.width || size.height > kept.height) {
      this.canvas = { revision, width: Math.max(size.width, kept.width), height: Math.max(size.height, kept.height) }
    }
    const { width, height } = this.canvas as { width: number; height: number }
    return { width, height }
  }

  /** The picture stopped changing: encode it again, a few times, to bring it up to full quality. */
  private scheduleRefresh(): void {
    this.clearRefresh()
    if (this.refreshes >= VIDEO_REFRESHES || this.awaitingCapture) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      if (this.closed || this.pending || this.awaitingCapture || !this.last) return
      this.pending = { ...this.last, at: this.now(), refresh: true }
      this.pump()
    }, VIDEO_REFRESH_MS)
  }
}
