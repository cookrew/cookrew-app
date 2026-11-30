import { decodeBase64 } from './base64'
import { CAST_CODEC, type VideoChunkMessage } from '../../shared/cast-video'

/**
 * A LIVE VIEW'S H.264, DECODED ON THE PHONE (cast-video-decoder.ts).
 *
 * Deltas depend on the previous chunk. A gap or a failed decoder starts
 * recovery from a key frame. A decoder that is merely behind is reported
 * (onBacklog) and left alone: dropping it cost a new decoder per key frame
 * (~250 ms on a phone), which fell behind again, and nothing was painted (CMHK,
 * 2026-11-30). An acknowledgement means the chunk arrived, so the Mac's pacing
 * measures the line, not the decoder.
 *
 * A browser whose decoder keeps failing (VIDEO_GIVE_UP_AFTER in a row with no
 * picture between: a decoder it says it has and cannot set up, or one the
 * system takes away) gives up, and the view goes back to JPEG.
 *
 * Annex B: the key frame carries its own parameter sets, so the decoder needs
 * only the codec to start, and is set up again at every key frame whose size
 * or codec differs.
 */

export const VIDEO_KEY_REASK_MS = 2000
export const VIDEO_GIVE_UP_AFTER = 3

/** A decoded picture with the frame it stands for. The receiver closes `frame`. */
export interface DecodedPicture<Meta> {
  readonly seq: number
  readonly n: number
  readonly frame: VideoFrame
  /** The picture's size in frame pixels (it may be decoded a pixel smaller: even dimensions). */
  readonly width: number
  readonly height: number
  readonly meta: Meta
}

/** The part of WebCodecs this needs, so it can be tested without a browser. */
export interface DecoderLike {
  readonly state: string
  configure(config: VideoDecoderConfig): void
  decode(chunk: EncodedVideoChunk): void
  close(): void
}

export interface CastVideoDecoderDeps<Meta> {
  readonly onPicture: (picture: DecodedPicture<Meta>) => void
  /** The chain broke: ask the Mac for a key frame. */
  readonly askKey: (backlog: boolean) => void
  /** All chunks through n have reached the phone. */
  readonly ack: (n: number) => void
  readonly onBacklog?: (ms: number, frames: number) => void
  /** This browser cannot decode the view after all: back to JPEG. Called once. */
  readonly giveUp: () => void
  readonly createDecoder?: (init: VideoDecoderInit) => DecoderLike
  readonly createChunk?: (init: EncodedVideoChunkInit) => EncodedVideoChunk
  readonly now?: () => number
}

let support: Promise<boolean> | null = null

/** Can this browser decode the live view's H.264 at a 3x phone's size. Asked once. */
export function canDecodeCastVideo(): Promise<boolean> {
  support ??= (async () => {
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') return false
    try {
      const answer = await VideoDecoder.isConfigSupported({ codec: CAST_CODEC, codedWidth: 1290, codedHeight: 2796 })
      return answer.supported === true
    } catch {
      return false
    }
  })()
  return support
}

export class CastVideoDecoder<Meta> {
  private decoder: DecoderLike | null = null
  private configured: { codec: string; w: number; h: number } | null = null
  private broken: 'gap' | null = 'gap'
  private askedAt: number | null = null
  private expected = 0
  private closed = false
  private failures = 0
  private gaveUp = false
  private readonly waiting = new Map<number, { seq: number; w: number; h: number; meta: Meta; at: number }>()

  constructor(private readonly deps: CastVideoDecoderDeps<Meta>) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  push(chunk: VideoChunkMessage, meta: Meta): void {
    if (this.closed) return
    try {
      if (chunk.n >= this.expected) this.accept(chunk, meta)
    } finally {
      this.deps.ack(chunk.n)
    }
  }

