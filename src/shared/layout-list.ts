/**
 * THE LAYOUT STREAM'S DISPLAY LIST (layout-wire.ts says how it travels).
 *
 * The Mac's card Chrome lays the page out; the Mac reads the result with CDP's
 * DOMSnapshot and turns it into this list: positioned drawing operations in
 * document CSS pixels, grouped per DOM node (its backendNodeId) and in paint
 * order. The phone draws it with WebGL, with its own fonts placed at the Mac's
 * text positions, and scrolls it locally.
 *
 * A list carries no URL, no meta content, no attribute the page did not draw,
 * and no secret value: the Mac scrubs the snapshot before it is converted
 * (main/layout/layout-scrub.ts). Images are named by a small id that means
 * something only inside one gen.
 *
 *   list   = { v, bg, vw, vh, dpr, docW, docH, sx, sy, fonts, imgs, stick, e }
 *   entry  = { n: backendNodeId, o: [op...], g?: 1 fixed | 2+k sticky k, c?: [x,y,w,h] clip, a?: opacity, h?: 'd' | 't' }
 *   ops (the first number is the kind):
 *     [1, x,y,w,h, color, r]                              fill (r: radius or [tl,tr,br,bl])
 *     [2, x,y,w,h, [t,r,b,l], color | [4 colors], r]      border inside the box
 *     [3, x,y,w,h, color, blur, spread, dx, dy, r, inset] box shadow of the box
 *     [4, x,y,w,h, cssGradient, r]                        gradient (the phone paints the CSS)
 *     [5, x,y,w,h, img, fit, pos, r, size?, repeat?]      image by id; fit = fill|contain|cover|none|scale-down|bg
 *     [6, x,y,w,h, text, font, color, deco | 0, flags]    one text box; flags 1 = a field's text, 2 = centred
 *     [8, x,y,w,h, svgId]                                 inline svg from the list's `svgs` table (one markup per icon)
 *     [9, x,y,w,h, kind]                                  a region the list cannot hold (frame, canvas, video): ROI video
 *     [10, x,y,w,h, kind, checked, color]                 a native control drawn approximately
 *
 * A delta is keyed by backendNodeId: entries upserted, ids removed, and the new
 * paint order as runs of the old order plus new ids, so an inserted entry costs
 * a few bytes and not the whole order.
 */

export type LayoutValue = number | string | null | readonly (number | string | null)[]
export type LayoutOp = readonly LayoutValue[]

export interface LayoutEntry {
  /** The DOM node's backendNodeId: stable for the document's life. */
  readonly n: number
  readonly o: readonly LayoutOp[]
  /** 0/absent the page, 1 fixed, 2 + k the k-th sticky. */
  readonly g?: number
  /** Clip rect in document CSS px. */
  readonly c?: readonly [number, number, number, number]
  /** Opacity folded from the ancestors, when under 1. */
  readonly a?: number
  /** 'd' draggable (move/grab cursor), 't' takes typed text. */
  readonly h?: 'd' | 't'
}

/** An image the list draws: its id (per gen), its size in bytes, its type. Never its address. */
export type LayoutImage = readonly [id: number, bytes: number, mime: string]
/** Rebuilt inline svg markup, one copy per identical icon: its id in this gen, and the markup. */
export type LayoutSvg = readonly [id: number, markup: string]
/** A canvas font and its letter spacing in px. */
export type LayoutFont = readonly [css: string, letterSpacing: number]
/** A sticky group: its box top and height, its CSS `top`, and the bottom its container allows. */
export type LayoutSticky = readonly [y0: number, h: number, top: number, limit: number]

export interface LayoutList {
  readonly v: 1
  readonly bg: string
  readonly vw: number
  readonly vh: number
  readonly dpr: number
  readonly docW: number
  readonly docH: number
  readonly sx: number
  readonly sy: number
  readonly fonts: readonly LayoutFont[]
  readonly imgs: readonly LayoutImage[]
  readonly svgs: readonly LayoutSvg[]
  readonly stick: readonly LayoutSticky[]
  readonly e: readonly LayoutEntry[]
}

/** A run of the previous order [start, length], or a node id new to it. */
export type LayoutOrderPart = number | readonly [number, number]

export interface LayoutDelta {
  readonly up: readonly LayoutEntry[]
  readonly rm: readonly number[]
  readonly ord: readonly LayoutOrderPart[] | null
  readonly fonts: readonly LayoutFont[]
  readonly imgs: readonly LayoutImage[]
  readonly svgs: readonly LayoutSvg[]
  readonly stick?: readonly LayoutSticky[]
  readonly docW?: number
  readonly docH?: number
  readonly sx?: number
  readonly sy?: number
  readonly bg?: string
}

const SCALARS = ['docW', 'docH', 'sx', 'sy', 'bg'] as const

