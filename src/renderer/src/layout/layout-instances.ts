/**
 * ONE LIST ENTRY AS GPU INSTANCES (layout-gl.ts draws them).
 *
 * Every op of an entry becomes one or more STRIDE-float instances, each with the
 * texture it samples (null: none). Text is laid out with the phone's fonts at
 * the Mac's box (layout-text.ts); images, gradients and svgs ask the renderer
 * for their texture, which says whether it is there yet. An entry that waits on
 * something (an image not arrived, an ROI's video) is `incomplete`, and its
 * instances are made again on the next build instead of kept.
 */
import type { LayoutEntry, LayoutFont, LayoutOp } from '../../../shared/layout-list'
import { imagePlacements, rgba } from './layout-paint'
import { KIND, STRIDE } from './layout-shaders'

/** What an image the phone cannot draw yet looks like: a light neutral grey. */
export const IMAGE_PLACEHOLDER = '#eceef1'
import type { Atlas, TextSystem } from './layout-text'

export type Instance = readonly [texture: string | null, values: Float32Array]

export interface InstanceSources {
  readonly scale: number
  readonly fit: boolean
  readonly fonts: readonly LayoutFont[]
  readonly text: TextSystem
  readonly atlas: Atlas
  /** The texture key of a gradient op, made now if need be (always there). */
  gradient(op: LayoutOp): string
  /** An image's texture key and natural size for this op, or null while it has not arrived. */
  image(id: number, op: LayoutOp): { key: string; w: number; h: number } | null
  /** An svg's texture key at this size, or null while it is decoding. */
  /** An svg by its list id (op 8), rasterized at the size it is drawn. */
  svg(svgId: number, w: number, h: number): string | null
  /** The newest video of an ROI node: its texture key and the document rect it covers. */
  video(nid: number): { key: string; rect: readonly number[] } | null
}

type Quad = readonly [number, number, number, number]

const radii4 = (r: unknown): Quad =>
  Array.isArray(r) ? [Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0, Number(r[3]) || 0] : [Number(r) || 0, Number(r) || 0, Number(r) || 0, Number(r) || 0]

function premul(color: unknown, alpha = 1): Quad {
  const [r, g, b, a] = rgba(typeof color === 'string' ? color : null)
  const k = a * alpha
  return [r * k, g * k, b * k, k]
}

const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

export function entryInstances(entry: LayoutEntry, group: number, src: InstanceSources): { instances: Instance[]; incomplete: boolean } {
  const out: Instance[] = []
  let incomplete = false
  const clip: Quad = entry.c ? [entry.c[0], entry.c[1], entry.c[2], entry.c[3]] : [0, 0, -1, -1]
  const alpha = entry.a ?? 1
  const push = (texture: string | null, kind: number, rect: Quad, radii: Quad, color: Quad | null, color2: Quad | null, widths: Quad | null, uv: Quad | null, cast?: Quad): void => {
    const v = new Float32Array(STRIDE)
    v.set(rect, 0)
    v.set(radii, 4)
    if (color) v.set(color, 8)
    if (color2) v.set(color2, 12)
    if (widths) v.set(widths, 16)
    v.set(uv ?? [0, 0, 1, 1], 20)
    v.set(clip, 24)
    v[28] = kind
    v[29] = group
    v[30] = alpha
    v.set(cast ?? rect, 32)
    out.push([texture, v])
  }
  const zero: Quad = [0, 0, 0, 0]
  for (const op of entry.o) {
    const kind = op[0]
    const box: Quad = [num(op[1]), num(op[2]), num(op[3]), num(op[4])]
    if (kind === 1) push(null, KIND.fill, box, radii4(op[6]), premul(op[5]), null, null, null)
    else if (kind === 2) {
      const widths = radii4(op[5])
      if (Array.isArray(op[6])) {
        op[6].forEach((color, side) => {
          if (!color || !widths[side]) return
          const w: [number, number, number, number] = [0, 0, 0, 0]
          w[side] = widths[side]
          push(null, KIND.border, box, radii4(op[7]), null, premul(color), w, null)
        })
      } else if (op[6]) push(null, KIND.border, box, radii4(op[7]), null, premul(op[6]), widths, null)
    } else if (kind === 3) {
      const [x, y, w, h] = box
      const blur = num(op[6])
      const spread = num(op[7])
      const dx = num(op[8])
      const dy = num(op[9])
      const inset = num(op[11])
      const s = inset ? -spread : spread
      const rect: Quad = inset ? [x + dx + spread, y + dy + spread, w - 2 * spread, h - 2 * spread] : [x + dx - s, y + dy - s, w + 2 * s, h + 2 * s]
      const base = radii4(op[10])
      const rr: Quad = inset ? base : [Math.max(0, base[0] + s), Math.max(0, base[1] + s), Math.max(0, base[2] + s), Math.max(0, base[3] + s)]
      push(null, KIND.shadow, rect, rr, premul(op[5]), null, [blur / 2, inset, 0, 0], null, box)
    } else if (kind === 4) {
      push(src.gradient(op), KIND.texture, box, radii4(op[6]), null, null, null, [0, 0, 1, 1], box)
    } else if (kind === 5) {
      const id = num(op[5])
      const got = src.image(id, op)
      if (!got) {
        incomplete = true
        continue
      }
      for (const p of imagePlacements(op, got.w, got.h)) {
        push(got.key, KIND.texture, [p.dx, p.dy, p.dw, p.dh], radii4(op[8]), null, null, null, [p.sx / got.w, p.sy / got.h, (p.sx + p.sw) / got.w, (p.sy + p.sh) / got.h], box)
      }
    } else if (kind === 6) {
      textInstances(op, src, push)
    } else if (kind === 8) {
      const key = typeof op[5] === 'number' ? src.svg(op[5], box[2], box[3]) : null
      if (!key) {
        incomplete = true
        continue
      }
      push(key, KIND.texture, box, zero, null, null, null, [0, 0, 1, 1], box)
    } else if (kind === 9) {
      // An image the phone has no bytes for ('img', 'imgwait') is a calm neutral box, never a broken look;
      // the card's own pixels are drawn over it when they come (an 'img' ROI). Frames, canvases, video: hatched.
      if (typeof op[5] === 'string' && op[5].startsWith('img')) push(null, KIND.fill, box, zero, premul(IMAGE_PLACEHOLDER), null, null, null)
      else push(null, KIND.hatch, box, zero, null, null, null, null)
      const video = src.video(entry.n)
      if (video) {
        const r = video.rect
        const rect: Quad = [num(r[0]), num(r[1]), num(r[2]), num(r[3])]
        push(video.key, KIND.texture, rect, zero, null, null, null, [0, 0, 1, 1], rect)
      }
      incomplete = true
    } else if (kind === 10) {
      controlInstances(op, push)
    }
  }
  return { instances: out, incomplete }
}

