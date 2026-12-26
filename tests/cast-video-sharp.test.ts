// A picture sharper than the encoder's aim can carry goes at the page's own size, and the viewer is told the size
// it was captured at (cast-video-out.ts · VIDEO_SHARP_OFF).
import { expect, it } from 'vitest'
import type { CastEncoderSession, EncodeRegion } from '../src/main/cast-encoder'
import type { OutboundFrame } from '../src/main/cast-viewer'
import { aimFor, carriedScale, VideoOut } from '../src/main/cast-video-out'
import { CAST_CODEC } from '../src/shared/cast-video'

const picture = (seq: number, scale: number): OutboundFrame => ({
  seq,
  base64: `pic${seq}`,
  bytes: Buffer.from(`pic${seq}`),
  size: { width: 369 * scale, height: 638 * scale },
  meta: { deviceWidth: 369, deviceHeight: 638, displayScale: scale, pageScaleFactor: 1, mobile: false, revision: 1 }
})

/** What one picture is encoded and said as, for a viewer whose encoder aims at `bitrate`. */
async function made(bitrate: number, scale: number): Promise<{ size: object; region?: EncodeRegion; said: Record<string, unknown>; sent: unknown }> {
  let size: object = {}
  let region: EncodeRegion | undefined
  let said: Record<string, unknown> = {}
  let sent: unknown
  const session: CastEncoderSession = {
    encode: async (_jpeg, _key, _at, s) => ((size = s), { data: 'AAAA', key: true }),
    encodeRegion: async (_jpeg, _key, _at, s, r) => ((size = s), (region = r), { data: 'AAAA', key: true }),
    rate: () => undefined,
    close: () => undefined
  }
  const out = new VideoOut({
    session, codec: CAST_CODEC, aim: { bitrate, framerate: 10 },
    send: (message) => void (said = message), ready: () => true, onceReady: () => undefined,
    delivered: (_frame, _context, _bytes, m) => void (sent = m), failed: () => undefined
  })
  out.offer(picture(1, scale), { displayScale: scale, viewportWidth: 369, viewportHeight: 638 })
  await new Promise((resolve) => setImmediate(resolve))
  out.close()
  return { size, region, said, sent }
}

it('a 2x picture under a low aim is encoded at 1x and said at 2x', async () => {
  const { size, region, said, sent } = await made(250_000, 2)
  expect(size).toEqual({ width: 368, height: 638 })
  expect(region).toEqual({ source: [0, 0, 738, 1276], dest: [0, 0, 368, 638], skipSame: false })
  expect(said).toMatchObject({ t: 'vframe', w: 738, h: 1276 })
  expect(sent).toEqual({ width: 368, height: 638 })
})

it('goes as captured where the aim carries it, and at 1x always', async () => {
  for (const [bitrate, scale] of [[800_000, 2], [250_000, 1]] as const) {
    const { size, region, said } = await made(bitrate, scale)
    expect(size).toEqual({ width: 369 * scale, height: 638 * scale })
    expect(region).toBeUndefined()
    expect(said).toMatchObject({ w: 369 * scale, h: 638 * scale })
  }
})

it('a page is captured no sharper than its video can carry', () => {
  expect(carriedScale(368, 638, 800_000)).toBe(2) // a phone on the relay
  expect(carriedScale(1200, 800, 800_000)).toBe(1) // another computer's window there
  expect(carriedScale(1200, 800, 4_000_000)).toBe(2.5) // and on a direct link
})

it('a slow line aims lower for a phone page, whose encoder still draws every picture, and not for a larger one', () => {
  const opened = { bitrate: 800_000, framerate: 10 }
  expect(aimFor(20 * 1024, opened, 368 * 638).bitrate).toBeCloseTo(150_257, -2)
  expect(aimFor(20 * 1024, opened, 736 * 1276).bitrate).toBe(250_000)
  expect(aimFor(20 * 1024, opened).bitrate).toBe(250_000)
  expect(aimFor(60 * 1024, opened, 368 * 638).bitrate).toBe(344_064)
})
