/**
 * THE DRAWING OPERATIONS OF ONE LAYOUT OBJECT (layout-convert.ts walks the
 * document and calls these; shared/layout-list.ts documents every op).
 * Geometry in document CSS px, rounded to 1/100 px.
 */
import type { LayoutOp } from '../../shared/layout-list'
import { LAYOUT_STRING_MAX } from '../../shared/layout-list-read'
import { SECRET_AUTOCOMPLETE } from '../../shared/layout-sanitize'
import { backgroundLayers, cornerRadius, cssColor, px, round2 as r2, shadows, type LayoutStyle } from './layout-css'
import type { DocumentIndex } from './layout-snapshot'

export type StyleReader = (name: LayoutStyle) => string
export type Rect = readonly number[]

const DOT = '•'
/** imageId answers: its bytes are on their way, or there are none (drawn from the card's own pixels). */
export const IMAGE_WAITING = -1
export const IMAGE_NONE = -2
export const TEXT_INPUTS = new Set(['text', 'email', 'search', 'url', 'tel', 'number', 'password', ''])
const BUTTON_INPUTS = new Set(['submit', 'button', 'reset'])
const PLACEHOLDER = '#757575'

export interface OpContext {
  readonly ix: DocumentIndex
  /** A font's index in the list's font table (added when new). */
  readonly fontIndex: (css: string, letterSpacing: number) => number
  /** An image's id in the list; IMAGE_WAITING while its bytes are asked for; IMAGE_NONE when there are none to have. */
  readonly imageId: (url: string) => number
  /** An identical svg's id in the list's table, or -1 past its budget. */
  readonly svgId: (markup: string) => number
  /** The second lock: a field the secret book holds (layout-secrets.ts), whatever the snapshot says. */
  readonly sensitive: (backendNodeId: number) => boolean
}

const radii = (s: StyleReader, w: number, h: number): number | number[] => {
  const corners = (['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'] as const).map((k) =>
    r2(cornerRadius(s(k), w, h))
  )
  return corners.every((v) => v === corners[0]) ? corners[0] : corners
}

export function fontOf(ctx: OpContext, s: StyleReader): number {
  const style = s('font-style')
  const css = `${style && style !== 'normal' ? `${style} ` : ''}${s('font-weight')} ${s('font-size')} ${s('font-family')}`.slice(0, 500)
  const ls = s('letter-spacing')
  return ctx.fontIndex(css, ls && ls !== 'normal' ? r2(parseFloat(ls) || 0) : 0)
}

const clip = (text: string): string => (text.length > LAYOUT_STRING_MAX ? text.slice(0, LAYOUT_STRING_MAX) : text)

/** One op per text box of a text layout object, at the Mac's exact box. */
export function textOps(ctx: OpContext, li: number, s: StyleReader): LayoutOp[] {
  const { ix } = ctx
  const boxes = ix.boxesOf.get(li) ?? []
  const fill = cssColor(s('-webkit-text-fill-color'))
  if (!fill || boxes.length === 0) return []
  const text = ix.str(ix.L.text[li])
  const security = s('-webkit-text-security')
  const masked = security !== 'none' && security !== ''
  const line = s('text-decoration-line')
  const deco = line && line !== 'none' ? [line, cssColor(s('text-decoration-color')) ?? fill, s('text-decoration-style')] : 0
  const font = fontOf(ctx, s)
  const ops: LayoutOp[] = []
  const tb = ix.doc.textBoxes
  for (const k of boxes) {
    let slice = text.substr(tb.start[k], tb.length[k])
    if (!slice.trim()) continue
    if (masked) slice = DOT.repeat([...slice].length)
    const [x, y, w, h] = tb.bounds[k]
    ops.push([6, r2(x), r2(y), r2(w), r2(h), clip(slice), font, fill, deco, 0])
  }
  return ops
}

/** Whether an INPUT/TEXTAREA with these attributes is secret by what it is now. */
export function secretByAttributes(attrs: Record<string, string>): boolean {
  const type = (attrs.type ?? '').toLowerCase()
  return type === 'password' || type === 'hidden' || SECRET_AUTOCOMPLETE.test(attrs.autocomplete ?? '')
}