type Push = (texture: string | null, kind: number, rect: Quad, radii: Quad, color: Quad | null, color2: Quad | null, widths: Quad | null, uv: Quad | null, cast?: Quad) => void

function textInstances(op: LayoutOp, src: InstanceSources, push: Push): void {
  const color = typeof op[7] === 'string' ? op[7] : '#000000'
  const deco = op[8]
  const flags = num(op[9])
  const scale = src.scale
  const run = src.text.layout(op, src.fonts, src.fit)
  const shade = src.atlas.shadeOf(color)
  const col = premul(color)
  const baseDev = Math.round(run.base * scale)
  const widthSum = run.clusters.reduce((sum, c) => sum + c.w, 0)
  const squeeze = src.fit ? run.k / (run.runW > 0 ? run.runW / Math.max(1e-6, widthSum) : 1) : 1
  const zero: Quad = [0, 0, 0, 0]
  for (const c of run.clusters) {
    if (!c.s.trim()) continue
    const xDev = (run.left + c.x * run.k) * scale
    let base = Math.floor(xDev)
    let sub = Math.round((xDev - base) * 4) / 4
    if (sub >= 1) {
      base += 1
      sub = 0
    }
    const cell = src.atlas.glyph(run.f, c.s, shade, sub, c.emoji)
    const size = src.atlas.size
    const rect: Quad = [(base - cell.ox) / scale, (baseDev - cell.oy) / scale, (cell.aw / scale) * (src.fit ? squeeze : 1), cell.ah / scale]
    const uv: Quad = [cell.ax / size, cell.ay / size, (cell.ax + cell.aw) / size, (cell.ay + cell.ah) / size]
    push(`atlas${cell.page}`, c.emoji ? KIND.color : KIND.glyph, rect, zero, col, null, null, uv)
  }
  if (Array.isArray(deco)) {
    const line = String(deco[0] ?? '')
    const dcol = typeof deco[1] === 'string' ? deco[1] : color
    const w = run.runW * (src.fit && !(flags & 1) ? run.k / (run.runW / Math.max(1e-6, widthSum)) : 1)
    const thick = Math.max(1 / scale, run.f.size / 15)
    const ys: number[] = []
    if (line.includes('underline')) ys.push(run.base + run.f.size * 0.11)
    if (line.includes('line-through')) ys.push(run.base - run.f.size * 0.3)
    if (line.includes('overline')) ys.push(run.base - run.f.asc)
    for (const y of ys) push(null, KIND.fill, [run.left, Math.round(y * scale) / scale, w, thick], zero, premul(dcol), null, null, null)
  }
}

function controlInstances(op: LayoutOp, push: Push): void {
  const [x, y, w, h] = [num(op[1]), num(op[2]), num(op[3]), num(op[4])]
  const kind = op[5]
  const checked = num(op[6])
  const color = typeof op[7] === 'string' ? op[7] : '#0b57d0'
  const r = (v: number): Quad => [v, v, v, v]
  if (kind === 'select') {
    const s = Math.min(10, h / 3)
    push(null, KIND.fill, [x + w - 12 - s, y + h / 2 - 1, s, 2], r(1), premul('#5f6368'), null, null, null)
    return
  }
  const radius = kind === 'radio' ? w / 2 : 2
  if (checked) push(null, KIND.fill, [x, y, w, h], r(radius), premul(color), null, null, null)
  else push(null, KIND.border, [x, y, w, h], r(radius), null, premul('#767676'), [1, 1, 1, 1], null)
  if (checked && kind === 'radio') push(null, KIND.fill, [x + w * 0.3, y + h * 0.3, w * 0.4, h * 0.4], r(w * 0.2), premul('#ffffff'), null, null, null)
  if (checked && kind === 'checkbox') push(null, KIND.fill, [x + w * 0.25, y + h * 0.45, w * 0.5, h * 0.12], r(1), premul('#ffffff'), null, null, null)
}
