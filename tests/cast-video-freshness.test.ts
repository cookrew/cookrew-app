import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIDEO_KEY_MIN_MS, VIDEO_REFRESH_MS, VIDEO_WINDOW_MIN, VideoOut } from '../src/main/cast-video-out'
import type { EncodedChunk } from '../src/main/cast-encoder'
import type { OutboundFrame } from '../src/main/cast-viewer'
import { CastStatsMeter } from '../src/renderer/src/cast-stats-meter'
import { CastVideoDecoder } from '../src/renderer/src/cast-video-decoder'
import { sanitizeCastStats } from '../src/shared/cast-stats'
import { CAST_CODEC } from '../src/shared/cast-video'

const context = { displayScale: 1, viewportWidth: 390, viewportHeight: 700 }
const picture = (seq: number): OutboundFrame => ({
  seq,
  base64: `picture-${seq}`,
  bytes: Buffer.from([seq]),
  size: { width: 390, height: 700 },
  meta: { displayScale: 1, pageScaleFactor: 1, mobile: true, revision: 1 }
})

function sender() {
  const calls: { picture: string; key: boolean; answer: (chunk: EncodedChunk) => void }[] = []
  const sent: Record<string, unknown>[] = []
  let ready = true
  let drained: (() => void) | undefined
  const video = new VideoOut({
    session: {
      encode: (picture, key) => new Promise((answer) => calls.push({ picture, key, answer })),
      close: () => undefined
    },
    codec: CAST_CODEC,
    send: (message) => sent.push(message),
    ready: () => ready,
    onceReady: (callback) => { drained = callback },
    delivered: () => undefined,
    failed: (error) => { throw error },
    now: Date.now
  })
  const answer = async (kb = 8): Promise<void> => {
    const call = calls.at(-1)
    if (!call) throw new Error('No encode to finish')
    call.answer({ data: 'A'.repeat(Math.ceil((kb * 1024 * 4) / 3)), key: call.key })
    await vi.advanceTimersByTimeAsync(0)
  }
  return {
    video, calls, sent, answer,
    offer: (seq: number) => video.offer(picture(seq), context),
    block: () => { ready = false },
    drain: () => { ready = true; drained?.() }
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('input freshness on the H.264 sender', () => {
  it('replaces pending pictures during a long queue and sends one fresh key without bypassing transport credit', async () => {
    const s = sender()
    s.offer(1)
    await s.answer(16)
    s.offer(2)
    vi.advanceTimersByTime(250)
    s.video.ack(1)
    // Two 8 KB deltas fill the learned 16 KB window.
    await s.answer()
    s.offer(3)
    await s.answer()
    s.offer(4)
    s.offer(5)
    vi.advanceTimersByTime(1001)
    s.video.input()
    s.offer(6)
    s.video.input()
    s.offer(7)
    expect(s.sent.map((frame) => frame.seq)).toEqual([1, 2, 3])
    expect(s.calls).toHaveLength(3)
    s.video.ack(3)
    expect(s.calls.at(-1)).toMatchObject({ picture: 'picture-7', key: true })
    await s.answer()
    expect(s.sent.at(-1)).toMatchObject({ n: 4, seq: 7, key: true })
    expect(s.video.takeMeasured()).toMatchObject({ staleDrops: 3, inputResyncs: 1 })
    expect(s.video.takeMeasured()).toMatchObject({ staleDrops: 0, inputResyncs: 0 })
    s.video.close()
  })

  it('discards an encoded picture held behind backpressure and waits for key spacing', async () => {
    const s = sender()
    s.offer(1)
    await s.answer()
    s.video.ack(1)
    s.offer(2)
    s.block()
    await s.answer()
    expect(s.sent.map((frame) => frame.seq)).toEqual([1])
    s.video.input()
    s.offer(3)
    s.drain()
    vi.advanceTimersByTime(VIDEO_KEY_MIN_MS - 1)
    expect(s.calls).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(s.calls.at(-1)).toMatchObject({ picture: 'picture-3', key: true })
    await s.answer()
    expect(s.sent.map((frame) => [frame.seq, frame.key])).toEqual([[1, true], [3, true]])
    s.video.close()
  })

  it('drops an in-progress sharpening refresh and keeps sending motion during continuous input', async () => {
    const s = sender()
    s.offer(1)
    await s.answer()
    s.video.ack(1)
    vi.advanceTimersByTime(VIDEO_REFRESH_MS)
    expect(s.calls.at(-1)).toMatchObject({ picture: 'picture-1', key: false })
    s.video.input()
    s.offer(2)
    await s.answer()
    expect(s.sent).toHaveLength(1)
    vi.advanceTimersByTime(VIDEO_KEY_MIN_MS - VIDEO_REFRESH_MS)
    await s.answer()
    s.video.ack(2)
    for (let seq = 3; seq <= 22; seq++) {
      vi.advanceTimersByTime(50)
      s.video.input()
      s.offer(seq)
      await s.answer()
      s.video.ack(seq)
    }
    expect(s.sent.filter((frame) => frame.key).map((frame) => frame.seq)).toEqual([1, 2])
    expect(s.sent.at(-1)?.seq).toBe(22)
    s.video.close()
  })

  it('puts the last picture back on its way when a click draws no capture', async () => {
    const s = sender()
    s.offer(1)
    await s.answer()
    s.video.ack(1)
    s.video.input()
    expect(s.calls).toHaveLength(1)
    vi.advanceTimersByTime(600)
    expect(s.calls).toHaveLength(2)
    expect(s.calls[1]).toMatchObject({ picture: 'picture-1', key: false })
    s.video.close()
  })

  it('caps flight at one measured round trip of bytes and admits an oversized chunk alone', async () => {
    const s = sender()
    expect(s.video.windowBytes).toBe(VIDEO_WINDOW_MIN)
    s.offer(1)
    await s.answer(40)
    s.offer(2)
    vi.advanceTimersByTime(250)
    s.video.ack(1)
    expect(s.video.windowBytes).toBe(40 * 1024)
    expect(s.video.windowBytes).toBeGreaterThanOrEqual(VIDEO_WINDOW_MIN)
    await s.answer(24)
    s.offer(3)
    await s.answer(60)
    expect(s.sent.map((frame) => frame.seq)).toEqual([1, 2])
    s.video.ack(2)
    expect(s.sent.map((frame) => frame.seq)).toEqual([1, 2, 3])
    s.video.close()
  })
})

describe('decoder backlog feedback', () => {
  it('acknowledges on receipt, stops stale outputs, and resumes at the next key frame', () => {
    const inits: VideoDecoderInit[] = []
    const submitted: number[] = []
    const acks: number[] = []
    const painted: number[] = []
    const askKey = vi.fn()
    const close = vi.fn()
    const meter = new CastStatsMeter(Date.now())
    const decoder = new CastVideoDecoder({
      createDecoder: (init) => {
        inits.push(init)
        return { state: 'configured', configure: () => undefined, decode: (chunk) => submitted.push(chunk.timestamp), close }
      },
      createChunk: (init) => init as unknown as EncodedVideoChunk,
      onPicture: (frame) => painted.push(frame.n),
      ack: (n) => acks.push(n),
      askKey,
      giveUp: vi.fn(),
      onBacklog: (ms, frames) => meter.decodeBacklog(ms, frames),
      now: Date.now
    })
    const push = (n: number, key = false): void => {
      meter.frame(n, 3, Date.now())
      decoder.push({ n, seq: n, key, codec: CAST_CODEC, w: 390, h: 700, data: 'AAAA' }, null)
    }
    const output = (index: number, timestamp: number): ReturnType<typeof vi.fn> => {
      const close = vi.fn()
      inits[index].output({ timestamp, close } as unknown as VideoFrame)
      return close
    }
    push(1, true)
    push(2)
    expect(acks).toEqual([1, 2])
    vi.advanceTimersByTime(500)
    push(3)
    push(4)
    expect(askKey).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(submitted).toEqual([1, 2])
    push(5, true)
    expect(output(0, 1)).toHaveBeenCalledTimes(1)
    output(1, 5)
    expect(painted).toEqual([5])
    expect(acks).toEqual([1, 2, 3, 4, 5])
    const report = meter.report(Date.now(), 'stun', 2, 1, 'h264')
    expect(report).toMatchObject({ decodeBacklogMs: 500, decodeBacklogFrames: 3 })
    expect(sanitizeCastStats(report)).toMatchObject({ decodeBacklogMs: 500, decodeBacklogFrames: 3 })
    expect(sanitizeCastStats({ ...report, decodeBacklogMs: 1e10, decodeBacklogFrames: 1e10 })).toMatchObject({ decodeBacklogMs: 120_000, decodeBacklogFrames: 100_000 })
    expect(sanitizeCastStats({ ...report, decodeBacklogMs: -1, decodeBacklogFrames: '8' })).toMatchObject({ decodeBacklogMs: 0, decodeBacklogFrames: 0 })
    decoder.close()
  })
})
