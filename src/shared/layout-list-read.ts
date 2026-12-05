/**
 * A LAYOUT LIST OR DELTA READ STRICTLY (layout-list.ts): what the phone takes
 * from the Mac's JSON before it draws a thing. Anything out of shape or out of
 * bounds makes the whole message null, and the phone shows the picture or asks
 * for the list again; nothing half-read is drawn.
 */
import type { LayoutDelta, LayoutEntry, LayoutFont, LayoutImage, LayoutList, LayoutOp, LayoutOrderPart, LayoutSticky, LayoutSvg, LayoutValue } from './layout-list'

/** Entries one list may hold. */
export const LAYOUT_ENTRIES_MAX = 40_000
/** Ops one entry may hold. */
export const LAYOUT_OPS_MAX = 512
/** Values in one op. */
const OP_VALUES_MAX = 16
/** One string inside an op (an svg's markup is the longest). */
export const LAYOUT_STRING_MAX = 64 * 1024
/** Fonts and images a list may name; sticky groups it may have. */
export const LAYOUT_FONTS_MAX = 2000
export const LAYOUT_IMAGES_MAX = 2000
export const LAYOUT_SVGS_MAX = 4000
const STICKY_MAX = 64
const COORD_MAX = 10_000_000
const MIME = /^image\/[a-z0-9.+-]{1,40}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= COORD_MAX

const id = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null

const shortText = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)

function readScalar(value: unknown): number | string | null | undefined {
  if (value === null) return null
  if (finite(value)) return value
  if (typeof value === 'string' && value.length <= LAYOUT_STRING_MAX) return value
  return undefined
}

function readValue(value: unknown): LayoutValue | undefined {
  if (!Array.isArray(value)) return readScalar(value)
  if (value.length > 4) return undefined
  const out: (number | string | null)[] = []
  for (const inner of value) {
    const one = readScalar(inner)
    if (one === undefined) return undefined
    out.push(one)
  }
  return out
}

function readOp(raw: unknown): LayoutOp | null {
  if (!Array.isArray(raw) || raw.length < 5 || raw.length > OP_VALUES_MAX) return null
  const kind = raw[0]
  if (typeof kind !== 'number' || !Number.isInteger(kind) || kind < 1 || kind > 10 || kind === 7) return null
  for (let i = 1; i <= 4; i += 1) if (!finite(raw[i])) return null
  const out: LayoutValue[] = []
  for (const value of raw) {
    const one = readValue(value)
    if (one === undefined) return null
    out.push(one)
  }
  return out
}

function readEntry(raw: unknown): LayoutEntry | null {
  if (!isRecord(raw)) return null
  const n = id(raw.n)
  if (n === null || !Array.isArray(raw.o) || raw.o.length > LAYOUT_OPS_MAX) return null
  const ops: LayoutOp[] = []
  for (const one of raw.o) {
    const op = readOp(one)
    if (op === null) return null
    ops.push(op)
  }
  const entry: { -readonly [K in keyof LayoutEntry]: LayoutEntry[K] } = { n, o: ops }
  if (raw.g !== undefined) {
    if (typeof raw.g !== 'number' || !Number.isInteger(raw.g) || raw.g < 0 || raw.g > 2 + STICKY_MAX) return null
    entry.g = raw.g
  }
  if (raw.c !== undefined) {
    if (!Array.isArray(raw.c) || raw.c.length !== 4 || !raw.c.every(finite)) return null
    entry.c = [raw.c[0], raw.c[1], raw.c[2], raw.c[3]]
  }
  if (raw.a !== undefined) {
    if (typeof raw.a !== 'number' || !(raw.a >= 0 && raw.a <= 1)) return null
    entry.a = raw.a
  }
  if (raw.h !== undefined) {
    if (raw.h !== 'd' && raw.h !== 't') return null
    entry.h = raw.h
  }
  return entry
}

function readSvgs(raw: unknown): LayoutSvg[] | null {
  if (!Array.isArray(raw) || raw.length > LAYOUT_SVGS_MAX) return null
  const out: LayoutSvg[] = []
  for (const one of raw) {
    if (!Array.isArray(one) || one.length !== 2) return null
    const svgId = typeof one[0] === 'number' && Number.isSafeInteger(one[0]) && one[0] > 0 ? one[0] : null
    const markup = shortText(one[1], LAYOUT_STRING_MAX)
    if (svgId === null || markup === null) return null
    out.push([svgId, markup])
  }
  return out
}

function readEntries(raw: unknown): LayoutEntry[] | null {
  if (!Array.isArray(raw) || raw.length > LAYOUT_ENTRIES_MAX) return null
  const out: LayoutEntry[] = []
  for (const one of raw) {
    const entry = readEntry(one)
    if (entry === null) return null
    out.push(entry)
  }
  return out
}

