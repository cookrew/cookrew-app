/**
 * ONE CARD'S LAYOUT VIEW (ported from the layout spike's viewer/live-view.js).
 *
 * One canvas and one WebGL 2 context for the whole session. Whole lists and
 * deltas are applied into it; redraws are asked for and done once per
 * animation frame, limited to the damaged rect when nothing wider moved. The
 * document scrolls here (a uniform change), and the newest decoded picture of
 * each ROI is uploaded once per frame.
 *
 * ZOOM: the Mac lays the page out at its viewport `list.vw`; when the Mac could
 * not take the phone's own width, the list is drawn at zoom = stage width /
 * list.vw. Everything here is in the Mac's document CSS px; only the canvas is
 * in device pixels (scale = devicePixelRatio * zoom).
 */
import { applyLayoutDelta, type LayoutDelta, type LayoutEntry, type LayoutList } from '../../../shared/layout-list'
import { createLayoutRenderer, type LayoutRenderer, type LayoutResources } from './layout-gl'
import type { RoiFrame } from './layout-video'

export type Rect = readonly [number, number, number, number]

export function entryBox(entry: LayoutEntry): Rect {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const op of entry.o) {
    const margin = op[0] === 3 ? Number(op[6]) + Math.abs(Number(op[7])) + Math.abs(Number(op[8])) + Math.abs(Number(op[9])) + 2 : 2
    const [x, y, w, h] = [Number(op[1]), Number(op[2]), Number(op[3]), Number(op[4])]
    x0 = Math.min(x0, x - margin)
    y0 = Math.min(y0, y - margin)
    x1 = Math.max(x1, x + w + margin)
    y1 = Math.max(y1, y + h + margin)
  }
  return [x0, y0, x1 - x0, y1 - y0]
}

const unite = (a: Rect | null, b: Rect): Rect =>
  a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0] + a[2], b[0] + b[2]) - Math.min(a[0], b[0]), Math.max(a[1] + a[3], b[1] + b[3]) - Math.min(a[1], b[1])] : b

const inside = (p: { x: number; y: number }, r: Rect): boolean => p.x >= r[0] && p.x <= r[0] + r[2] && p.y >= r[1] && p.y <= r[1] + r[3]

const opBox = (op: readonly unknown[]): Rect => [Number(op[1]), Number(op[2]), Number(op[3]), Number(op[4])]

export interface ViewSize {
  /** The stage in CSS px, and the phone's device pixel ratio. */
  readonly width: number
  readonly height: number
  readonly dpr: number
}

export interface LayoutViewOptions {
  readonly resources: LayoutResources
  /** The newest ROI pictures since the last frame (layout-video.ts · drain). */
  readonly videoFrames?: () => Map<number, RoiFrame>
  /** A frame was drawn (performance.now()). */
  readonly onDrawn?: (at: number) => void
}

export interface DragGroup {
  readonly nids: ReadonlySet<number>
  readonly box: Rect
  readonly track: Rect | null
  readonly top: number
}

export interface LayoutView {
  readonly list: LayoutList | null
  readonly scrollY: number
  /** Stage CSS px per document CSS px. */
  readonly zoom: number
  /** The viewport in document CSS px. */
  readonly docView: { readonly width: number; readonly height: number }
  readonly renderer: LayoutRenderer | null
  setList(list: LayoutList, newDocument: boolean): void
  /** A delta applied; null when it does not fit the list on screen (ask for the whole list again). */
  applyDelta(delta: LayoutDelta): { changed: number; damage: Rect | null } | null
  scrollTo(y: number): number
  resize(size: ViewSize): void
  redraw(rebuild?: boolean): void
  /** A frame soon, drawing only what it finds damaged (a new ROI picture). */
  tick(): void
  predict(nids: ReadonlySet<number> | null, dx: number): void
  rois(): { nid: number; rect: Rect }[]
  hit(p: { x: number; y: number }): LayoutEntry | null
  dragGroup(p: { x: number; y: number }): DragGroup | null
  /** Draw now and wait for the GPU (tests, snapshots). */
  drawNow(): void
  dispose(): void
}

