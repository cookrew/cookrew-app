// THE LIVE VIEW'S H.264 UNDER THE MYGO APP (main/cast-encoder.ts · shellBackend): cookrewd has no page to run
// WebCodecs in, so before this every 0.8 viewer fell back to JPEG. The app's VideoToolbox answers `$shell:h264`
// (native/core/shell/h264.go). And the encoder's aim follows the measured line (cast-video-out.ts · adaptRate).
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CAST_ENCODER_MAX_SESSIONS,
  createEncoderHost,
  shellBackend,
  shellCastEncoderFor,
  type CastEncoderSession,
  type EncodedChunk
} from '../src/main/cast-encoder'
import { VIDEO_RATE_EVERY_MS, VIDEO_RATE_MIN_BPS, VIDEO_RATE_SHARE, VIDEO_RATE_SLOW_BPS, VideoOut, aimFor } from '../src/main/cast-video-out'
import type { OutboundFrame } from '../src/main/cast-viewer'
import { CAST_CODEC } from '../src/shared/cast-video'
import { createShellFrameEncoder } from '../src/main/shell-image'
import { STREAM_UNAVAILABLE, createShellStreamer, shellStreamerFor, streamRefusal } from '../src/main/shell-stream'

afterEach(() => {
  vi.useRealTimers()
})

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/** The app, as the daemon's ask sees it: every `$shell:h264` it was asked, answered as the test says. */
function fakeApp(answer: (args: Record<string, unknown>) => unknown = () => ({ ok: true })) {
  const asked: Record<string, unknown>[] = []
  const ask = async (channel: string, args: readonly unknown[]): Promise<unknown> => {
    expect(channel).toBe('$shell:h264')
    const a = args[0] as Record<string, unknown>
    asked.push(a)
    return answer(a)
  }
  return { ask, asked }
}

