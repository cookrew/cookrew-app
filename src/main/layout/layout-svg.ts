/**
 * AN INLINE <svg> REBUILT FROM SNAPSHOT NODES AS STANDALONE MARKUP the phone
 * rasterizes (layout-convert.ts, op 8). Computed fill/stroke are written
 * inline (CSS-styled icons keep their paint), currentColor resolved, and
 * `<use href="#id">` targets outside the subtree copied into <defs>.
 *
 * NO ADDRESS LEAVES THE MAC: an href or src that is not a fragment (`#id`),
 * any attribute holding url( other than url(#…), event handlers, style, class,
 * data-* and aria-* are dropped; <foreignObject>, <script>, <image>, <a>,
 * <style>, <iframe> and <use> of anything but a fragment are left out whole.
 * The walk is iterative and bounded (LAYOUT_SVG_NODES_MAX nodes, depth
 * LAYOUT_SVG_DEPTH_MAX, LAYOUT_SVG_MARKUP_MAX characters): past a bound the
 * icon is not drawn at all.
 */
import { STYLE_INDEX } from './layout-css'
import type { DocumentIndex } from './layout-snapshot'

export const LAYOUT_SVG_NODES_MAX = 4000
export const LAYOUT_SVG_DEPTH_MAX = 64
export const LAYOUT_SVG_MARKUP_MAX = 64 * 1024

const SKIPPED_TAGS = new Set(['foreignobject', 'script', 'image', 'a', 'style', 'iframe', 'video', 'audio', 'feimage', 'animate', 'set'])
/**
 * ONLY these attributes are copied (review 2026-12-05: a denylist let a relative URL or a token ride in).
 * Geometry, paint, gradients, markers and the text attributes an icon needs; `href`/\`xlink:href\` separately,
 * and only as a fragment. Anything else (style, class, data-*, aria-*, on*, src, formaction, fill with a url())
 * is dropped, and every copied value is refused if it names an address.
 */