/** Form-control text (it lives in the UA shadow DOM, which the snapshot omits) and approximated controls. */
export function controlOps(ctx: OpContext, n: number, s: StyleReader, b: Rect, attrs: Record<string, string>): LayoutOp[] {
  const { ix } = ctx
  const name = ix.name(n)
  const [bx, by, bw, bh] = b
  const cx = bx + px(s('border-left-width')) + px(s('padding-left'))
  const cy = by + px(s('border-top-width')) + px(s('padding-top'))
  const cw = bw - (cx - bx) - px(s('border-right-width')) - px(s('padding-right'))
  const ch = bh - (cy - by) - px(s('border-bottom-width')) - px(s('padding-bottom'))
  const font = fontOf(ctx, s)
  const fill = cssColor(s('color')) ?? '#000000'
  const type = (attrs.type ?? '').toLowerCase()
  const textOp = (text: string, color: string, flags: number): LayoutOp => [6, r2(cx), r2(cy), r2(cw), r2(ch), clip(text), font, color, 0, flags]
  const placeholder = (): LayoutOp[] => (attrs.placeholder ? [textOp(attrs.placeholder, PLACEHOLDER, 1)] : [])
  // A field masked only by CSS (-webkit-text-security: disc|circle|square) holds a secret all the same.
  const security = s('-webkit-text-security')
  const cssMasked = security !== 'none' && security !== ''
  const secret = cssMasked || secretByAttributes(attrs) || ctx.sensitive(ix.N.backendNodeId[n])
  if (name === 'INPUT' && (type === 'checkbox' || type === 'radio')) {
    return [[10, r2(bx), r2(by), r2(bw), r2(bh), type, ix.checked.has(n) ? 1 : 0, '#0b57d0']]
  }
  if (name === 'INPUT' && type === 'hidden') return []
  if (name === 'INPUT' && (TEXT_INPUTS.has(type) || secret)) {
    const value = ix.str(ix.inputValue.get(n) ?? -1)
    if (secret) return value ? [textOp(DOT.repeat([...value].length), fill, 1)] : placeholder()
    return value ? [textOp(value, fill, 1)] : placeholder()
  }
  if (name === 'INPUT' && BUTTON_INPUTS.has(type)) {
    const label = ix.str(ix.inputValue.get(n) ?? -1) || attrs.value || (type === 'reset' ? 'Reset' : 'Submit')
    return [textOp(label, fill, 2)]
  }
  if (name === 'TEXTAREA') {
    const value = ix.str(ix.textValue.get(n) ?? -1) || ix.str(ix.inputValue.get(n) ?? -1)
    if (secret) return value ? [textOp(DOT.repeat([...value.split('\n')[0]].length), fill, 1)] : placeholder()
    return value ? [textOp(value.split('\n')[0], fill, 1)] : placeholder()
  }
  if (name === 'SELECT') {
    const kids = ix.children[n]
    const option = kids.find((c) => ix.selected.has(c)) ?? kids.find((c) => ix.name(c) === 'OPTION')
    const label = option === undefined ? '' : ix.children[option].map((c) => ix.str(ix.N.nodeValue[c])).join('').trim()
    return [textOp(label, fill, 1), [10, r2(bx), r2(by), r2(bw), r2(bh), 'select', 0, fill]]
  }
  return []
}