  private accept(chunk: VideoChunkMessage, meta: Meta): void {
    const gap = this.expected !== 0 && chunk.n !== this.expected
    this.expected = chunk.n + 1
    const now = this.now()
    // Behind is reported, never acted on (CMHK, 2026-11-30): a decoder dropped
    // for it set itself up again on the next key (~250 ms on the phone), fell
    // behind on that and was dropped again, and nothing was painted at all.
    this.backlogged(now, 1)
    if (chunk.key) {
      // The decoder it has takes a key of the same size; what it still holds is painted.
      this.ready(chunk)
    } else if (this.broken || gap) {
      this.break()
      return
    }
    const decoder = this.decoder
    if (!decoder || decoder.state !== 'configured') {
      this.failed()
      return
    }
    let data: Uint8Array
    try {
      data = decodeBase64(chunk.data)
    } catch {
      this.break()
      return
    }
    // The timestamp maps decoder output to the corresponding capture metadata.
    this.waiting.set(chunk.n, { seq: chunk.seq, w: chunk.w, h: chunk.h, meta, at: now })
    try {
      decoder.decode(
        (this.deps.createChunk ?? ((init) => new EncodedVideoChunk(init)))({
          type: chunk.key ? 'key' : 'delta',
          timestamp: chunk.n,
          data: data as Uint8Array<ArrayBuffer>
        })
      )
    } catch {
      this.failed()
    }
  }

  /** Frames waiting behind this one (adding=1 for a chunk about to join) and the oldest wait, for the report only. */
  private backlogged(now: number, adding = 0): void {
    const frames = Math.max(0, this.waiting.size + adding)
    const oldest = this.waiting.values().next().value
    const ms = frames > 0 && oldest ? Math.max(0, now - oldest.at) : 0
    this.deps.onBacklog?.(ms, frames)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.waiting.clear()
    this.drop()
  }

  /** A key frame: set the decoder up for it, if its codec or size is not what it was. */
  private ready(chunk: VideoChunkMessage): void {
    const same = this.configured && this.configured.codec === chunk.codec && this.configured.w === chunk.w && this.configured.h === chunk.h
    if (!same || !this.decoder || this.decoder.state !== 'configured') {
      this.drop()
      try {
        const decoder = (this.deps.createDecoder ?? ((init) => new VideoDecoder(init)))({
          output: (frame) => this.output(decoder, frame),
          error: () => {
            if (this.decoder === decoder) this.failed()
          }
        })
        this.decoder = decoder
        decoder.configure({ codec: chunk.codec, optimizeForLatency: true, hardwareAcceleration: 'no-preference' })
        this.configured = { codec: chunk.codec, w: chunk.w, h: chunk.h }
      } catch {
        this.drop()
        return
      }
    }
    this.broken = null
    this.askedAt = null
  }

  private output(decoder: DecoderLike, frame: VideoFrame): void {
    const n = frame.timestamp
    const info = this.waiting.get(n)
    if (this.closed || decoder !== this.decoder || !info) {
      frame.close()
      return
    }
    this.backlogged(this.now(), -1)
    this.waiting.delete(n)
    this.failures = 0
    this.deps.onPicture({ seq: info.seq, n, frame, width: info.w, height: info.h, meta: info.meta })
  }

  /** The decoder gave up: the chunks it held are done with, and the chain starts again at a key frame. */
  private failed(): void {
    this.drop()
    this.failures += 1
    if (this.failures >= VIDEO_GIVE_UP_AFTER && !this.gaveUp) {
      this.gaveUp = true
      this.close()
      this.deps.giveUp()
      return
    }
    this.break()
  }

  /** Ask again when stale deltas keep arriving after the last request. */
  private break(): void {
    this.drop()
    this.broken = 'gap'
    const now = this.now()
    // The first ask in a recovery is free; repeats wait for the lost-ask interval.
    if (this.askedAt === null || now - this.askedAt >= VIDEO_KEY_REASK_MS) {
      this.askedAt = now
      this.deps.askKey(false)
    }
  }

  private drop(): void {
    this.waiting.clear()
    const decoder = this.decoder
    this.decoder = null
    this.configured = null
    if (decoder && decoder.state !== 'closed') {
      try {
        decoder.close()
      } catch {
        // Already closed.
      }
    }
  }
}
