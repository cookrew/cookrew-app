/**
 * TEXT IN THE LAYOUT VIEW: the phone's own fonts, placed at the Mac's text-box
 * positions (ported from the layout spike's viewer/text.js, whose measured
 * choices it keeps).
 *
 * Fonts are resolved by a 2D canvas, so fallback and shaping are the browser's.
 * A run's clusters are positioned by prefix widths (each cluster ends where the
 * text through it ends: kerning lands where it applies, as MyGo does), the
 * baseline is computed with metrics rounded at device scale (Blink lays out in
 * device pixels), and glyphs are rasterized once into atlas pages at quarter-
 * pixel phases, in a grey of their text's luminance, and tinted on the GPU.
 */
import type { LayoutFont, LayoutOp } from '../../../shared/layout-list'

const EMOJI = /\p{Extended_Pictographic}/u

export interface ResolvedFont {
  readonly css: string
  readonly ls: number
  readonly size: number
  readonly asc: number
  readonly desc: number
  readonly key: string
}

export interface Cluster {
  readonly s: string
  x: number
  readonly w: number
  readonly emoji: boolean
}

export interface RunLayout {
  readonly f: ResolvedFont
  readonly clusters: readonly Cluster[]
  /** Scale applied to advances (fit to the Mac's box width). */
  readonly k: number
  readonly left: number
  readonly runW: number
  readonly base: number
}

export interface TextSystem {
  layout(op: LayoutOp, fonts: readonly LayoutFont[], fit: boolean): RunLayout
}

type Ctx2D = OffscreenCanvasRenderingContext2D

const FONT_HEAD = /^((?:italic |oblique )?\S+ [\d.]+px) (.*)$/