export function createLayoutView(canvas: HTMLCanvasElement, initial: ViewSize, options: LayoutViewOptions): LayoutView {
  let size = initial
  let list: LayoutList | null = null
  let renderer: LayoutRenderer | null = null
  let rendererScale = 0
  let scrollY = 0
  let want: { rebuild: boolean; damage: Rect | null; full: boolean } | null = null
  let raf = 0
  let prediction: { nids: ReadonlySet<number>; dx: number } | null = null
  let disposed = false

  const zoom = (): number => (list && list.vw > 0 ? size.width / list.vw : 1)
  const docHeight = (): number => size.height / zoom()
  const maxScroll = (): number => Math.max(0, (list?.docH ?? 0) - docHeight())

  /** The renderer for the scale now: made again (same context) when the zoom or the ratio changed. */
  function ensureRenderer(): LayoutRenderer {
    const scale = size.dpr * zoom()
    canvas.width = Math.max(1, Math.round(size.width * size.dpr))
    canvas.height = Math.max(1, Math.round(size.height * size.dpr))
    if (renderer && Math.abs(scale - rendererScale) < 1e-3) return renderer
    renderer?.dispose()
    renderer = createLayoutRenderer(canvas, scale)
    rendererScale = scale
    return renderer
  }

  function request(kind: 'rebuild' | 'full' | 'damage', rect?: Rect): void {
    want ??= { rebuild: false, damage: null, full: false }
    if (kind === 'rebuild') want.rebuild = true
    if (kind === 'full') want.full = true
    if (kind === 'damage' && rect) want.damage = unite(want.damage, rect)
    if (!raf && !disposed) raf = requestAnimationFrame(frame)
  }

  function viewportRect(r: Rect, fixed: boolean): Rect | null {
    if (!list) return null
    const y = r[1] - (fixed ? list.sy : scrollY)
    const x0 = Math.max(0, r[0])
    const y0 = Math.max(0, y)
    const x1 = Math.min(list.vw, r[0] + r[2])
    const y1 = Math.min(docHeight(), y + r[3])
    return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null
  }

  function frame(): void {
    raf = 0
    if (!list || !want || !renderer || disposed) return
    const w = want
    want = null
    const frames = options.videoFrames?.() ?? new Map<number, RoiFrame>()
    for (const [nid, one] of frames) {
      if (renderer.setVideoFrame(nid, one.frame, one.rect)) w.rebuild = true
      else {
        const vr = viewportRect([one.rect[0], one.rect[1], one.rect[2], one.rect[3]], false)
        if (vr) w.damage = unite(w.damage, vr)
      }
      one.frame.close()
    }
    if (w.rebuild) {
      renderer.rebuild()
      w.full = true
    }
    // Nothing on screen changed (a tick whose ROI pictures were all off screen).
    if (!w.full && w.damage === null) return
    // The renderer's damage is in document px of the viewport: its scissor scales by zoom itself.
    renderer.draw(scrollY, w.full ? undefined : w.damage ?? undefined)
    options.onDrawn?.(performance.now())
  }

  const view: LayoutView = {
    get list() {
      return list
    },
    get scrollY() {
      return scrollY
    },
    get zoom() {
      return zoom()
    },
    get docView() {
      return { width: list?.vw ?? size.width, height: docHeight() }
    },
    get renderer() {
      return renderer
    },
    setList(next, newDocument) {
      const was = list
      list = next
      if (newDocument) scrollY = Math.min(scrollY, maxScroll())
      const r = ensureRenderer()
      if (prediction) r.setPredicted(prediction.nids, prediction.dx)
      r.setList(next, options.resources, newDocument || was === null)
      request('full')
    },
    applyDelta(delta) {
      if (!list || !renderer) return null
      const prev = list
      const applied = applyLayoutDelta(prev, delta)
      if (!applied) return null
      list = applied.list
      let damage: Rect | null = null
      let wide = delta.stick !== undefined || delta.bg !== undefined || delta.sy !== undefined || (delta.docH !== undefined && scrollY > maxScroll())
      for (const entries of [prev.e, list.e]) {
        for (const entry of entries) {
          if (!applied.changed.has(entry.n)) continue
          if (entry.g !== undefined && entry.g > 1) wide = true
          const vr = viewportRect(entryBox(entry), entry.g === 1)
          if (vr) damage = unite(damage, vr)
        }
      }
      if (scrollY > maxScroll()) scrollY = maxScroll()
      renderer.setList(list, options.resources)
      if (wide) request('full')
      else if (damage) request('damage', damage)
      return { changed: applied.changed.size, damage }
    },
    scrollTo(y) {
      scrollY = Math.max(0, Math.min(y, maxScroll()))
      request('full')
      return scrollY
    },
    resize(next) {
      size = next
      if (!list) return
      ensureRenderer().setList(list, options.resources)
      scrollY = Math.min(scrollY, maxScroll())
      request('full')
    },
    redraw(rebuild = false) {
      request(rebuild ? 'rebuild' : 'full')
    },
    tick() {
      request('damage')
    },
    predict(nids, dx) {
      const old = prediction
      prediction = nids ? { nids, dx } : null
      if (!renderer || !list) return
      if (renderer.setPredicted(nids, dx)) return request('rebuild')
      if (!nids) return
      let damage: Rect | null = null
      for (const entry of list.e) {
        if (!nids.has(entry.n)) continue
        const b = entryBox(entry)
        for (const d of [old ? old.dx : 0, dx]) {
          const vr = viewportRect([b[0] + d, b[1], b[2], b[3]], false)
          if (vr) damage = unite(damage, vr)
        }
      }
      if (damage) request('damage', damage)
    },
    rois() {
      if (!list) return []
      // Frames, canvases, video: the finger goes to the Mac there. An image drawn from the card's pixels is not one (it scrolls).
      return list.e.flatMap((entry) => entry.o.filter((op) => op[0] === 9 && !String(op[5]).startsWith('img')).map((op) => ({ nid: entry.n, rect: opBox(op) })))
    },
    hit(p) {
      if (!list) return null
      for (let i = list.e.length - 1; i >= 0; i -= 1) {
        const entry = list.e[i]
        if (entry.g === 1) continue
        if (entry.o.some((op) => inside(p, opBox(op)))) return entry
      }
      return null
    },
    dragGroup(p) {
      if (!list) return null
      let top: LayoutEntry | null = null
      for (let i = list.e.length - 1; i >= 0 && !top; i -= 1) {
        const entry = list.e[i]
        if (entry.h === 'd' && entry.o.some((op) => op[0] !== 6 && inside(p, opBox(op)))) top = entry
      }
      if (!top) return null
      const b = entryBox(top)
      const nids = new Set<number>([top.n])
      for (const entry of list.e) {
        const eb = entryBox(entry)
        if (eb[0] >= b[0] - 1 && eb[1] >= b[1] - 1 && eb[0] + eb[2] <= b[0] + b[2] + 1 && eb[1] + eb[3] <= b[1] + b[3] + 1) nids.add(entry.n)
      }
      // The track it slides in: the smallest entry around it that is wider (clamps the prediction).
      let track: Rect | null = null
      for (const entry of list.e) {
        if (nids.has(entry.n)) continue
        const eb = entryBox(entry)
        const around = eb[0] <= b[0] + 1 && eb[0] + eb[2] >= b[0] + b[2] - 1 && eb[1] <= b[1] + 1 && eb[1] + eb[3] >= b[1] + b[3] - 1
        if (around && eb[2] > b[2] + 4 && (!track || eb[2] * eb[3] < track[2] * track[3])) track = eb
      }
      return { nids, box: b, track, top: top.n }
    },
    drawNow() {
      if (!renderer || !list) return
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      want = { rebuild: want?.rebuild ?? false, damage: null, full: true }
      frame()
      renderer.sync()
    },
    dispose() {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      renderer?.dispose()
      renderer = null
      list = null
    }
  }
  return view
}
