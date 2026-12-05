/**
 * THE COMPUTED STYLES THE LAYOUT STREAM ASKS CHROME FOR, AND THEIR PARSERS
 * (layout-convert.ts reads them by name). Pure functions of the strings
 * DOMSnapshot hands back.
 */

/** Asked for in this order; each one is a column of every layout object, so fewer is faster. */
export const LAYOUT_STYLES = [
  'display',
  'visibility',
  'opacity',
  'position',
  'top',
  'overflow-x',
  'overflow-y',
  'color',
  '-webkit-text-fill-color',
  '-webkit-text-security',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'letter-spacing',
  'text-decoration-line',
  'text-decoration-color',
  'text-decoration-style',
  'background-color',
  'background-image',
  'background-size',
  'background-position',
  'background-repeat',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'box-shadow',
  'object-fit',
  'object-position',
  'fill',
  'stroke',
  'cursor',
  // Effects the list cannot carry: a subtree with one of these is drawn from the card's screen (pixels).
  'filter',
  'backdrop-filter',
  'clip-path',
  'mask-image'
] as const

export type LayoutStyle = (typeof LAYOUT_STYLES)[number]

/** A subtree that draws with one of these is not drawn from styles: its pixels come as an ROI. */
export const EFFECT_STYLES = ['filter', 'backdrop-filter', 'clip-path', 'mask-image'] as const
export const STYLE_INDEX: Readonly<Record<LayoutStyle, number>> = Object.fromEntries(LAYOUT_STYLES.map((name, i) => [name, i])) as Record<
  LayoutStyle,
  number
>

export const round2 = (value: number): number => Math.round(value * 100) / 100

/** Split on separators that are not inside parentheses. */
export function splitTop(text: string, separator = ','): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const ch of text) {
    if (ch === '(') depth += 1
    if (ch === ')') depth -= 1
    if (ch === separator && depth === 0) {
      out.push(current.trim())
      current = ''
    } else current += ch
  }
  if (current.trim()) out.push(current.trim())
  return out
}

/** A CSS color as '#rrggbb' / '#rrggbbaa'; null for transparent; the text itself for a form not converted. */
export function cssColor(text: string | undefined): string | null {
  if (!text || text === 'transparent') return null
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text)
  if (!m) return text.length <= 64 ? text : null
  const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
  if (alpha <= 0) return null
  const hex = (value: string | number): string =>
    Math.round(Math.min(255, Math.max(0, Number(value))))
      .toString(16)
      .padStart(2, '0')
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}${alpha < 1 ? hex(alpha * 255) : ''}`
}

export const px = (text: string | undefined): number => (text && text.endsWith('px') ? parseFloat(text) || 0 : 0)

/** The first radius of a computed corner ('8px', '50%', '10px 5px') in px, for a box of w x h. */
export function cornerRadius(text: string | undefined, w: number, h: number): number {
  if (!text || text === '0px') return 0
  const first = text.split(' ')[0]
  if (first.endsWith('%')) return (parseFloat(first) / 100) * Math.min(w, h)
  return Math.min(parseFloat(first) || 0, w / 2, h / 2)
}

export interface Shadow {
  readonly color: string
  readonly x: number
  readonly y: number
  readonly blur: number
  readonly spread: number
  readonly inset: boolean
}

/** A box-shadow list (computed form: the color first, then the lengths). */
export function shadows(text: string | undefined): Shadow[] {
  if (!text || text === 'none') return []
  const out: Shadow[] = []
  for (const part of splitTop(text).slice(0, 8)) {
    const inset = /\binset\b/.test(part)
    const colorMatch = /(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+\([^)]*\))/i.exec(part)
    const rest = part.replace(colorMatch ? colorMatch[0] : '', '').replace('inset', '')
    const nums = rest.trim().split(/\s+/).filter(Boolean).map(parseFloat)
    const color = cssColor(colorMatch ? colorMatch[0] : 'rgb(0, 0, 0)')
    if (color) out.push({ color, x: nums[0] || 0, y: nums[1] || 0, blur: nums[2] || 0, spread: nums[3] || 0, inset })
  }
  return out
}

export type BackgroundLayer =
  | { readonly kind: 'url'; readonly url: string; readonly size: string; readonly pos: string; readonly rep: string }
  | { readonly kind: 'gradient'; readonly gradient: string }
  | { readonly kind: 'other' }

/** background-image layers, top first, with their size/position/repeat. */
export function backgroundLayers(image: string | undefined, size: string | undefined, position: string | undefined, repeat: string | undefined): BackgroundLayer[] {
  if (!image || image === 'none') return []
  const sizes = splitTop(size || 'auto')
  const positions = splitTop(position || '0% 0%')
  const repeats = splitTop(repeat || 'repeat')
  return splitTop(image)
    .slice(0, 8)
    .map((layer, i): BackgroundLayer => {
      const pick = (list: string[]): string => list[i % list.length] ?? ''
      const url = /^url\(\s*"?(.*?)"?\s*\)$/.exec(layer)
      if (url) return { kind: 'url', url: url[1], size: pick(sizes), pos: pick(positions), rep: pick(repeats) }
      // A gradient that names an address (image-set, cross-fade inside it) is not drawn: no address leaves the Mac.
      if (/^(repeating-)?(linear|radial|conic)-gradient\(/.test(layer) && !/url\(/i.test(layer) && layer.length <= 4096) {
        return { kind: 'gradient', gradient: layer }
      }
      return { kind: 'other' }
    })
}
