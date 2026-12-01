import { REPLICA_TILE_MAX, REPLICA_TILE_SIDE_MAX, type ReplicaTile } from '../../shared/replica-wire'
import { tileKey } from './replica-tile-key'

/**
 * THE PIXELS A REPLICA CANNOT COPY, FROM THE CARD'S OWN PAGE (design section 4).
 *
 * A cross-origin frame (a login form, a captcha), a canvas, a video, or a node
 * the page marks: their content is not in the DOM the phone copies, so the Mac
 * captures each one's box and the phone paints it inside the copied element's
 * own box (renderer replica-tiles.ts). Alignment comes from the box, not from
 * coordinates agreeing between the two ends.
 *
 * One round every REPLICA_TILE_MS, while a viewer has DRAWN the gen's copy
 * (`gen` is null until one has, replica-hub.ts: the screenshots never compete
 * with the snapshot on a slow line), one round at a time:
 *
 *   1. the recorder says which ROI nodes touch the viewport (tile-script.ts ·
 *      rois), in viewport CSS pixels;
 *   2. the first REPLICA_TILE_NODES of them that lie WHOLLY inside the viewport
 *      are captured with `Page.captureScreenshot({clip})` on the card page,
 *      one capture per node per round. The clip is the box in page
 *      coordinates (the scroll added), scaled so the JPEG has `density` pixels
 *      per CSS pixel: the viewer's own ratio, at most REPLICA_TILE_DENSITY_MAX
 *      (sharp on a 3x phone, and four times the pixels at most), and lower for
 *      a box whose side would pass REPLICA_TILE_SIDE_MAX. Above 1x the JPEG
 *      quality drops to REPLICA_TILE_QUALITY_DENSE, so the bytes stay near a
 *      1x tile's. A box partly off screen is not captured: Chrome paints only
 *      the viewport, and the rest of the clip would come out blank (measured).
 *      The phone keeps that node's last tile meanwhile;
 *   3. a picture whose size and bytes equal the node's last one is not sent
 *      again (replica-tile-key.ts); a new gen starts the count (`seq`) and the
 *      memory over; `refresh` forgets the memory, so a viewer that has just
 *      drawn its copy gets every tile on the next round (the others drop what
 *      they already have, replica-viewer.ts).
 *
 * THE LOW-DATA PLAN (owner 2026-12-02: the phone spent 2.22 GB of a 2 GB plan
 * in two days, and these tiles dominate). A card whose viewers ALL asked for
 * low data (`data=low`, replica-wire.ts · replicaDataAsked; the hub answers
 * `low`) tiles once every REPLICA_TILE_LOW_MS, at most
 * REPLICA_TILE_LOW_NODES nodes, at REPLICA_TILE_LOW_DENSITY image pixel per CSS
 * pixel, at REPLICA_TILE_LOW_QUALITY; the unchanged-node rule above still
 * applies, so a static frame costs nothing after its first picture. ONE high
 * viewer keeps today's plan for the whole card: the stricter plan runs only
 * while every asking viewer is low (`allLow`, replica-hub.ts).
 *
 * A capture that finishes after the gen moved on, or after stop, is dropped.
 * Nothing outside the card's page is ever captured: the screenshot is the card
 * page's own, and the clip lies inside its viewport.
 */

export const REPLICA_TILE_MS = 400
export const REPLICA_TILE_NODES = 4
export const REPLICA_TILE_QUALITY = 60
/** The JPEG quality above 1x: twice the pixels each way at about the same bytes. */
export const REPLICA_TILE_QUALITY_DENSE = 50
/** The most image pixels per CSS pixel a tile has: a 3x phone gets 2x. */
export const REPLICA_TILE_DENSITY_MAX = 2
/** The low-data plan: one round every 1.5 s… */
export const REPLICA_TILE_LOW_MS = 1500
/** …at most two nodes… */
export const REPLICA_TILE_LOW_NODES = 2
/** …one image pixel per CSS pixel… */
export const REPLICA_TILE_LOW_DENSITY = 1
/** …and a coarse JPEG, about a third of the usual quality. */
export const REPLICA_TILE_LOW_QUALITY = 35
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
  capture(clip: TileClip, quality: number): Promise<string | null>
}