/** An inline box's background spans the text it holds, per line (its bounds would cover the whole block). */
function inlineFragments(ix: DocumentIndex, n: number, b: Rect): Rect[] {
  const lines = new Map<number, number[]>()
  const stack = [n]
  let visited = 0
  while (stack.length > 0 && visited < 2000) {
    const m = stack.pop() as number
    visited += 1
    const li = ix.layoutOf.get(m)
    if (li !== undefined && ix.N.nodeType[m] === 3) {
      for (const k of ix.boxesOf.get(li) ?? []) {
        const [x, y, w, h] = ix.doc.textBoxes.bounds[k]
        const key = Math.round(y)
        const cur = lines.get(key)
        lines.set(key, cur ? [Math.min(cur[0], x), Math.min(cur[1], y), Math.max(cur[2], x + w), Math.max(cur[3], y + h)] : [x, y, x + w, y + h])
      }
    }
    stack.push(...ix.children[m])
  }
  if (lines.size <= 1) return [b]
  return [...lines.values()].map(([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0])
}

/** Shadows, background color, background layers (gradients, images by id), inset shadows, borders. */
export function boxOps(ctx: OpContext, n: number, s: StyleReader, b: Rect): LayoutOp[] {
  const ops: LayoutOp[] = []
  const [x, y, w, h] = b
  if (!(w > 0 && h > 0)) return ops
  const rr = radii(s, w, h)
  const sh = shadows(s('box-shadow'))
  for (const v of sh.filter((q) => !q.inset)) ops.push([3, r2(x), r2(y), r2(w), r2(h), v.color, r2(v.blur), r2(v.spread), r2(v.x), r2(v.y), rr, 0])
  const bg = cssColor(s('background-color'))
  const frags = s('display') === 'inline' ? inlineFragments(ctx.ix, n, b) : [b]
  if (bg) for (const [fx, fy, fw, fh] of frags) ops.push([1, r2(fx), r2(fy), r2(fw), r2(fh), bg, frags.length > 1 ? 0 : rr])
  const layers = backgroundLayers(s('background-image'), s('background-size'), s('background-position'), s('background-repeat'))
  for (const layer of [...layers].reverse()) {
    if (layer.kind === 'gradient') ops.push([4, r2(x), r2(y), r2(w), r2(h), layer.gradient, rr])
    else if (layer.kind === 'url') {
      const id = ctx.imageId(layer.url)
      // A background with no bytes is left out: it is decoration, and its box draws its colour.
      if (id >= 0) ops.push([5, r2(x), r2(y), r2(w), r2(h), id, 'bg', layer.pos.slice(0, 64), rr, layer.size.slice(0, 64), layer.rep.slice(0, 32)])
    }
  }
  for (const v of sh.filter((q) => q.inset)) ops.push([3, r2(x), r2(y), r2(w), r2(h), v.color, r2(v.blur), r2(v.spread), r2(v.x), r2(v.y), rr, 1])
  const sides = ['top', 'right', 'bottom', 'left'] as const
  const styles = sides.map((k) => s(`border-${k}-style`))
  const widths = sides.map((k, i) => (styles[i] === 'none' || styles[i] === 'hidden' ? 0 : r2(px(s(`border-${k}-width`)))))
  if (widths.some((v) => v > 0)) {
    const colors = sides.map((k) => cssColor(s(`border-${k}-color`)))
    const one = colors.every((c) => c === colors[0])
    if (colors.some(Boolean)) for (const [fx, fy, fw, fh] of frags) ops.push([2, r2(fx), r2(fy), r2(fw), r2(fh), widths, one ? colors[0] : colors, frags.length > 1 ? 0 : rr])
  }
  return ops
}

/** The content box of an <img>, and its op when the image's bytes are here. */
export function imageOp(ctx: OpContext, n: number, s: StyleReader, b: Rect, attrs: Record<string, string>): LayoutOp | null {
  const { ix } = ctx
  const src = ix.currentSrc.has(n) ? ix.str(ix.currentSrc.get(n)) : attrs.src
  if (!src) return null
  const cx = b[0] + px(s('border-left-width')) + px(s('padding-left'))
  const cy = b[1] + px(s('border-top-width')) + px(s('padding-top'))
  const cw = b[2] - (cx - b[0]) - px(s('border-right-width')) - px(s('padding-right'))
  const ch = b[3] - (cy - b[1]) - px(s('border-bottom-width')) - px(s('padding-bottom'))
  if (!(cw > 0 && ch > 0)) return null
  const id = ctx.imageId(src)
  // No bytes: a neutral placeholder on the phone; one with none to have is also an ROI, drawn from the card's screen.
  if (id === IMAGE_WAITING) return [9, r2(cx), r2(cy), r2(cw), r2(ch), 'imgwait']
  if (id < 0) return [9, r2(cx), r2(cy), r2(cw), r2(ch), 'img']
  return [5, r2(cx), r2(cy), r2(cw), r2(ch), id, s('object-fit').slice(0, 16), s('object-position').slice(0, 64), radii(s, b[2], b[3])]
}