export function createTextSystem(scale: number): TextSystem {
  const ctx = new OffscreenCanvas(8, 8).getContext('2d') as Ctx2D
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const fontCache = new Map<string, ResolvedFont>()
  const widthCache = new Map<string, Map<string, number>>()

  function font(entry: LayoutFont | undefined): ResolvedFont {
    const [rawCss, ls] = entry ?? ['400 16px sans-serif', 0]
    const key = `${rawCss}|${ls}`
    const hit = fontCache.get(key)
    if (hit) return hit
    let css = rawCss
    ctx.font = '1px serif'
    ctx.font = css
    if (ctx.font === '1px serif') {
      // Some family lists do not parse in canvas: keep only plain names, then the generic family.
      const m = css.match(FONT_HEAD)
      const families = m ? m[2].split(',').map((f) => f.trim()).filter((f) => /^("[^"]+"|[A-Za-z][\w -]*)$/.test(f)) : []
      css = `${m ? m[1] : '16px'} ${families.length ? families.join(', ') : 'sans-serif'}`
      ctx.font = css
    }
    const size = parseFloat(css.match(/([\d.]+)px/)?.[1] ?? '16')
    // Canvas reports font-box metrics in whole px: measured at device size they round where Blink's do.
    ctx.font = css.replace(/([\d.]+)px/, (_, v: string) => `${parseFloat(v) * scale}px`)
    const mt = ctx.measureText('Hxg')
    const resolved: ResolvedFont = {
      css,
      ls: ls || 0,
      size,
      asc: mt.fontBoundingBoxAscent / scale,
      desc: mt.fontBoundingBoxDescent / scale,
      key
    }
    ctx.font = css
    fontCache.set(key, resolved)
    return resolved
  }

  function use(f: ResolvedFont): void {
    if (ctx.font !== f.css) ctx.font = f.css
    ctx.letterSpacing = `${f.ls}px`
  }

  function clusterWidth(f: ResolvedFont, cluster: string): number {
    let widths = widthCache.get(f.key)
    if (!widths) {
      widths = new Map()
      widthCache.set(f.key, widths)
    }
    let w = widths.get(cluster)
    if (w === undefined) {
      use(f)
      w = ctx.measureText(cluster).width
      widths.set(cluster, w)
    }
    return w
  }

  /** Baseline (CSS px) of a run drawn in box y..y+h, centred as Chrome centres the font box, rounded at device scale. */
  function baseline(f: ResolvedFont, y: number, h: number): number {
    const a = Math.round(f.asc * scale)
    const d = Math.round(f.desc * scale)
    return (y * scale + (h * scale - (a + d)) / 2 + a) / scale
  }

  function layout(op: LayoutOp, fonts: readonly LayoutFont[], fit: boolean): RunLayout {
    const x = op[1] as number
    const y = op[2] as number
    const w = op[3] as number
    const h = op[4] as number
    const text = typeof op[5] === 'string' ? op[5] : ''
    const fi = typeof op[6] === 'number' ? op[6] : 0
    const flags = typeof op[9] === 'number' ? op[9] : 0
    const f = font(fonts[fi])
    const clusters: Cluster[] = []
    let sum = 0
    for (const { segment } of segmenter.segment(text)) {
      const cw = clusterWidth(f, segment)
      clusters.push({ s: segment, x: sum, w: cw, emoji: EMOJI.test(segment) && !/^[\d#*]$/.test(segment) })
      sum += cw
    }
    use(f)
    const runW = clusters.length > 1 ? ctx.measureText(text).width : sum
    if (clusters.length > 1) {
      let end = 0
      for (const c of clusters) {
        end += c.s.length
        c.x = ctx.measureText(text.slice(0, end)).width - c.w
      }
      sum = runW
    }
    const kern = sum > 0 ? runW / sum : 1
    let k = kern
    let left = x
    if (flags & 2) left = x + (w - runW) / 2
    else if (fit && !(flags & 1) && runW > 0) k = (w / runW) * kern
    return { f, clusters, k, left, runW, base: baseline(f, y, h) }
  }

  return { layout }
}

export interface AtlasCell {
  readonly page: number
  readonly ax: number
  readonly ay: number
  readonly aw: number
  readonly ah: number
  readonly ox: number
  readonly oy: number
}

export interface AtlasPage {
  readonly id: number
  readonly canvas: OffscreenCanvas
  readonly ctx: Ctx2D
  x: number
  y: number
  rowH: number
  dirtyY0: number
  dirtyY1: number
}

export interface Atlas {
  readonly pages: readonly AtlasPage[]
  readonly size: number
  glyph(f: ResolvedFont, cluster: string, shade: number, sub: number, emoji: boolean): AtlasCell
  shadeOf(color: string): number
  /** Glyphs rasterized so far. */
  count(): number
  /** Rises when a page was wiped: instances built before point at glyphs that are gone. */
  epoch(): number
}

/** At most this many atlas pages (2048² each): past it the oldest glyphs are not kept apart, the page is reset. */
const PAGES_MAX = 6

/** Glyph atlas pages (2D canvases) with shelf packing; the renderer uploads their dirty rows. */
export function createAtlas(scale: number, size = 2048): Atlas {
  const pages: AtlasPage[] = []
  const cells = new Map<string, AtlasCell>()
  const metrics = new OffscreenCanvas(8, 8).getContext('2d') as Ctx2D
  let glyphs = 0
  let wiped = 0

  function newPage(): AtlasPage {
    const canvas = new OffscreenCanvas(size, size)
    const ctx = canvas.getContext('2d') as Ctx2D
    ctx.textBaseline = 'alphabetic'
    const page: AtlasPage = { id: pages.length, canvas, ctx, x: 1, y: 1, rowH: 0, dirtyY0: size, dirtyY1: 0 }
    pages.push(page)
    return page
  }

  function shadeOf(color: string): number {
    const v = (i: number): number => parseInt(color.slice(i, i + 2), 16) / 255
    const lum = color[0] === '#' && color.length >= 7 ? 0.2126 * v(1) + 0.7152 * v(3) + 0.0722 * v(5) : 0
    return Math.round(lum * 3) / 3
  }

  function glyph(f: ResolvedFont, cluster: string, shade: number, sub: number, emoji: boolean): AtlasCell {
    const key = `${f.key}|${cluster}|${emoji ? 'c' : shade}|${sub}`
    const hit = cells.get(key)
    if (hit) return hit
    metrics.font = f.css
    const m = metrics.measureText(cluster)
    const pad = 2
    const left = Math.ceil(m.actualBoundingBoxLeft * scale) + pad
    const right = Math.ceil(m.actualBoundingBoxRight * scale) + pad + 1
    const asc = Math.ceil(m.actualBoundingBoxAscent * scale) + pad
    const desc = Math.ceil(m.actualBoundingBoxDescent * scale) + pad
    const w = Math.min(size - 2, Math.max(1, left + right))
    const h = Math.min(size - 2, Math.max(1, asc + desc))
    let page = pages[pages.length - 1] ?? newPage()
    if (page.x + w + 1 > size) {
      page.x = 1
      page.y += page.rowH + 1
      page.rowH = 0
    }
    if (page.y + h + 1 > size) page = pages.length < PAGES_MAX ? newPage() : recycle(page)
    const cell: AtlasCell = { page: page.id, ax: page.x, ay: page.y, aw: w, ah: h, ox: left, oy: asc }
    const ctx = page.ctx
    ctx.setTransform(scale, 0, 0, scale, page.x + left + sub, page.y + asc)
    ctx.font = f.css
    ctx.letterSpacing = '0px'
    const g = Math.round(shade * 255)
    ctx.fillStyle = emoji ? '#000' : `rgb(${g},${g},${g})`
    ctx.fillText(cluster, 0, 0)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    page.dirtyY0 = Math.min(page.dirtyY0, page.y)
    page.dirtyY1 = Math.max(page.dirtyY1, page.y + h)
    page.x += w + 1
    page.rowH = Math.max(page.rowH, h)
    cells.set(key, cell)
    glyphs += 1
    return cell
  }

  /** Every page full: the last one is wiped and its cells forgotten (bounded memory over a long session). */
  function recycle(page: AtlasPage): AtlasPage {
    wiped += 1
    for (const [key, cell] of cells) if (cell.page === page.id) cells.delete(key)
    page.ctx.clearRect(0, 0, size, size)
    page.x = 1
    page.y = 1
    page.rowH = 0
    page.dirtyY0 = 0
    page.dirtyY1 = size
    return page
  }

  return { pages, size, glyph, shadeOf, count: () => glyphs, epoch: () => wiped }
}
