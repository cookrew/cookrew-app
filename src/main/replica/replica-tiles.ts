import { REPLICA_TILE_MAX, REPLICA_TILE_SIDE_MAX, type ReplicaTile } from '../../shared/replica-wire'

/**
 * THE PIXELS A REPLICA CANNOT COPY, FROM THE CARD'S OWN PAGE (design section 4).
 *
 * A cross-origin frame (a login form, a captcha), a canvas, a video, or a node
 * the page marks: their content is not in the DOM the phone copies, so the Mac
 * captures each one's box and the phone paints it inside the copied element's
 * own box (renderer replica-tiles.ts). Alignment comes from the box, not from
 * coordinates agreeing between the two ends.
 *
 * One round every REPLICA_TILE_MS, while a viewer watches and the gen has a
 * copy to paint on (`gen`), one round at a time:
 *
 *   1. the recorder says which ROI nodes touch the viewport (tile-script.ts ·
 *      rois), in viewport CSS pixels;
 *   2. the first REPLICA_TILE_NODES of them that lie WHOLLY inside the viewport
 *      are captured with `Page.captureScreenshot({clip})` on the card page,
 *      one capture per node per round. The clip is the box in page
 *      coordinates (the scroll added), scaled so the JPEG has one pixel per CSS
 *      pixel. A box partly off screen is not captured: Chrome paints only the
 *      viewport, and the rest of the clip would come out blank (measured). The
 *      phone keeps that node's last tile meanwhile;
 *   3. a picture equal to the node's last one is not sent again; a new gen
 *      starts the count (`seq`) and the memory over; `refresh` forgets the
 *      memory, so a viewer that joins gets every tile on the next round.
 *
 * A capture that finishes after the gen moved on, or after stop, is dropped.
 * Nothing outside the card's page is ever captured: the screenshot is the card
 * page's own, and the clip lies inside its viewport.
 */

export const REPLICA_TILE_MS = 400
export const REPLICA_TILE_NODES = 4
export const REPLICA_TILE_QUALITY = 60
/** Image pixels per CSS pixel: the phone stretches the tile over the box anyway. */
const DENSITY = 1
/** Layout rounding: a box this far over a viewport edge is still inside it. */
const EDGE = 0.5
const JPEG_START = '/9j/'

/** A box of the card page in page CSS pixels, and the scale that makes its JPEG. */
export interface TileClip {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly scale: number
}

export interface RoiBox {
  readonly id: number
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface RoiView {
  readonly sx: number
  readonly sy: number
  readonly vw: number
  readonly vh: number
  readonly dpr: number
  readonly boxes: readonly RoiBox[]
}

/** The card page as the pump uses it (replica-tap.ts: a control, and a capture). */
export interface TilePage {
  rois(): Promise<unknown>
  capture(clip: TileClip): Promise<string | null>
}

export interface TilePumpOptions {
  readonly page: TilePage
  /** The gen tiles are for now; null while there is no copy to paint on. */
  readonly gen: () => number | null
  readonly send: (tile: ReplicaTile) => void
  readonly intervalMs?: number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

export interface TilePump {
  /** Send every tile again on the next round (a viewer joined, or asked for the gen again). */
  refresh(): void
  stop(): void
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function readBox(raw: unknown): RoiBox | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { id, x, y, w, h } = raw as Record<string, unknown>
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null
  return finite(x) && finite(y) && finite(w) && finite(h) ? { id, x, y, w, h } : null
}

/** The recorder's `rois` answer read strictly; null when it is not one. Boxes that are not boxes are dropped. */
export function readRois(raw: unknown): RoiView | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { sx, sy, vw, vh, dpr, boxes } = raw as Record<string, unknown>
  if (!finite(sx) || !finite(sy) || !finite(vw) || !finite(vh) || !finite(dpr) || dpr <= 0 || !Array.isArray(boxes)) return null
  return { sx, sy, vw, vh, dpr, boxes: boxes.map(readBox).filter((box): box is RoiBox => box !== null) }
}

/** The capture of one box, or null when the box is not wholly on screen (or too small, or too big to send). */
export function clipFor(box: RoiBox, view: Omit<RoiView, 'boxes'>): TileClip | null {
  if (box.w < 1 || box.h < 1 || box.w * DENSITY > REPLICA_TILE_SIDE_MAX || box.h * DENSITY > REPLICA_TILE_SIDE_MAX) return null
  const inside = box.x >= -EDGE && box.y >= -EDGE && box.x + box.w <= view.vw + EDGE && box.y + box.h <= view.vh + EDGE
  if (!inside) return null
  return { x: box.x + view.sx, y: box.y + view.sy, width: box.w, height: box.h, scale: DENSITY / view.dpr }
}

const sendable = (data: string | null): data is string => data !== null && data.startsWith(JPEG_START) && data.length <= REPLICA_TILE_MAX

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function startTilePump(options: TilePumpOptions): TilePump {
  const schedule = options.schedule ?? defaultSchedule
  const interval = options.intervalMs ?? REPLICA_TILE_MS
  let stopped = false
  let cancel: (() => void) | null = null
  let gen: number | null = null
  let seq = 0
  /** The last picture sent per node, for this gen. */
  let last = new Map<number, string>()

  const capture = async (box: RoiBox, clip: TileClip, at: number): Promise<void> => {
    const data = await options.page.capture(clip)
    if (stopped || options.gen() !== at || !sendable(data) || last.get(box.id) === data) return
    last = new Map(last).set(box.id, data)
    seq += 1
    options.send({ t: 'rtile', gen: at, id: box.id, seq, w: Math.round(box.w * DENSITY), h: Math.round(box.h * DENSITY), data })
  }

  const round = async (): Promise<void> => {
    const at = options.gen()
    if (at === null) return
    if (at !== gen) {
      gen = at
      seq = 0
      last = new Map()
    }
    const view = readRois(await options.page.rois())
    if (view === null || stopped) return
    const shots = view.boxes
      .map((box) => ({ box, clip: clipFor(box, view) }))
      .filter((shot): shot is { box: RoiBox; clip: TileClip } => shot.clip !== null)
      .slice(0, REPLICA_TILE_NODES)
    // One at a time: each is a screenshot of the same page.
    for (const shot of shots) {
      if (stopped || options.gen() !== at) return
      await capture(shot.box, shot.clip, at)
    }
  }

  const tick = (): void => {
    cancel = null
    if (stopped) return
    round()
      .catch((error: unknown) => console.error('A page replica tile round failed:', error))
      .finally(() => {
        if (!stopped) cancel = schedule(tick, interval)
      })
  }

  cancel = schedule(tick, 0)
  return {
    refresh: () => {
      last = new Map()
    },
    stop: () => {
      stopped = true
      cancel?.()
      cancel = null
    }
  }
}
