/**
 * A SCRUBBED SNAPSHOT → THE LAYOUT LIST (shared/layout-list.ts).
 *
 * Only the top document is converted. Every frame (same-origin, srcdoc,
 * about:blank, sandboxed or another site's), canvas, video, embed and object
 * is an ROI op (9): its pixels come as H.264 (layout-roi.ts), never its DOM.
 * The walk is iterative and carries what children inherit (folded opacity,
 * fixed/sticky group, clip). Entries are sorted into Chrome's paint order and
 * merged per backendNodeId. The font and image tables live as long as the
 * document (LayoutTables), so a delta only ever appends to them.
 *
 * Bounded: past LAYOUT_ENTRIES_MAX entries the conversion reports overflow and
 * the card is the picture; an entry keeps at most LAYOUT_OPS_MAX ops.
 */
import type { LayoutEntry, LayoutFont, LayoutImage, LayoutList, LayoutOp, LayoutSticky, LayoutSvg } from '../../shared/layout-list'
import { LAYOUT_ENTRIES_MAX, LAYOUT_FONTS_MAX, LAYOUT_OPS_MAX, LAYOUT_SVGS_MAX } from '../../shared/layout-list-read'
import { EFFECT_STYLES, STYLE_INDEX, cssColor, px, round2 as r2, type LayoutStyle } from './layout-css'
import type { ImageState } from './layout-images'
import { IMAGE_NONE, IMAGE_WAITING, TEXT_INPUTS, boxOps, controlOps, imageOp, textOps, type OpContext, type StyleReader } from './layout-ops'
import { indexDocument, type Snapshot } from './layout-snapshot'
import { svgMarkup } from './layout-svg'

const ROI_TAGS = new Set(['CANVAS', 'VIDEO', 'IFRAME', 'EMBED', 'OBJECT', 'FRAME'])
const DRAG = /^(move|grab|grabbing|ew-resize|col-resize)$/

/**
 * SVG markup one list may carry in all: past it the conversion stops and the card is the picture
 * (review 2026-12-05: 4-6k icons sharing a large attribute were a 4 s stall and ~1 GB of heap).
 */
export const LAYOUT_SVG_BYTES_MAX = 2 * 1024 * 1024

/** The font, image and svg tables of one document: indexes stay put, so deltas only append. */
export interface LayoutTables {
  readonly fonts: LayoutFont[]
  readonly fontIndex: Map<string, number>
  readonly imgs: LayoutImage[]
  readonly imgIndex: Set<number>
  readonly svgs: LayoutSvg[]
  /** Rebuilt markup -> its id: one copy per identical icon, however many nodes draw it. */
  readonly svgIndex: Map<string, number>
  svgBytes: number
}

export const newLayoutTables = (): LayoutTables => ({
  fonts: [],
  fontIndex: new Map(),
  imgs: [],
  imgIndex: new Set(),
  svgs: [],
  svgIndex: new Map(),
  svgBytes: 0
})

export interface ConvertOptions {
  readonly tables: LayoutTables
  /** An image's bytes by its address: its id, bytes and type, or null while they are not here (or never will be). */
  readonly resolveImage: (url: string) => ImageState
  readonly sensitive: (backendNodeId: number) => boolean
  readonly viewport: { readonly width: number; readonly height: number; readonly scale: number }
}

export type ConvertOutcome = { readonly kind: 'ok'; readonly list: LayoutList } | { readonly kind: 'overflow' }

interface Pending {
  readonly li: number
  readonly n: number
  readonly ops: LayoutOp[]
  readonly g: number
  readonly clip: readonly number[] | null
  readonly opacity: number
  readonly hint?: 'd' | 't'
}

interface Frame {
  readonly n: number
  readonly opacity: number
  readonly g: number
  readonly clip: readonly number[] | null
  readonly skip: boolean
}

const intersect = (a: readonly number[], b: readonly number[] | null): number[] => {
  if (!b) return a.map(r2)
  const x0 = Math.max(a[0], b[0])
  const y0 = Math.max(a[1], b[1])
  const x1 = Math.min(a[0] + a[2], b[0] + b[2])
  const y1 = Math.min(a[1] + a[3], b[1] + b[3])
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)].map(r2)
}

