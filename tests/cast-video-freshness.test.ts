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
    // Two 16 KB deltas fill the learned window: 64 KB/s x 250 ms, doubled while the line is being found.
    await s.answer(16)
    s.offer(3)
    await s.answer(16)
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

  // CMHK, 2026-11-30: a key frame on every input cost more than the deltas it
  // replaced (~250 ms to set a phone decoder up again, seconds on a 60 KB/s
  // line). An encoded delta is a few KB; it is sent, and the chain holds.
  it('keeps an encoded delta held behind backpressure: input costs no key frame', async () => {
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
    await vi.advanceTimersByTimeAsync(0)
    expect(s.sent.map((frame) => [frame.seq, frame.key])).toEqual([[1, true], [2, false]])
    s.video.ack(2)
    expect(s.calls.at(-1)).toMatchObject({ picture: 'picture-3', key: false })
    expect(s.video.takeMeasured()).toMatchObject({ inputResyncs: 0 })
    s.video.close()
  })

  it('sends a sharpening refresh already encoding, and no key frame, during continuous input', async () => {
    const s = sender()
    s.offer(1)
    await s.answer()
    s.video.ack(1)
    vi.advanceTimersByTime(VIDEO_REFRESH_MS)
    expect(s.calls.at(-1)).toMatchObject({ picture: 'picture-1', key: false })
    s.video.input()
    s.offer(2)
    await s.answer()
    s.video.ack(2)
    for (let seq = 3; seq <= 22; seq++) {
      vi.advanceTimersByTime(50)
      s.video.input()
      s.offer(seq)
      await s.answer()
      s.video.ack(s.sent.length)
    }
    if (s.sent.at(-1)?.seq !== 22) await s.answer()
    expect(s.sent.filter((frame) => frame.key).map((frame) => frame.seq)).toEqual([1])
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

  // Speed x round trip, times the line's startup gain while it is found (TIGHT_CWND_GAIN after): exactly one
  // round trip of bytes locked the direct link at its floor (CMHK, 2026-11-30).
  it('caps flight at the measured round trip of bytes with headroom, and admits an oversized chunk alone', async () => {
    const s = sender()
    expect(s.video.windowBytes).toBe(VIDEO_WINDOW_MIN)
    s.offer(1)
    await s.answer(40)
    s.offer(2)
    vi.advanceTimersByTime(250)
    s.video.ack(1)
    expect(s.video.windowBytes).toBe(80 * 1024)
    await s.answer(64)
    s.offer(3)
    await s.answer(100)
    expect(s.sent.map((frame) => frame.seq)).toEqual([1, 2])
    s.video.ack(2)
    expect(s.sent.map((frame) => frame.seq)).toEqual([1, 2, 3])
    s.video.close()
  })
})

describe('decoder backlog feedback', () => {
  // CMHK, 2026-11-30: a decoder dropped for being behind set itself up again on
  // the next key (~250 ms on the phone), fell behind on that, and was dropped
  // again: frames arrived and none were painted ('LIVE BROWSER VIEW STALLED').
  // Behind is reported, never acted on; only a gap in the chain asks for a key.
  it('acknowledges on receipt, reports a backlog, and paints every picture it decodes, late or not', () => {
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
    const output = (timestamp: number): ReturnType<typeof vi.fn> => {
      const closed = vi.fn()
      inits[0].output({ timestamp, close: closed } as unknown as VideoFrame)
      return closed
    }
    push(1, true)
    push(2)
    vi.advanceTimersByTime(500)
    push(3)
    push(4)
    expect(acks).toEqual([1, 2, 3, 4])
    expect(submitted).toEqual([1, 2, 3, 4])
    expect(askKey).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    for (const n of [1, 2, 3, 4]) expect(output(n)).not.toHaveBeenCalled()
    expect(painted).toEqual([1, 2, 3, 4])
    expect(inits).toHaveLength(1)
    const report = meter.report(Date.now(), 'stun', 2, 1, 'h264')!
    expect(report.decodeBacklogMs).toBeGreaterThanOrEqual(500)
    expect(sanitizeCastStats(report)).toMatchObject({ decodeBacklogFrames: report.decodeBacklogFrames })
    expect(sanitizeCastStats({ ...report, decodeBacklogMs: 1e10, decodeBacklogFrames: 1e10 })).toMatchObject({ decodeBacklogMs: 120_000, decodeBacklogFrames: 100_000 })
    expect(sanitizeCastStats({ ...report, decodeBacklogMs: -1, decodeBacklogFrames: '8' })).toMatchObject({ decodeBacklogMs: 0, decodeBacklogFrames: 0 })
    decoder.close()
  })

  it('a key frame of the same size keeps the decoder it has', () => {
    const inits: VideoDecoderInit[] = []
    const decoder = new CastVideoDecoder({
      createDecoder: (init) => {
        inits.push(init)
        return { state: 'configured', configure: () => undefined, decode: () => undefined, close: vi.fn() }
      },
      createChunk: (init) => init as unknown as EncodedVideoChunk,
      onPicture: vi.fn(),
      ack: vi.fn(),
      askKey: vi.fn(),
      giveUp: vi.fn(),
      now: Date.now
    })
    for (const [n, key] of [[1, true], [2, false], [3, true], [4, false]] as const) {
      decoder.push({ n, seq: n, key, codec: CAST_CODEC, w: 390, h: 700, data: 'AAAA' }, null)
    }
    expect(inits).toHaveLength(1)
    decoder.close()
  })
})