/** What changed from `prev` to `next`, keyed by node id. */
export function diffLayoutLists(prev: LayoutList, next: LayoutList): LayoutDelta {
  const before = new Map(prev.e.map((entry) => [entry.n, JSON.stringify(entry)]))
  const present = new Set<number>()
  const up: LayoutEntry[] = []
  for (const entry of next.e) {
    present.add(entry.n)
    if (before.get(entry.n) !== JSON.stringify(entry)) up.push(entry)
  }
  const rm = prev.e.filter((entry) => !present.has(entry.n)).map((entry) => entry.n)
  const at = new Map(prev.e.map((entry, index) => [entry.n, index]))
  const ord: LayoutOrderPart[] = []
  for (let i = 0; i < next.e.length; ) {
    const start = at.get(next.e[i].n)
    if (start === undefined) {
      ord.push(next.e[i].n)
      i += 1
      continue
    }
    let length = 1
    while (i + length < next.e.length && at.get(next.e[i + length].n) === start + length) length += 1
    ord.push([start, length])
    i += length
  }
  const first = ord[0]
  const sameOrder = ord.length === 1 && Array.isArray(first) && first[0] === 0 && first[1] === prev.e.length
  const emptyBefore = prev.e.length === 0 && next.e.length === 0
  const delta: {
    -readonly [K in keyof LayoutDelta]: LayoutDelta[K]
  } = {
    up,
    rm,
    ord: sameOrder || emptyBefore ? null : ord,
    fonts: next.fonts.slice(prev.fonts.length),
    imgs: next.imgs.slice(prev.imgs.length),
    svgs: next.svgs.slice(prev.svgs.length)
  }
  if (JSON.stringify(prev.stick) !== JSON.stringify(next.stick)) delta.stick = next.stick
  for (const key of SCALARS) if (prev[key] !== next[key]) (delta as Record<string, unknown>)[key] = next[key]
  return delta
}

/** Nothing changed at all: no message needs to go. */
export function emptyLayoutDelta(delta: LayoutDelta): boolean {
  return (
    delta.up.length === 0 &&
    delta.rm.length === 0 &&
    delta.ord === null &&
    delta.fonts.length === 0 &&
    delta.imgs.length === 0 &&
    delta.svgs.length === 0 &&
    delta.stick === undefined &&
    SCALARS.every((key) => delta[key] === undefined)
  )
}

/**
 * Apply a delta; the new list and the node ids whose drawing changed, or null
 * when the delta does not fit `prev` (an order run past its end, an id it does
 * not upsert): the phone then asks for the whole list again.
 */
export function applyLayoutDelta(prev: LayoutList, delta: LayoutDelta): { list: LayoutList; changed: Set<number> } | null {
  const updated = new Map(delta.up.map((entry) => [entry.n, entry]))
  let entries: LayoutEntry[]
  if (delta.ord) {
    entries = []
    for (const part of delta.ord) {
      if (typeof part === 'number') {
        const fresh = updated.get(part)
        if (!fresh) return null
        entries.push(fresh)
        continue
      }
      const [start, length] = part
      if (start < 0 || length < 1 || start + length > prev.e.length) return null
      for (let i = start; i < start + length; i += 1) entries.push(updated.get(prev.e[i].n) ?? prev.e[i])
    }
  } else {
    entries = prev.e.map((entry) => updated.get(entry.n) ?? entry)
  }
  const removed = new Set(delta.rm)
  if (!delta.ord && removed.size > 0) entries = entries.filter((entry) => !removed.has(entry.n))
  const list: LayoutList = {
    ...prev,
    e: entries,
    fonts: prev.fonts.concat(delta.fonts),
    imgs: prev.imgs.concat(delta.imgs),
    svgs: prev.svgs.concat(delta.svgs),
    ...(delta.stick !== undefined ? { stick: delta.stick } : {}),
    ...(delta.docW !== undefined ? { docW: delta.docW } : {}),
    ...(delta.docH !== undefined ? { docH: delta.docH } : {}),
    ...(delta.sx !== undefined ? { sx: delta.sx } : {}),
    ...(delta.sy !== undefined ? { sy: delta.sy } : {}),
    ...(delta.bg !== undefined ? { bg: delta.bg } : {})
  }
  return { list, changed: new Set([...updated.keys(), ...delta.rm]) }
}

/** Every string a list or a delta carries, in order: what a secret test searches. */
export function* layoutStrings(value: unknown): Generator<string> {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const one = stack.pop()
    if (typeof one === 'string') yield one
    else if (Array.isArray(one)) for (let i = one.length - 1; i >= 0; i -= 1) stack.push(one[i])
    else if (one !== null && typeof one === 'object') for (const inner of Object.values(one)) stack.push(inner)
  }
}