export interface TilePumpOptions {
  readonly page: TilePage
  /** The gen tiles are for now; null while no viewer has a copy of it drawn to paint on. */
  readonly gen: () => number | null
  /** The viewer's device pixels per CSS pixel (tileDensity bounds it); 1 when absent. */
  readonly density?: () => number
  /**
   * Is this card on the low-data plan now? True only while EVERY asking viewer
   * asked low (replica-hub.ts · allLow); any high viewer keeps today's plan.
   */
  readonly low?: () => boolean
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

/** A tile's image pixels per CSS pixel for a viewer of this ratio: in [1, REPLICA_TILE_DENSITY_MAX]. */
export function tileDensity(dpr: number): number {
  return Number.isFinite(dpr) && dpr > 1 ? Math.min(dpr, REPLICA_TILE_DENSITY_MAX) : 1
}

/** The density one box is taken at: the pump's, lowered so neither side passes REPLICA_TILE_SIDE_MAX. */
const boxDensity = (box: RoiBox, density: number): number => Math.min(density, REPLICA_TILE_SIDE_MAX / box.w, REPLICA_TILE_SIDE_MAX / box.h)

/** The capture of one box, or null when the box is not wholly on screen (or too small, or too big to send even at 1x). */
export function clipFor(box: RoiBox, view: Omit<RoiView, 'boxes'>, density = 1): TileClip | null {
  if (box.w < 1 || box.h < 1 || box.w > REPLICA_TILE_SIDE_MAX || box.h > REPLICA_TILE_SIDE_MAX) return null
  const inside = box.x >= -EDGE && box.y >= -EDGE && box.x + box.w <= view.vw + EDGE && box.y + box.h <= view.vh + EDGE
  if (!inside) return null
  return { x: box.x + view.sx, y: box.y + view.sy, width: box.w, height: box.h, scale: boxDensity(box, density) / view.dpr }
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
  /** The last picture sent per node, for this gen, as its key (replica-tile-key.ts). */
  let last = new Map<number, string>()
  /** The low-data plan, read fresh each round and each schedule: a viewer may join or leave. */
  const low = (): boolean => options.low?.() ?? false

  /**
   * THE PAGE MOVED BETWEEN THE BOXES AND THE PICTURE (owner 2026-12-01: 滑动之后
   * 两个画面混杂). Boxes are read, then up to four screenshots are taken one by
   * one; the finger's scroll keeps scrolling the real page meanwhile, and Chrome
   * turns a clip back into screen coordinates at the moment of capture. A stale
   * clip lands on other content, and that picture is painted over the element in
   * the copy: the same text twice, at different offsets. A picture is only
   * sent when the page has not moved since its box was read.
   */
  const stillThere = async (used: RoiView, box: RoiBox): Promise<boolean> => {
    const view = readRois(await options.page.rois())
    if (view === null) return false
    if (view.sx !== used.sx || view.sy !== used.sy || view.vw !== used.vw || view.vh !== used.vh) return false
    const after = view.boxes.find((one) => one.id === box.id)
    return after !== undefined && after.x === box.x && after.y === box.y && after.w === box.w && after.h === box.h
  }

  const capture = async (box: RoiBox, clip: TileClip, at: number, density: number, used: RoiView, lowPlan: boolean): Promise<void> => {
    // Low data is coarser than either of today's two qualities: 1x at 35.
    const quality = lowPlan ? REPLICA_TILE_LOW_QUALITY : density > 1 ? REPLICA_TILE_QUALITY_DENSE : REPLICA_TILE_QUALITY
    const data = await options.page.capture(clip, quality)
    if (stopped || options.gen() !== at || !sendable(data)) return
    if (!(await stillThere(used, box))) return
    const tile: ReplicaTile = { t: 'rtile', gen: at, id: box.id, seq: seq + 1, w: Math.round(box.w * density), h: Math.round(box.h * density), data }
    const key = tileKey(tile)
    if (last.get(box.id) === key) return
    last = new Map(last).set(box.id, key)
    seq = tile.seq
    options.send(tile)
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
    // The low plan takes one image pixel per CSS pixel whatever the phone's ratio,
    // and only the first two boxes; every high viewer keeps today's ratio and four.
    const lowPlan = low()
    const density = lowPlan ? REPLICA_TILE_LOW_DENSITY : tileDensity(options.density?.() ?? 1)
    const shots = view.boxes
      .map((box) => ({ box, clip: clipFor(box, view, density) }))
      .filter((shot): shot is { box: RoiBox; clip: TileClip } => shot.clip !== null)
      .slice(0, lowPlan ? REPLICA_TILE_LOW_NODES : REPLICA_TILE_NODES)
    // One at a time: each is a screenshot of the same page.
    for (const shot of shots) {
      if (stopped || options.gen() !== at) return
      await capture(shot.box, shot.clip, at, boxDensity(shot.box, density), view, lowPlan)
    }
  }

  const tick = (): void => {
    cancel = null
    if (stopped) return
    round()
      .catch((error: unknown) => console.error('A page replica tile round failed:', error))
      .finally(() => {
        // Read again: a viewer joining or leaving may have changed the plan mid-round.
        if (!stopped) cancel = schedule(tick, low() ? REPLICA_TILE_LOW_MS : interval)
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