export function toLayoutList(snap: Snapshot, options: ConvertOptions): ConvertOutcome {
  const ix = indexDocument(snap, 0)
  const { L, N, doc } = ix
  const { tables } = options
  const reader =
    (li: number): StyleReader =>
    (name: LayoutStyle) =>
      ix.str(L.styles[li]?.[STYLE_INDEX[name]])
  const ctx: OpContext = {
    ix,
    sensitive: options.sensitive,
    fontIndex: (css, ls) => {
      const key = `${css}|${ls}`
      const known = tables.fontIndex.get(key)
      if (known !== undefined) return known
      if (tables.fonts.length >= LAYOUT_FONTS_MAX) return 0
      tables.fontIndex.set(key, tables.fonts.length)
      tables.fonts.push([css, ls])
      return tables.fonts.length - 1
    },
    svgId: (markup) => {
      const known = tables.svgIndex.get(markup)
      if (known !== undefined) return known
      if (tables.svgs.length >= LAYOUT_SVGS_MAX || tables.svgBytes + markup.length > LAYOUT_SVG_BYTES_MAX) return -1
      tables.svgBytes += markup.length
      const id = tables.svgs.length + 1
      tables.svgIndex.set(markup, id)
      tables.svgs.push([id, markup])
      return id
    },
    imageId: (url) => {
      const got = options.resolveImage(url)
      if (got === 'waiting') return IMAGE_WAITING
      if (got === 'none') return IMAGE_NONE
      if (!tables.imgIndex.has(got.id)) {
        tables.imgIndex.add(got.id)
        tables.imgs.push([got.id, got.bytes, got.mime])
      }
      return got.id
    }
  }
  const idIndex = new Map<string, number>()
  for (let n = 0; n < ix.count; n += 1) {
    if (N.nodeType[n] !== 1 || (N.attributes[n] ?? []).length === 0) continue
    const id = ix.attrsOf(n, false).id
    if (id && !idIndex.has(id)) idIndex.set(id, n)
  }

  const stick: LayoutSticky[] = []
  const pending: Pending[] = []
  const stack: Frame[] = []
  for (let n = ix.count - 1; n >= 0; n -= 1) if (N.parentIndex[n] < 0) stack.push({ n, opacity: 1, g: 0, clip: null, skip: false })
  while (stack.length > 0) {
    const { n, opacity, g, clip, skip } = stack.pop() as Frame
    let next: Frame = { n, opacity, g, clip, skip }
    const li = ix.layoutOf.get(n)
    if (!skip && li !== undefined) {
      const s = reader(li)
      const b = L.bounds[li]
      if (N.nodeType[n] === 3) {
        if (s('visibility') === 'visible') {
          const ops = textOps(ctx, li, s)
          if (ops.length) pending.push({ li, n, ops, g, clip, opacity, ...(DRAG.test(s('cursor')) ? { hint: 'd' as const } : {}) })
        }
      } else if (N.nodeType[n] === 1) {
        const name = ix.name(n)
        const attrs = ix.attrsOf(n)
        const own = opacity * (parseFloat(s('opacity')) || 0)
        let group = g
        let groupClip = clip
        const position = s('position')
        if (position === 'fixed') {
          group = 1
          groupClip = null
        }
        if (position === 'sticky' && s('top') !== 'auto' && stick.length < 30) {
          const p = N.parentIndex[n]
          const pl = p >= 0 ? ix.layoutOf.get(p) : undefined
          const limit = pl !== undefined ? L.bounds[pl][1] + L.bounds[pl][3] : 1e9
          stick.push([r2(b[1]), r2(b[3]), r2(px(s('top'))), r2(limit)])
          group = 1 + stick.length
        }
        const ops: LayoutOp[] = []
        // filter, backdrop-filter, clip-path or mask on a subtree: styles cannot carry it, so it is pixels
        // (an ROI from the card's own screen), and none of its text is sent.
        const effect = EFFECT_STYLES.some((name) => {
          const value = s(name)
          return value !== '' && value !== 'none'
        })
        if (own > 0 && s('visibility') === 'visible' && effect) {
          ops.push(...boxOps(ctx, n, s, b))
          if (b[2] > 0 && b[3] > 0) ops.push([9, r2(b[0]), r2(b[1]), r2(b[2]), r2(b[3]), 'effect'])
        } else if (own > 0 && s('visibility') === 'visible') {
          ops.push(...boxOps(ctx, n, s, b))
          if (name === 'IMG') {
            const op = imageOp(ctx, n, s, b, attrs)
            if (op) ops.push(op)
          } else if (name === 'svg') {
            const markup = b[2] > 0 && b[3] > 0 ? svgMarkup(ix, n, r2(b[2]), r2(b[3]), idIndex) : null
            if (markup !== null) {
              const id = ctx.svgId(markup)
              // Past the svg budget the list can no longer be drawn faithfully: the card is the picture.
              if (id < 0) return { kind: 'overflow' }
              ops.push([8, r2(b[0]), r2(b[1]), r2(b[2]), r2(b[3]), id])
            }
          } else if (ROI_TAGS.has(name)) {
            ops.push([9, r2(b[0]), r2(b[1]), r2(b[2]), r2(b[3]), name.toLowerCase()])
          } else if (name === 'INPUT' || name === 'TEXTAREA' || name === 'SELECT') {
            ops.push(...controlOps(ctx, n, s, b, attrs))
          }
        }
        // Extra layout objects on one node carry text (a list marker's "• ", "1. ").
        if (own > 0) for (const extra of (ix.layoutsOf.get(n) ?? []).slice(1)) if (ix.boxesOf.has(extra)) ops.push(...textOps(ctx, extra, reader(extra)))
        const type = (attrs.type ?? '').toLowerCase()
        const editable = (name === 'INPUT' && TEXT_INPUTS.has(type)) || name === 'TEXTAREA' || attrs.contenteditable === '' || attrs.contenteditable === 'true'
        const hint = editable ? ('t' as const) : DRAG.test(s('cursor')) ? ('d' as const) : undefined
        if (ops.length) pending.push({ li, n, ops, g: group, clip: groupClip, opacity: own, ...(hint ? { hint } : {}) })
        const ox = s('overflow-x')
        const oy = s('overflow-y')
        if ((ox !== 'visible' || oy !== 'visible') && name !== 'HTML' && name !== 'BODY') {
          const bl = px(s('border-left-width'))
          const bt = px(s('border-top-width'))
          const inner = [b[0] + bl, b[1] + bt, b[2] - bl - px(s('border-right-width')), b[3] - bt - px(s('border-bottom-width'))]
          const clipX = ox === 'visible' ? [-1e6, 2e6] : [inner[0], inner[2]]
          const clipY = oy === 'visible' ? [-1e6, 2e6] : [inner[1], inner[3]]
          groupClip = intersect([clipX[0], clipY[0], clipX[1], clipY[1]], groupClip)
        }
        next = { n, opacity: own, g: group, clip: groupClip, skip: own <= 0 || effect || name === 'svg' || ROI_TAGS.has(name) || name === 'SELECT' }
      }
      if (pending.length > LAYOUT_ENTRIES_MAX) return { kind: 'overflow' }
    }
    const kids = ix.children[n]
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push({ ...next, n: kids[i] })
  }

  const paint = L.paintOrders ?? []
  pending.sort((a, b) => (paint[a.li] ?? a.li) - (paint[b.li] ?? b.li) || a.li - b.li)
  const byNode = new Map<number, { -readonly [K in keyof LayoutEntry]: LayoutEntry[K] } & { o: LayoutOp[] }>()
  const entries: LayoutEntry[] = []
  for (const one of pending) {
    const nid = N.backendNodeId[one.n]
    const known = byNode.get(nid)
    if (known) {
      known.o.push(...one.ops.slice(0, Math.max(0, LAYOUT_OPS_MAX - known.o.length)))
      continue
    }
    const entry: { -readonly [K in keyof LayoutEntry]: LayoutEntry[K] } & { o: LayoutOp[] } = { n: nid, o: one.ops.slice(0, LAYOUT_OPS_MAX) }
    if (one.g) entry.g = one.g
    if (one.clip) entry.c = [one.clip[0], one.clip[1], one.clip[2], one.clip[3]]
    if (one.opacity < 1) entry.a = r2(one.opacity)
    if (one.hint) entry.h = one.hint
    byNode.set(nid, entry)
    entries.push(entry)
  }
  const rootBg = (tag: string): string | null => {
    for (let n = 0; n < ix.count; n += 1) {
      const li = ix.layoutOf.get(n)
      if (ix.name(n) === tag && li !== undefined) return cssColor(reader(li)('background-color'))
    }
    return null
  }
  const list: LayoutList = {
    v: 1,
    bg: rootBg('HTML') ?? rootBg('BODY') ?? '#ffffff',
    vw: options.viewport.width,
    vh: options.viewport.height,
    dpr: options.viewport.scale,
    docW: r2(doc.contentWidth),
    docH: r2(doc.contentHeight),
    sx: r2(doc.scrollOffsetX),
    sy: r2(doc.scrollOffsetY),
    fonts: [...tables.fonts],
    imgs: [...tables.imgs],
    svgs: [...tables.svgs],
    stick,
    e: entries
  }
  return { kind: 'ok', list }
}