describe("the app's encoder speaks the page encoder's words", () => {
  it('asks whether it can, once per size, and opens, encodes, re-aims and closes by id', async () => {
    const au = Uint8Array.from([0, 0, 0, 1, 0x67, 0x4d, 0, 0, 0, 1, 0x65, 0x88])
    const { ask, asked } = fakeApp((a) => {
      if (a.op === 'supported') return { supported: true }
      if (a.op === 'encode') return { data: au, key: true, hardware: true }
      return { ok: true }
    })
    const host = createEncoderHost(shellBackend(ask))
    expect(await host.supported(CAST_CODEC, 1290, 2796)).toBe(true)
    expect(await host.supported(CAST_CODEC, 1290, 2796)).toBe(true)
    expect(asked.filter((a) => a.op === 'supported')).toEqual([{ op: 'supported', codec: CAST_CODEC, width: 1290, height: 2796 }])

    const session = host.open({ codec: CAST_CODEC, bitrate: 4_000_000, framerate: 30 }) as CastEncoderSession
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    const chunk = await session.encode(jpeg.toString('base64'), true, 1234.6, { width: 1920, height: 1240 })
    expect(chunk).toEqual({ data: Buffer.from(au).toString('base64'), key: true })
    const open = asked.find((a) => a.op === 'open')!
    const encode = asked.find((a) => a.op === 'encode')!
    expect(open).toMatchObject({ codec: CAST_CODEC, bitrate: 4_000_000, framerate: 30 })
    expect(encode.id).toBe(open.id)
    // The JPEG goes as bytes (the ask's binary), not base64 text.
    expect(encode.bytes).toBeInstanceOf(Uint8Array)
    expect([...(encode.bytes as Uint8Array)]).toEqual([...jpeg])
    expect(encode).toMatchObject({ key: true, timestamp: 1235, width: 1920, height: 1240 })
    expect(encode.region).toBeUndefined()

    await session.encodeRegion!('AAAA', false, 10, { width: 400, height: 300 }, { source: [1, 2, 3, 4], dest: [5, 6, 7, 8], skipSame: true })
    expect(asked.at(-1)).toMatchObject({ op: 'encode', region: { source: [1, 2, 3, 4], dest: [5, 6, 7, 8], skipSame: true } })

    session.rate!(1_200_000.4, 15)
    await settle()
    expect(asked.at(-1)).toEqual({ op: 'rate', id: open.id, bitrate: 1_200_000, framerate: 15 })
    session.close()
    await settle()
    expect(asked.at(-1)).toEqual({ op: 'close', id: open.id })
    expect(host.stats!()).toEqual({ open: 0, live: 0 })
  })

  it('a picture the app sends nothing for is no chunk', async () => {
    const { ask } = fakeApp((a) => (a.op === 'encode' ? { data: null } : { ok: true }))
    const session = createEncoderHost(shellBackend(ask)).open({ codec: CAST_CODEC, bitrate: 1, framerate: 1 })!
    expect(await session.encode('AAAA', false, 0, { width: 2, height: 2 })).toBeNull()
  })

  it('holds the same cap as the page encoder: a viewer past it keeps JPEG', () => {
    const host = createEncoderHost(shellBackend(fakeApp().ask))
    const sessions = Array.from({ length: CAST_ENCODER_MAX_SESSIONS }, () => host.open({ codec: CAST_CODEC, bitrate: 1, framerate: 1 }))
    expect(sessions.every(Boolean)).toBe(true)
    expect(host.open({ codec: CAST_CODEC, bitrate: 1, framerate: 1 })).toBeNull()
    sessions[0]!.close()
    expect(host.open({ codec: CAST_CODEC, bitrate: 1, framerate: 1 })).not.toBeNull()
  })

  it('an app that could not be asked is no answer: asked again next time; a failed encode rejects (the viewer goes back to JPEG)', async () => {
    let fail = true
    const { ask } = fakeApp((a) => {
      if (fail) throw new Error('the app is not there to answer')
      return a.op === 'supported' ? { supported: true } : { ok: true }
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const host = createEncoderHost(shellBackend(ask))
    expect(await host.supported(CAST_CODEC, 64, 64)).toBe(false)
    fail = false
    expect(await host.supported(CAST_CODEC, 64, 64)).toBe(true)
    const session = host.open({ codec: CAST_CODEC, bitrate: 1, framerate: 1 })!
    fail = true
    await expect(session.encode('AAAA', false, 0, { width: 2, height: 2 })).rejects.toThrow('not there')
    errors.mockRestore()
  })

  it('is the encoder only for cookrewd under the native app on a Mac', () => {
    const shellAsk = async (): Promise<unknown> => null
    expect(shellCastEncoderFor({ nativeShell: true, shellAsk }, 'darwin')).not.toBeNull()
    expect(shellCastEncoderFor({ nativeShell: true, shellAsk }, 'win32')).toBeNull()
    expect(shellCastEncoderFor({ nativeShell: false, shellAsk }, 'darwin')).toBeNull()
    expect(shellCastEncoderFor({}, 'darwin')).toBeNull()
  })
})

describe("the encoder's aim follows the line", () => {
  it('is a share of the measured speed, within the opening aim and the floor; fewer frames when it is low', () => {
    const open = { bitrate: 4_000_000, framerate: 30 }
    expect(aimFor(10_000_000, open)).toEqual(open)
    expect(aimFor(200_000, open)).toEqual({ bitrate: Math.round(200_000 * 8 * VIDEO_RATE_SHARE), framerate: 30 })
    const slow = aimFor(100_000, open)
    expect(slow.bitrate).toBeLessThan(VIDEO_RATE_SLOW_BPS)
    expect(slow.framerate).toBe(15)
    expect(aimFor(1, open)).toEqual({ bitrate: VIDEO_RATE_MIN_BPS, framerate: 15 })
  })

  const picture = (seq: number): OutboundFrame => ({
    seq,
    base64: `pic${seq}`,
    bytes: Buffer.from(`pic${seq}`),
    size: { width: 1920, height: 1240 },
    meta: { displayScale: 1, pageScaleFactor: 1, mobile: false, revision: 1 }
  })
  const CTX = { displayScale: 1, viewportWidth: 1920, viewportHeight: 1240 }

  function adaptive() {
    const rates: [number, number][] = []
    const calls: ((chunk: EncodedChunk | null) => void)[] = []
    const session: CastEncoderSession = {
      encode: () => new Promise((resolve) => void calls.push(resolve)),
      rate: (bitrate, framerate) => void rates.push([bitrate, framerate]),
      close: () => undefined
    }
    const out = new VideoOut({
      session,
      codec: CAST_CODEC,
      send: () => undefined,
      ready: () => true,
      onceReady: () => undefined,
      delivered: () => undefined,
      failed: () => undefined,
      now: () => Date.now(),
      aim: { bitrate: 4_000_000, framerate: 30 }
    })
    return { out, calls, rates }
  }

  it('a slow line brings the aim down (at most once a second), and a new line takes it back up', async () => {
    vi.useFakeTimers()
    const { out, calls, rates } = adaptive()
    // 40 KB chunks acknowledged after 1.2 s each: about 33 KB/s, a quarter of what 4 Mbps would send.
    const chunk40 = 'A'.repeat(Math.ceil((40 * 1024 * 4) / 3))
    for (let i = 1; i <= 12; i++) {
      out.offer(picture(i), CTX)
      calls.at(-1)?.(i === calls.length ? { data: chunk40, key: i === 1 } : null)
      await settle()
      vi.advanceTimersByTime(1200)
      out.ack(i)
    }
    expect(rates.length).toBeGreaterThan(0)
    const [bitrate, framerate] = rates.at(-1)!
    expect(bitrate).toBeLessThan(1_000_000)
    expect(bitrate).toBeGreaterThanOrEqual(VIDEO_RATE_MIN_BPS)
    expect(framerate).toBe(15)
    expect(out.takeMeasured().aimKbps).toBe(Math.round(bitrate / 1000))
    // Never more often than VIDEO_RATE_EVERY_MS: 12 pictures 1.2 s apart can change it at most 12 times.
    expect(rates.length).toBeLessThanOrEqual(Math.ceil((12 * 1200) / VIDEO_RATE_EVERY_MS))
    // The phone reconnects (a key asked, not for backlog): the old line's aim is not kept.
    out.keyAsked()
    expect(rates.at(-1)).toEqual([4_000_000, 30])
    expect(out.aimNow).toEqual({ bitrate: 4_000_000, framerate: 30 })
  })

  it('an encoder that cannot re-aim is paced by the window alone, as before', async () => {
    vi.useFakeTimers()
    const calls: ((chunk: EncodedChunk | null) => void)[] = []
    const out = new VideoOut({
      session: { encode: () => new Promise((resolve) => void calls.push(resolve)), close: () => undefined },
      codec: CAST_CODEC,
      send: () => undefined,
      ready: () => true,
      onceReady: () => undefined,
      delivered: () => undefined,
      failed: () => undefined,
      now: () => Date.now(),
      aim: { bitrate: 4_000_000, framerate: 30 }
    })
    out.offer(picture(1), CTX)
    calls[0]({ data: 'AAAA', key: true })
    await settle()
    expect(out.takeMeasured().aimKbps).toBe(4000)
  })
})

describe('the source an H.264 viewer is encoded from', () => {
  it("the app's frame fit takes the quality asked for, and 70 when none is", async () => {
    const asked: Record<string, unknown>[] = []
    const encode = createShellFrameEncoder(async (_channel, args) => {
      asked.push(args[0] as Record<string, unknown>)
      return { jpeg: Uint8Array.from([1]) }
    })
    await encode(Buffer.from([1]), null, 1920)
    await encode(Buffer.from([1]), null, 2560, 90)
    expect(asked.map((a) => [a.maxSide, a.quality])).toEqual([
      [1920, 70],
      [2560, 90]
    ])
  })
})

describe("the app's screen stream, as the daemon asks it", () => {
  it('asks for the newest frame since the last, and reads frame, same and refusal', async () => {
    const asked: unknown[][] = []
    let answer: unknown = { jpeg: Uint8Array.from([1, 2]), seq: 3, width: 2560, height: 1654 }
    const stream = createShellStreamer(async (channel, args) => {
      asked.push([channel, ...args])
      if (answer instanceof Error) throw answer
      return answer
    })
    const rect = { x: 0, y: 25, width: 1728, height: 1092 }
    expect(await stream({ rect, maxSide: 2560.4, quality: 90, since: 2 })).toEqual({ same: false, seq: 3, jpeg: Buffer.from([1, 2]), width: 2560, height: 1654 })
    expect(asked[0]).toEqual(['$shell:stream', { op: 'frame', rect, maxSide: 2560, quality: 90, since: 2 }])
    answer = { same: true, seq: 3 }
    expect(await stream({ rect, maxSide: 1920, quality: 70, since: 3 })).toEqual({ same: true, seq: 3 })
    answer = new Error(`shell: ${STREAM_UNAVAILABLE}no Screen Recording grant`)
    const refused = await stream({ rect, maxSide: 1920, quality: 70, since: 0 }).catch((e: unknown) => e)
    expect(streamRefusal(refused)).toBe('no Screen Recording grant')
    expect(streamRefusal(new Error('screencapture: failed'))).toBeNull()
    answer = {}
    expect(streamRefusal(await stream({ rect, maxSide: 1920, quality: 70, since: 0 }).catch((e: unknown) => e))).toBe('the app gave no frame')
  })

  it('is the streamer only for cookrewd under the native app on a Mac', () => {
    const shellAsk = async (): Promise<unknown> => null
    expect(shellStreamerFor({ nativeShell: true, shellAsk }, 'darwin')).not.toBeNull()
    expect(shellStreamerFor({ nativeShell: true, shellAsk }, 'linux')).toBeNull()
    expect(shellStreamerFor({ nativeShell: false, shellAsk }, 'darwin')).toBeNull()
  })
})