const ALLOWED_ATTR = new Set([
  "d", "points", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height",
  "viewBox", "preserveAspectRatio", "pathLength", "transform", "opacity", "color",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap",
  "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stroke-miterlimit", "clip-rule", "clip-path",
  "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform", "spreadMethod", "fx", "fy", "fr",
  "patternUnits", "patternContentUnits", "patternTransform",
  "markerWidth", "markerHeight", "markerUnits", "refX", "refY", "orient", "marker-start", "marker-mid", "marker-end",
  "id", "version", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline", "letter-spacing", "textLength",
  "vector-effect", "shape-rendering"
])
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** An attribute value that names an address (url(…) that is not url(#…), or a scheme). */
const namesAddress = (value: string): boolean => /url\(\s*['"]?(?!#)/i.test(value) || /^\s*[a-z][a-z0-9+.-]*:/i.test(value)

function paintOf(ix: DocumentIndex, n: number): { fill: string; stroke: string; color: string; display: string } | null {
  const li = ix.layoutOf.get(n)
  if (li === undefined) return null
  const styles = ix.L.styles[li] ?? []
  const get = (name: 'fill' | 'stroke' | 'color' | 'display'): string => ix.str(styles[STYLE_INDEX[name]])
  return { fill: get('fill'), stroke: get('stroke'), color: get('color'), display: get('display') }
}

interface Walk {
  readonly out: string[]
  readonly used: Set<string>
  nodes: number
  length: number
  broken: boolean
}

function openTag(ix: DocumentIndex, n: number, rootColor: string, walk: Walk): string | null {
  const name = ix.name(n)
  if (!NAME.test(name) || SKIPPED_TAGS.has(name.toLowerCase())) return null
  const paint = paintOf(ix, n)
  if (paint && paint.display === 'none') return null
  const attrs = ix.attrsOf(n, false)
  const lower = name.toLowerCase()
  const parts = [name]
  for (const [key, raw] of Object.entries(attrs)) {
    const fragment = (key === 'href' || key === 'xlink:href') && raw.startsWith('#') && raw.length < 128
    if (fragment) {
      walk.used.add(raw.slice(1))
      parts.push(`${key}="${esc(raw)}"`)
      continue
    }
    if (!ALLOWED_ATTR.has(key)) continue
    const value = raw.replace(/currentColor/gi, rootColor)
    if (namesAddress(value) || value.length > 16 * 1024) continue
    parts.push(`${key}="${esc(value)}"`)
  }
  if (lower === 'use' && !parts.some((part) => part.startsWith('href=') || part.startsWith('xlink:href='))) return null
  if (paint && lower !== 'svg' && lower !== 'g' && lower !== 'defs' && lower !== 'symbol') {
    const style = [paint.fill && !namesAddress(paint.fill) ? `fill:${paint.fill}` : '', paint.stroke && paint.stroke !== 'none' && !namesAddress(paint.stroke) ? `stroke:${paint.stroke}` : '']
      .filter(Boolean)
      .join(';')
    if (style) parts.push(`style="${esc(style.replace(/currentcolor/gi, rootColor))}"`)
  }
  return `<${parts.join(' ')}>`
}

/** The markup of the subtree under `root` (not `root` itself unless `withRoot`), appended to walk.out. */
function subtree(ix: DocumentIndex, root: number, rootColor: string, walk: Walk, withRoot: boolean): void {
  type Step = { readonly n: number; readonly depth: number } | { readonly close: string }
  const stack: Step[] = withRoot ? [{ n: root, depth: 0 }] : [...ix.children[root]].reverse().map((n) => ({ n, depth: 1 }))
  const push = (text: string): void => {
    walk.out.push(text)
    walk.length += text.length
    if (walk.length > LAYOUT_SVG_MARKUP_MAX) walk.broken = true
  }
  while (stack.length > 0 && !walk.broken) {
    const step = stack.pop() as Step
    if ('close' in step) {
      push(step.close)
      continue
    }
    walk.nodes += 1
    if (walk.nodes > LAYOUT_SVG_NODES_MAX || step.depth > LAYOUT_SVG_DEPTH_MAX) {
      walk.broken = true
      return
    }
    const type = ix.N.nodeType[step.n]
    if (type === 3) {
      push(esc(ix.str(ix.N.nodeValue[step.n])))
      continue
    }
    if (type !== 1) continue
    const open = openTag(ix, step.n, rootColor, walk)
    if (open === null) continue
    push(open)
    stack.push({ close: `</${ix.name(step.n)}>` })
    const kids = ix.children[step.n]
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push({ n: kids[i], depth: step.depth + 1 })
  }
}

/** The markup of the svg at node n, sized w x h CSS px; null when it is past a bound. */
export function svgMarkup(ix: DocumentIndex, n: number, w: number, h: number, idIndex: ReadonlyMap<string, number>): string | null {
  const paint = paintOf(ix, n)
  const rootColor = paint?.color || 'rgb(0, 0, 0)'
  const attrs = ix.attrsOf(n, false)
  const head = ['xmlns="http://www.w3.org/2000/svg"', 'xmlns:xlink="http://www.w3.org/1999/xlink"', `width="${w}"`, `height="${h}"`]
  if (attrs.viewBox && !namesAddress(attrs.viewBox)) head.push(`viewBox="${esc(attrs.viewBox)}"`)
  if (attrs.preserveAspectRatio && !namesAddress(attrs.preserveAspectRatio)) head.push(`preserveAspectRatio="${esc(attrs.preserveAspectRatio)}"`)
  const fill = attrs.fill ? attrs.fill.replace(/currentColor/gi, rootColor) : paint?.fill
  if (fill && !namesAddress(fill)) head.push(`fill="${esc(fill)}"`)
  const walk: Walk = { out: [], used: new Set(), nodes: 0, length: 0, broken: false }
  subtree(ix, n, rootColor, walk, false)
  if (walk.broken) return null
  const inside = new Set<string>()
  const ids: number[] = [n]
  while (ids.length > 0) {
    const m = ids.pop() as number
    const id = ix.attrsOf(m, false).id
    if (id) inside.add(id)
    ids.push(...ix.children[m])
    if (inside.size > LAYOUT_SVG_NODES_MAX) break
  }
  const body = walk.out.join('')
  const defs: Walk = { out: [], used: new Set(), nodes: walk.nodes, length: walk.length, broken: false }
  for (const id of walk.used) {
    const target = idIndex.get(id)
    if (inside.has(id) || target === undefined) continue
    subtree(ix, target, rootColor, defs, true)
    if (defs.broken) return null
  }
  const defsText = defs.out.length ? `<defs>${defs.out.join('')}</defs>` : ''
  return `<svg ${head.join(' ')}>${defsText}${body}</svg>`
}
