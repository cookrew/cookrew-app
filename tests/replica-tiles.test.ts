// THE MAC'S TILE PUMP: pixels of the ROI nodes a replica cannot copy (main/replica/replica-tiles.ts).
//
// A fake page answers the recorder's `rois` control and the card page's
// screenshot; a fake clock drives the loop. The real-Chrome proof is
// replica-tiles-real-chrome.integration.test.ts.
import { describe, expect, it } from 'vitest'
import {
  clipFor,
  readRois,
  REPLICA_TILE_DENSITY_MAX,
  REPLICA_TILE_MS,
  REPLICA_TILE_NODES,
  REPLICA_TILE_QUALITY,
  REPLICA_TILE_QUALITY_DENSE,
  startTilePump,
  tileDensity,
  type TileClip,
  type TilePage
} from '../src/main/replica/replica-tiles'
import { REPLICA_TILE_MAX, REPLICA_TILE_SIDE_MAX, type ReplicaTile } from '../src/shared/replica-wire'

const VIEW = { sx: 0, sy: 300, vw: 390, vh: 844, dpr: 2 }
const box = (id: number, x: number, y: number, w = 300, h = 200) => ({ id, x, y, w, h })

function clock() {
  let now = 0
  const pending: { at: number; run: () => void }[] = []
  return {
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run }
      pending.push(timer)
      return () => void pending.splice(pending.indexOf(timer), 1)
    },
    pending: () => pending.length,
    /** Move time on and let every capture the loop starts settle. */
    advance: async (ms: number) => {
      now += ms
      for (const timer of pending.filter((t) => t.at <= now)) {
        pending.splice(pending.indexOf(timer), 1)
        timer.run()
      }
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    }
  }
}

function fakePage(rois: () => unknown, picture: (clip: TileClip, call: number) => string | null = (_clip, call) => `/9j/${String(call).padStart(4, 'A')}`) {
  const clips: TileClip[] = []
  const qualities: number[] = []
  const page: TilePage = {
    rois: async () => rois(),
    capture: async (clip, quality) => {
      clips.push(clip)
      qualities.push(quality)
      return picture(clip, clips.length)
    }
  }
  return { page, clips, qualities }
}

function pump(page: TilePage, gen: { value: number | null } = { value: 4 }, dpr: { value: number } = { value: 1 }) {
  const time = clock()
  const sent: ReplicaTile[] = []
  const running = startTilePump({ page, gen: () => gen.value, density: () => dpr.value, send: (tile) => sent.push(tile), schedule: time.schedule })
  return { time, sent, running, gen, dpr }
}

// CMHK, 2026-12-01: 滑动之后两个画面混杂. Boxes are read, then the screenshots are
// taken one by one while the finger keeps scrolling the real page, and a clip is
// turned into screen coordinates at capture time: a stale clip lands on other
// content and is painted over the element in the copy. A picture whose page
// moved since its box was read is not sent.
describe('a page that moved between the boxes and the picture', () => {
  const pumps = (answers: unknown[]) => {
    let call = 0
    const { page, clips } = fakePage(() => answers[Math.min(call++, answers.length - 1)])
    const time = clock()
    const sent: ReplicaTile[] = []
    const gen = { value: 1 as number | null }
    const running = startTilePump({ page, gen: () => gen.value, density: () => 1, send: (tile) => sent.push(tile), schedule: time.schedule })
    return { time, sent, running, clips }
  }

  it('sends nothing when the scroll moved before the picture was taken', async () => {
    const first = { ...VIEW, boxes: [box(7, 20, 100)] }
    const scrolled = { ...VIEW, sy: 700, boxes: [box(7, 20, 100)] }
    const p = pumps([first, scrolled])
    await p.time.advance(REPLICA_TILE_MS)
    expect(p.clips).toHaveLength(1)
    expect(p.sent).toEqual([])
    p.running.stop()
  })

  it('sends nothing when the box itself moved', async () => {
    const first = { ...VIEW, boxes: [box(7, 20, 100)] }
    const moved = { ...VIEW, boxes: [box(7, 20, 104)] }
    const p = pumps([first, moved])
    await p.time.advance(REPLICA_TILE_MS)
    expect(p.sent).toEqual([])
    p.running.stop()
  })

  it('sends the picture when nothing moved, and when the box is gone nobody hears of it', async () => {
    const still = { ...VIEW, boxes: [box(7, 20, 100)] }
    const p = pumps([still, still])
    await p.time.advance(REPLICA_TILE_MS)
    expect(p.sent).toHaveLength(1)
    expect(p.sent[0]).toMatchObject({ t: 'rtile', gen: 1, id: 7 })
    p.running.stop()
  })
})

describe('what the recorder says is on screen', () => {
  it('reads the viewport and every box strictly, dropping a box that is not one', () => {
    expect(readRois({ ...VIEW, boxes: [box(7, 20, 100), { id: 0, x: 0, y: 0, w: 1, h: 1 }, { id: 8, x: 'left', y: 0, w: 1, h: 1 }, null] })).toEqual({
      ...VIEW,
      boxes: [box(7, 20, 100)]
    })
    expect(readRois(null)).toBeNull()
    expect(readRois({ ...VIEW, dpr: 0, boxes: [] })).toBeNull()
    expect(readRois({ ...VIEW, boxes: 'all' })).toBeNull()
  })
})

