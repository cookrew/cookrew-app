// THE MAC'S TILE PUMP: pixels of the ROI nodes a replica cannot copy (main/replica/replica-tiles.ts).
//
// A fake page answers the recorder's `rois` control and the card page's
// screenshot; a fake clock drives the loop. The real-Chrome proof is
// replica-tiles-real-chrome.integration.test.ts.
import { describe, expect, it } from 'vitest'
import {
  clipFor,
  readRois,
  REPLICA_TILE_MS,
  REPLICA_TILE_NODES,
  startTilePump,
  type TileClip,
  type TilePage
} from '../src/main/replica/replica-tiles'
import { REPLICA_TILE_MAX, type ReplicaTile } from '../src/shared/replica-wire'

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
  const page: TilePage = {
    rois: async () => rois(),
    capture: async (clip) => {
      clips.push(clip)
      return picture(clip, clips.length)
    }
  }
  return { page, clips }
}

function pump(page: TilePage, gen: { value: number | null } = { value: 4 }) {
  const time = clock()
  const sent: ReplicaTile[] = []
  const running = startTilePump({ page, gen: () => gen.value, send: (tile) => sent.push(tile), schedule: time.schedule })
  return { time, sent, running, gen }
}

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

  it('sends nothing while there is no gen to paint, and starts its count again for a new gen', async () => {
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }), () => '/9j/SAME')
    const { time, sent, gen } = pump(page, { value: null })
    await time.advance(0)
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
