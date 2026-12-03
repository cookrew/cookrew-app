/**
 * CSS PAINT HELPERS FOR THE LAYOUT VIEW (layout-gl.ts): gradients painted by a
 * 2D canvas, object-fit and background placement, colours as floats.
 * Ported from the layout spike's viewer/paint.js, whose numbers it keeps.
 */

/** Split on commas that are not inside parentheses. */
export function splitTop(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(') depth += 1
    if (ch === ')') depth -= 1
    if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const SIDES: Record<string, readonly [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }

interface Stop {
  readonly color: string
  readonly t: number
}

function stopsOf(parts: readonly string[], length: number): Stop[] {
  const raw = parts
    .map((part) => {
      const m = part.match(/^(.*?\))\s*(.*)$/) ?? part.match(/^(\S+)\s*(.*)$/)
      const color = m ? m[1] : part
      const pos = m && m[2] ? m[2].split(/\s+/)[0] : ''
      let t: number | null = null
      if (pos.endsWith('%')) t = parseFloat(pos) / 100
      else if (pos.endsWith('px')) t = parseFloat(pos) / length
      return { color, t }
    })
    .filter((stop) => !/^(in |from )/.test(stop.color))
  if (raw.length === 0) return []
  if (raw[0].t === null) raw[0].t = 0
  if (raw[raw.length - 1].t === null) raw[raw.length - 1].t = 1
  for (let i = 1; i < raw.length; i += 1) {
    if (raw[i].t !== null) continue
    let j = i
    while (raw[j].t === null) j += 1
    const a = raw[i - 1].t as number
    const b = raw[j].t as number
    for (let k = i; k < j; k += 1) raw[k].t = a + ((b - a) * (k - i + 1)) / (j - i + 1)
  }
  let last = 0
  return raw.map((stop) => {
    last = Math.max(last, stop.t as number)
    return { color: stop.color, t: Math.min(1, Math.max(0, last)) }
  })
}

type Painter = (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number) => CanvasGradient

/** A painter for a CSS gradient in a w x h box, or null when the form is not understood. */
export function gradientPainter(css: string, w: number, h: number): Painter | null {
  const m = css.match(/^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s)
  if (!m) return null
  const kind = m[2]
  const all = splitTop(m[3])
  return (ctx, x, y) => {
    const parts = [...all]
    let g: CanvasGradient
    if (kind === 'linear') {
      let angle = Math.PI
      if (parts.length > 0 && (/^(-?[\d.]+)(deg|turn|rad)$/.test(parts[0]) || parts[0].startsWith('to '))) {
        const p = parts.shift() as string
        if (p.startsWith('to ')) {
          const v = p
            .slice(3)
            .split(/\s+/)
            .reduce<[number, number]>((acc, side) => [acc[0] + (SIDES[side]?.[0] ?? 0), acc[1] + (SIDES[side]?.[1] ?? 0)], [0, 0])
          angle = Math.atan2(v[0] * h, -v[1] * w)
        } else {
          const n = parseFloat(p)
          angle = p.endsWith('turn') ? n * 2 * Math.PI : p.endsWith('rad') ? n : (n * Math.PI) / 180
        }
      }
      const len = Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))
      const dx = (Math.sin(angle) * len) / 2
      const dy = (-Math.cos(angle) * len) / 2
      g = ctx.createLinearGradient(x + w / 2 - dx, y + h / 2 - dy, x + w / 2 + dx, y + h / 2 + dy)
      for (const stop of stopsOf(parts, len)) addStop(g, stop)
    } else if (kind === 'radial') {
      let cx = w / 2
      let cy = h / 2
      if (parts.length > 0 && !/^(rgb|#|hsl|color|oklch|lab|transparent)/.test(parts[0])) {
        const p = parts.shift() as string
        const at = p.match(/at ([\d.]+)(%|px) ([\d.]+)(%|px)/)
        if (at) {
          cx = at[2] === '%' ? (parseFloat(at[1]) / 100) * w : parseFloat(at[1])
          cy = at[4] === '%' ? (parseFloat(at[3]) / 100) * h : parseFloat(at[3])
        }
      }
      const r = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy))
      g = ctx.createRadialGradient(x + cx, y + cy, 0, x + cx, y + cy, r)
      for (const stop of stopsOf(parts, r)) addStop(g, stop)
    } else {
      let from = 0
      if (parts.length > 0 && /^from /.test(parts[0])) from = (parseFloat((parts.shift() as string).slice(5)) * Math.PI) / 180
      g = ctx.createConicGradient(from - Math.PI / 2, x + w / 2, y + h / 2)
      for (const stop of stopsOf(parts, 1)) addStop(g, stop)
    }
    return g
  }
}

function addStop(g: CanvasGradient, stop: Stop): void {
  try {
    g.addColorStop(stop.t, stop.color)
  } catch {
    // A colour this browser does not parse: that stop is left out.
  }
}

function placeAxis(token: string | undefined, box: number, size: number): number {
  if (!token) return 0
  if (token.endsWith('%')) return ((box - size) * parseFloat(token)) / 100
  if (token === 'center') return (box - size) / 2
  if (token === 'left' || token === 'top') return 0
  if (token === 'right' || token === 'bottom') return box - size
  return parseFloat(token) || 0
}

