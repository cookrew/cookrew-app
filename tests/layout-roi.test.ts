// ROI video from the card's own screencast, per node, H.264 only (main/layout/layout-roi.ts).
import { describe, expect, it } from 'vitest'
import type { CastEncoderHost, CastEncoderSession } from '../src/main/cast-encoder'
import { LAYOUT_ROI_MAX_IDLE, LAYOUT_ROI_MAX_LIVE, LayoutRoi, roiCut, roiPictureSize } from '../src/main/layout/layout-roi'
import type { LayoutVideo } from '../src/shared/layout-wire'

// A 2x2 baseline JPEG's header is enough for jpegSize: SOI + SOF0 with height 1688, width 780 (390x844 at 2x).
const JPEG = Buffer.from('ffd8ffc0001108069802cc03012200021101031101', 'hex').toString('base64')

function encoder(live = 0) {
  const opened: { kind: string | undefined; closed: boolean; calls: unknown[][] }[] = []
  const host: CastEncoderHost = {
    supported: async () => true,
    open: (_options, kind) => {
      const one = { kind, closed: false, calls: [] as unknown[][] }
      opened.push(one)
      const session: CastEncoderSession = {
        encode: async () => null,
        encodeRegion: async (...args) => {
          one.calls.push(args)
          return { data: 'AAAA', key: args[1] === true }
        },
        close: () => void (one.closed = true)
      }
      return session
    },
    stats: () => ({ open: opened.filter((o) => !o.closed).length + live, live })
  }
  return { host, opened }
}

function rig(live = 0) {
  let clock = 1000
  const sent: LayoutVideo[] = []
  let listener: ((jpeg: string, meta: { deviceWidth?: number; deviceHeight?: number; scrollOffsetY?: number }) => void) | null = null
  const enc = encoder(live)
  const qualities: (number | null)[] = []
  const roi = new LayoutRoi({
    encoder: enc.host,
    frames: (l) => {
      listener = l
      return () => void (listener = null)
    },
    preferQuality: (q) => void qualities.push(q),
    gen: () => 1,
    send: (v) => void sent.push(v),
    now: () => clock,
    schedule: (run, ms) => {
      const timer = { due: clock + ms, run }
      timers.push(timer)
      return () => void timers.splice(timers.indexOf(timer), 1)
    }
  })
  const timers: { due: number; run: () => void }[] = []
  const tick = (ms: number): void => {
    clock += ms
    for (const timer of [...timers]) {
      if (timer.due > clock) continue
      timers.splice(timers.indexOf(timer), 1)
      timer.run()
    }
  }
  const frame = async (scrollOffsetY = 0): Promise<void> => {
    listener?.(JPEG, { deviceWidth: 390, deviceHeight: 844, scrollOffsetY })
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0))
  }
  return { roi, sent, enc, qualities, frame, tick, listening: () => listener !== null }
}

describe('geometry', () => {
  it('a box keeps one picture size (2 px per CSS px, at most 2048 a side)', () => {
    expect(roiPictureSize([0, 0, 300, 150])).toEqual({ w: 600, h: 300, density: 2 })
    const big = roiPictureSize([0, 0, 1800, 300])
    expect(big.w).toBeLessThanOrEqual(2048)
  })

  it('only the part on the Mac screen is cut, in JPEG px, and placed where it belongs in the picture', () => {
    const cut = roiCut([0, 700, 300, 300], { scrollY: 0, width: 390, height: 844, k: 2 }, 2)
    expect(cut).toEqual({ source: [0, 1400, 600, 288], dest: [0, 0, 600, 288] })
    const scrolled = roiCut([0, 700, 300, 300], { scrollY: 800, width: 390, height: 844, k: 2 }, 2)
    expect(scrolled).toEqual({ source: [0, 0, 600, 400], dest: [0, 200, 600, 400] })
    expect(roiCut([0, 2000, 300, 300], { scrollY: 0, width: 390, height: 844, k: 2 }, 2)).toBeNull()
  })
})

describe('the stream', () => {
  it('listens only while an ROI is on screen, asks for a sharp source, sends H.264 per node with a rising seq', async () => {
    const r = rig()
    r.roi.update([{ id: 9, rect: [0, 100, 300, 150] }], 0, { width: 390, height: 844 })
    expect(r.listening()).toBe(true)
    expect(r.qualities).toEqual([85])
    await r.frame()
    r.tick(200)
    await r.frame()
    expect(r.sent.map((v) => [v.id, v.seq, v.key, v.w, v.h])).toEqual([
      [9, 1, true, 600, 300],
      [9, 2, false, 600, 300]
    ])
    expect(r.enc.opened[0].kind).toBe('roi')
    r.roi.update([], 0, { width: 390, height: 844 })
    expect(r.listening()).toBe(false)
    expect(r.qualities).toEqual([85, null])
    expect(r.enc.opened[0].closed).toBe(true)
  })

  it('at most 8 fps with no finger near; every frame with one', async () => {
    const r = rig()
    r.roi.update([{ id: 9, rect: [0, 100, 300, 150] }], 0, { width: 390, height: 844 })
    await r.frame()
    r.tick(10)
    await r.frame()
    expect(r.sent).toHaveLength(1)
    r.roi.near(true)
    r.tick(10)
    await r.frame()
    expect(r.sent).toHaveLength(2)
  })

  it('leaves the live view room in the global encoder cap', async () => {
    const regions = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, rect: [0, i * 160, 300, 150] as [number, number, number, number] }))
    const idle = rig()
    idle.roi.update(regions, 0, { width: 390, height: 844 })
    await idle.frame()
    expect(idle.enc.opened.length).toBe(LAYOUT_ROI_MAX_IDLE)
    const busy = rig(1)
    busy.roi.update(regions, 0, { width: 390, height: 844 })
    await busy.frame()
    expect(busy.enc.opened.length).toBe(LAYOUT_ROI_MAX_LIVE)
  })

  it('a phone asking for a key frame gets one next', async () => {
    const r = rig()
    r.roi.update([{ id: 9, rect: [0, 100, 300, 150] }], 0, { width: 390, height: 844 })
    await r.frame()
    r.roi.key(9)
    r.tick(200)
    await r.frame()
    expect(r.sent.map((v) => v.key)).toEqual([true, true])
  })
})