function readFonts(raw: unknown): LayoutFont[] | null {
  if (!Array.isArray(raw) || raw.length > LAYOUT_FONTS_MAX) return null
  const out: LayoutFont[] = []
  for (const one of raw) {
    if (!Array.isArray(one) || one.length !== 2) return null
    const css = shortText(one[0], 512)
    if (css === null || !finite(one[1])) return null
    out.push([css, one[1]])
  }
  return out
}

function readImages(raw: unknown): LayoutImage[] | null {
  if (!Array.isArray(raw) || raw.length > LAYOUT_IMAGES_MAX) return null
  const out: LayoutImage[] = []
  for (const one of raw) {
    if (!Array.isArray(one) || one.length !== 3) return null
    const imageId = typeof one[0] === 'number' && Number.isSafeInteger(one[0]) && one[0] >= 0 ? one[0] : null
    const bytes = typeof one[1] === 'number' && Number.isSafeInteger(one[1]) && one[1] >= 0 ? one[1] : null
    const mime = typeof one[2] === 'string' && MIME.test(one[2]) ? one[2] : null
    if (imageId === null || bytes === null || mime === null) return null
    out.push([imageId, bytes, mime])
  }
  return out
}

function readSticky(raw: unknown): LayoutSticky[] | null {
  if (!Array.isArray(raw) || raw.length > STICKY_MAX) return null
  const out: LayoutSticky[] = []
  for (const one of raw) {
    if (!Array.isArray(one) || one.length !== 4 || !one.every(finite)) return null
    out.push([one[0], one[1], one[2], one[3]])
  }
  return out
}

function readOrder(raw: unknown): LayoutOrderPart[] | null {
  if (!Array.isArray(raw) || raw.length > LAYOUT_ENTRIES_MAX) return null
  const out: LayoutOrderPart[] = []
  for (const one of raw) {
    if (Array.isArray(one)) {
      const [start, length] = one
      if (one.length !== 2 || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 1) return null
      out.push([start, length])
    } else {
      const n = id(one)
      if (n === null) return null
      out.push(n)
    }
  }
  return out
}

/** A whole list from the Mac's JSON value, or null. */
export function readLayoutList(raw: unknown): LayoutList | null {
  if (!isRecord(raw) || raw.v !== 1) return null
  const bg = shortText(raw.bg, 64)
  const numbers = [raw.vw, raw.vh, raw.dpr, raw.docW, raw.docH, raw.sx, raw.sy]
  if (bg === null || !numbers.every(finite)) return null
  const [vw, vh, dpr, docW, docH, sx, sy] = numbers as number[]
  if (vw <= 0 || vh <= 0 || dpr <= 0 || dpr > 8) return null
  const fonts = readFonts(raw.fonts)
  const imgs = readImages(raw.imgs)
  const svgs = readSvgs(raw.svgs)
  const stick = readSticky(raw.stick)
  const e = readEntries(raw.e)
  if (fonts === null || imgs === null || svgs === null || stick === null || e === null) return null
  return { v: 1, bg, vw, vh, dpr, docW, docH, sx, sy, fonts, imgs, svgs, stick, e }
}

/** A delta from the Mac's JSON value, or null. */
export function readLayoutDelta(raw: unknown): LayoutDelta | null {
  if (!isRecord(raw)) return null
  const up = readEntries(raw.up)
  const fonts = readFonts(raw.fonts)
  const imgs = readImages(raw.imgs)
  const svgs = readSvgs(raw.svgs)
  if (up === null || fonts === null || imgs === null || svgs === null || !Array.isArray(raw.rm) || raw.rm.length > LAYOUT_ENTRIES_MAX) return null
  const rm: number[] = []
  for (const one of raw.rm) {
    const n = id(one)
    if (n === null) return null
    rm.push(n)
  }
  let ord: LayoutOrderPart[] | null = null
  if (raw.ord !== null) {
    ord = readOrder(raw.ord)
    if (ord === null) return null
  }
  const delta: { -readonly [K in keyof LayoutDelta]: LayoutDelta[K] } = { up, rm, ord, fonts, imgs, svgs }
  if (raw.stick !== undefined) {
    const stick = readSticky(raw.stick)
    if (stick === null) return null
    delta.stick = stick
  }
  for (const key of ['docW', 'docH', 'sx', 'sy'] as const) {
    if (raw[key] === undefined) continue
    if (!finite(raw[key])) return null
    delta[key] = raw[key]
  }
  if (raw.bg !== undefined) {
    const bg = shortText(raw.bg, 64)
    if (bg === null) return null
    delta.bg = bg
  }
  return delta
}