describe('the clip of one box', () => {
  it('is the box in page coordinates (the scroll added), at one image pixel per CSS pixel', () => {
    expect(clipFor(box(7, 20, 100), VIEW)).toEqual({ x: 20, y: 400, width: 300, height: 200, scale: 0.5 })
  })

  it('is none for a box not wholly inside the viewport: a part off screen would come out blank', () => {
    expect(clipFor(box(7, 20, 700), VIEW)).toBeNull()
    expect(clipFor(box(7, -10, 100), VIEW)).toBeNull()
    expect(clipFor(box(7, 200, 100), VIEW)).toBeNull()
    expect(clipFor(box(7, 20, 100, 0.4, 200), VIEW)).toBeNull()
  })

  it('takes a box whose edges sit on the viewport’s, give or take half a pixel of layout rounding', () => {
    expect(clipFor(box(7, 0, 0, 390.4, 844), VIEW)).not.toBeNull()
  })

  it('at density 2, two image pixels per CSS pixel, whatever the card page’s own ratio', () => {
    expect(clipFor(box(7, 20, 100), VIEW, 2)).toEqual({ x: 20, y: 400, width: 300, height: 200, scale: 1 })
    expect(clipFor(box(7, 20, 100), { ...VIEW, dpr: 3 }, 2)).toEqual({ x: 20, y: 400, width: 300, height: 200, scale: 2 / 3 })
  })

  it('a side never comes out over REPLICA_TILE_SIDE_MAX: a dense box that would is taken at the density that fits, a box too big at 1x not at all', () => {
    const wide = { ...VIEW, vw: 2400, vh: 2400, dpr: 1 }
    const clip = clipFor(box(7, 0, 0, 2100, 100), wide, 2)
    expect(clip?.scale).toBeCloseTo(REPLICA_TILE_SIDE_MAX / 2100)
    expect(Math.round(2100 * (clip?.scale ?? 0))).toBeLessThanOrEqual(REPLICA_TILE_SIDE_MAX)
    expect(clipFor(box(7, 0, 0, 100, 2100), wide, 2)?.scale).toBeCloseTo(REPLICA_TILE_SIDE_MAX / 2100)
    expect(clipFor(box(7, 0, 0, REPLICA_TILE_SIDE_MAX + 1, 10), { ...wide, vw: 5000 }, 2)).toBeNull()
  })
})

describe('the density of a tile', () => {
  it('is the viewer’s ratio, at most REPLICA_TILE_DENSITY_MAX (2), never under 1', () => {
    expect(REPLICA_TILE_DENSITY_MAX).toBe(2)
    expect(tileDensity(3)).toBe(2)
    expect(tileDensity(2)).toBe(2)
    expect(tileDensity(1.5)).toBe(1.5)
    expect(tileDensity(1)).toBe(1)
    expect(tileDensity(0.5)).toBe(1)
    expect(tileDensity(Number.NaN)).toBe(1)
  })
})