export interface Placement {
  readonly sx: number
  readonly sy: number
  readonly sw: number
  readonly sh: number
  readonly dx: number
  readonly dy: number
  readonly dw: number
  readonly dh: number
}

const str = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback)

/**
 * Where an image of natural size nw x nh draws for op [5, x,y,w,h, img, fit, pos, r, size, repeat]:
 * placements (repeats tiled, capped) already clipped to the box.
 */
export function imagePlacements(op: readonly unknown[], nw: number, nh: number): Placement[] {
  const x = op[1] as number
  const y = op[2] as number
  const w = op[3] as number
  const h = op[4] as number
  const fit = str(op[6], 'fill')
  if (!nw || !nh || w <= 0 || h <= 0) return []
  let dw = w
  let dh = h
  if (fit === 'contain' || fit === 'cover' || fit === 'scale-down') {
    const s = fit === 'cover' ? Math.max(w / nw, h / nh) : Math.min(w / nw, h / nh)
    const s2 = fit === 'scale-down' ? Math.min(1, s) : s
    dw = nw * s2
    dh = nh * s2
  } else if (fit === 'none') {
    dw = nw
    dh = nh
  } else if (fit === 'bg') {
    const sz = str(op[9], 'auto').split(/\s+/)
    if (sz[0] === 'cover' || sz[0] === 'contain') {
      const s = sz[0] === 'cover' ? Math.max(w / nw, h / nh) : Math.min(w / nw, h / nh)
      dw = nw * s
      dh = nh * s
    } else {
      const axis = (t: string, box: number): number | null => (t.endsWith('%') ? (box * parseFloat(t)) / 100 : t.endsWith('px') ? parseFloat(t) : null)
      const sw = axis(sz[0], w)
      const sh = axis(sz[1] ?? 'auto', h)
      dw = sw ?? (sh !== null ? (sh * nw) / nh : nw)
      dh = sh ?? (sw !== null ? (sw * nh) / nw : nh)
    }
  }
  const p = str(op[7], '50% 50%').split(/\s+/)
  const ox = placeAxis(p[0], w, dw)
  const oy = placeAxis(p[1] ?? '50%', h, dh)
  const rep = str(op[10], '')
  const repX = fit === 'bg' && /^(repeat|repeat-x|round|space)/.test(rep) && !/repeat-y/.test(rep)
  const repY = fit === 'bg' && /^(repeat|repeat-y|round|space)/.test(rep) && !/repeat-x/.test(rep)
  const xs = repX ? tiles(ox, dw, w) : [ox]
  const ys = repY ? tiles(oy, dh, h) : [oy]
  const out: Placement[] = []
  for (const tx of xs) {
    for (const ty of ys) {
      const cx0 = Math.max(tx, 0)
      const cy0 = Math.max(ty, 0)
      const cx1 = Math.min(tx + dw, w)
      const cy1 = Math.min(ty + dh, h)
      if (cx1 <= cx0 || cy1 <= cy0) continue
      out.push({
        sx: ((cx0 - tx) / dw) * nw,
        sy: ((cy0 - ty) / dh) * nh,
        sw: ((cx1 - cx0) / dw) * nw,
        sh: ((cy1 - cy0) / dh) * nh,
        dx: x + cx0,
        dy: y + cy0,
        dw: cx1 - cx0,
        dh: cy1 - cy0
      })
      if (out.length > 400) return out
    }
  }
  return out
}

function tiles(origin: number, size: number, box: number): number[] {
  if (size < 1) return [origin]
  const out: number[] = []
  for (let t = origin - Math.ceil(origin / size) * size; t < box && out.length < 1000; t += size) out.push(t)
  return out
}

let colorCtx: OffscreenCanvasRenderingContext2D | null = null
const colorCache = new Map<string, readonly [number, number, number, number]>()

/** Any CSS colour as straight [r,g,b,a] in 0..1 (hex fast path; others through a 1 px canvas). */
export function rgba(c: string | null | undefined): readonly [number, number, number, number] {
  if (!c) return [0, 0, 0, 0]
  const hit = colorCache.get(c)
  if (hit) return hit
  let out: readonly [number, number, number, number]
  if (c[0] === '#' && (c.length === 7 || c.length === 9)) {
    const v = (i: number): number => (i < c.length ? parseInt(c.slice(i, i + 2), 16) / 255 : 1)
    out = [v(1), v(3), v(5), v(7)]
  } else {
    colorCtx ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    if (!colorCtx) return [0, 0, 0, 1]
    colorCtx.clearRect(0, 0, 1, 1)
    colorCtx.fillStyle = '#000'
    colorCtx.fillStyle = c
    colorCtx.fillRect(0, 0, 1, 1)
    const d = colorCtx.getImageData(0, 0, 1, 1).data
    out = [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255]
  }
  if (colorCache.size > 4096) colorCache.clear()
  colorCache.set(c, out)
  return out
}