describe('the pump', () => {
  it('sends a tile of each ROI node on screen for the current gen, numbered, at the box’s CSS size', async () => {
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100), box(9, 20, 400, 100, 50)] }))
    const { time, sent } = pump(page)
    await time.advance(0)
    expect(clips).toEqual([
      { x: 20, y: 400, width: 300, height: 200, scale: 0.5 },
      { x: 20, y: 700, width: 100, height: 50, scale: 0.5 }
    ])
    expect(sent).toEqual([
      { t: 'rtile', gen: 4, id: 7, seq: 1, w: 300, h: 200, data: '/9j/AAA1' },
      { t: 'rtile', gen: 4, id: 9, seq: 2, w: 100, h: 50, data: '/9j/AAA2' }
    ])
  })

  it('a 3x viewer gets a 2x tile, at the dense quality; a 1x viewer a 1x tile at the usual one', async () => {
    expect(REPLICA_TILE_QUALITY).toBe(60)
    expect(REPLICA_TILE_QUALITY_DENSE).toBe(50)
    const { page, clips, qualities } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }))
    const { time, sent, dpr } = pump(page, { value: 4 }, { value: 3 })
    await time.advance(0)
    expect(clips.at(-1)).toEqual({ x: 20, y: 400, width: 300, height: 200, scale: 1 })
    expect(qualities.at(-1)).toBe(REPLICA_TILE_QUALITY_DENSE)
    expect(sent.at(-1)).toMatchObject({ w: 600, h: 400 })
    dpr.value = 1
    await time.advance(REPLICA_TILE_MS)
    expect(clips.at(-1)).toEqual({ x: 20, y: 400, width: 300, height: 200, scale: 0.5 })
    expect(qualities.at(-1)).toBe(REPLICA_TILE_QUALITY)
    expect(sent.at(-1)).toMatchObject({ w: 300, h: 200 })
  })

  it('runs every REPLICA_TILE_MS, between 300 and 500 ms, one capture per node per round', async () => {
    expect(REPLICA_TILE_MS).toBeGreaterThanOrEqual(300)
    expect(REPLICA_TILE_MS).toBeLessThanOrEqual(500)
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }))
    const { time } = pump(page)
    await time.advance(0)
    expect(clips).toHaveLength(1)
    await time.advance(REPLICA_TILE_MS - 1)
    expect(clips).toHaveLength(1)
    await time.advance(1)
    expect(clips).toHaveLength(2)
  })

  it('captures at most REPLICA_TILE_NODES nodes, the first ones on screen', async () => {
    expect(REPLICA_TILE_NODES).toBe(4)
    const boxes = Array.from({ length: 7 }, (_, i) => box(10 + i, 0, i * 100, 50, 50))
    const { page } = fakePage(() => ({ ...VIEW, boxes }))
    const { time, sent } = pump(page)
    await time.advance(0)
    expect(sent.map((tile) => tile.id)).toEqual([10, 11, 12, 13])
  })

  it('does not capture a node off screen, and leaves it out of the count', async () => {
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 2000), box(9, 20, 100)] }))
    const { time, sent } = pump(page)
    await time.advance(0)
    expect(clips).toHaveLength(1)
    expect(sent.map((tile) => tile.id)).toEqual([9])
  })

  it('does not send a picture that did not change; a refresh (a viewer joined) sends it again', async () => {
    const { page } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }), () => '/9j/SAME')
    const { time, sent, running } = pump(page)
    await time.advance(0)
    await time.advance(REPLICA_TILE_MS)
    expect(sent).toHaveLength(1)
    running.refresh()
    await time.advance(REPLICA_TILE_MS)
    expect(sent.map((tile) => tile.seq)).toEqual([1, 2])
  })

  it('a node whose box and picture are both unchanged is not sent again; a new box size with the same bytes is', async () => {
    const size = { w: 300 }
    const { page } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100, size.w)] }), () => '/9j/SAME')
    const { time, sent } = pump(page)
    await time.advance(0)
    await time.advance(REPLICA_TILE_MS)
    expect(sent).toHaveLength(1)
    size.w = 200
    await time.advance(REPLICA_TILE_MS)
    expect(sent.map((tile) => [tile.seq, tile.w])).toEqual([
      [1, 300],
      [2, 200]
    ])
  })

  it('sends nothing while there is no gen to paint, and starts its count again for a new gen', async () => {
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }), () => '/9j/SAME')
    const rois = { asked: 0 }
    const counted: TilePage = { rois: async () => ((rois.asked += 1), page.rois()), capture: page.capture }
    const { time, sent, gen } = pump(counted, { value: null })
    await time.advance(0)
    await time.advance(REPLICA_TILE_MS * 3)
    // No copy drawn anywhere: the page is not even asked where its nodes are, and no screenshot is taken.
    expect(rois.asked).toBe(0)
    expect(clips).toHaveLength(0)
    gen.value = 4
    await time.advance(REPLICA_TILE_MS)
    gen.value = 5
    await time.advance(REPLICA_TILE_MS)
    expect(sent.map((tile) => [tile.gen, tile.seq])).toEqual([
      [4, 1],
      [5, 1]
    ])
  })

  it('drops a capture that finished after the gen moved on', async () => {
    const gen = { value: 4 as number | null }
    const { page } = fakePage(
      () => ({ ...VIEW, boxes: [box(7, 20, 100)] }),
      () => {
        gen.value = 5
        return '/9j/LATE'
      }
    )
    const { time, sent } = pump(page, gen)
    await time.advance(0)
    expect(sent).toEqual([])
  })

  it('skips a picture that is not a JPEG or is over the wire limit', async () => {
    const pictures = ['iVBORw0KGgo=', `/9j/${'A'.repeat(REPLICA_TILE_MAX)}`, null]
    const { page } = fakePage(
      () => ({ ...VIEW, boxes: [box(7, 20, 100), box(8, 20, 320, 10, 10), box(9, 20, 340, 10, 10)] }),
      (_clip, call) => pictures[call - 1] ?? null
    )
    const { time, sent } = pump(page)
    await time.advance(0)
    expect(sent).toEqual([])
  })

  it('keeps going after the page fails a round', async () => {
    let fail = true
    const { page } = fakePage(() => {
      if (fail) throw new Error('the page went away')
      return { ...VIEW, boxes: [box(7, 20, 100)] }
    })
    const { time, sent } = pump(page)
    await time.advance(0)
    fail = false
    await time.advance(REPLICA_TILE_MS)
    expect(sent).toHaveLength(1)
  })

  it('stops: no round is left waiting and nothing more is sent, even from a capture in flight', async () => {
    let release: (value: string) => void = () => undefined
    const page: TilePage = {
      rois: async () => ({ ...VIEW, boxes: [box(7, 20, 100)] }),
      capture: () => new Promise<string>((resolve) => (release = resolve))
    }
    const { time, sent, running } = pump(page)
    await time.advance(0)
    running.stop()
    release('/9j/AAAA')
    await time.advance(REPLICA_TILE_MS * 3)
    expect(sent).toEqual([])
    expect(time.pending()).toBe(0)
  })
})
