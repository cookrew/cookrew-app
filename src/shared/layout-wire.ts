/**
 * WHAT THE LAYOUT STREAM SAYS (owner 2026-12-03: this version is good, integrate it and release).
 *
 * The Mac's card Chrome lays the page out; the phone draws the result itself
 * (layout-list.ts) and scrolls it locally. It opens on the card's replica
 * socket with `mode=layout` in the query, so it is let in, gated and bridged
 * exactly as the page replica is: never on the plain relay line, only with the
 * Mac's switch (~/.cookrew/replica.json) on.
 *
 * Mac → phone (text frames, JSON):
 *   lhello    the stream is on: the gen, the Mac's viewport, whether ROI video can run
 *   lupd      a whole list or a delta, in parts of at most LAYOUT_CHUNK characters,
 *             plain JSON or (a phone that asked) gzip as base64; `seq` counts per gen,
 *             `echo` is the last input seq the Mac had applied when it was captured
 *   lecho     input applied, nothing changed on the page (the phone's timing and prediction)
 *   limg      one image's bytes by its list id, base64, in parts; sent once per gen
 *   rvideo    one ROI's H.264 chunk (annex B, base64) for the node `id`, drawn in `rect`
 *   lfocus    a field that takes text has the focus on the Mac (the phone opens its keyboard)
 *   lhint     the Mac did not do what the finger asked (an agent holds the card)
 *   lpicture  this page is the picture (a payment field, too big, an error): the phone falls back
 *
 * phone → Mac:
 *   lhi       the phone's view: CSS width and height, device pixel ratio (the Mac's viewport follows)
 *   ldown / lmove / lup / lcancel   the finger, in document CSS px, with its own timing
 *   lscroll   where the phone scrolled the document (the Mac's tab follows, for lazy content and ROIs)
 *   ltext / lkey   typing into the focused field
 *   lnear     a finger is in or near an ROI: its video runs at full rate
 *   lkeyframe the phone's decoder needs a key frame for node `id`
 *   lresync   the phone lost the order: send the whole list of `gen` again
 *
 * Everything is read strictly on both ends; anything out of shape is dropped.
 */


/** One part of a list, a delta or an image: characters of the text that travels (a multiple of 4). */
export const LAYOUT_CHUNK = 48 * 1024
/** A list's JSON is at most this many characters, as it travels and once opened. */
export const LAYOUT_LIST_MAX = 8 * 1024 * 1024
/** Parts one list or delta may have. */
export const LAYOUT_PARTS_MAX = Math.ceil(LAYOUT_LIST_MAX / LAYOUT_CHUNK)
/** One image's bytes at most (as the page replica's resources). */
export const LAYOUT_IMAGE_MAX = 4 * 1024 * 1024
/** Parts one image may have, as base64. */
export const LAYOUT_IMAGE_PARTS_MAX = Math.ceil((LAYOUT_IMAGE_MAX * 4) / 3 / LAYOUT_CHUNK) + 1
/** One ROI chunk's base64, at most. */
export const LAYOUT_VIDEO_MAX = 512 * 1024
/** An ROI picture's side, at most. */
export const LAYOUT_VIDEO_SIDE_MAX = 2048
/** Points in one lmove. */
export const LAYOUT_MOVE_POINTS_MAX = 64
/** The longest text one ltext carries. */
export const LAYOUT_TEXT_MAX = 4096
/** A gesture's own clock (ms since its down) is at most this. */
export const LAYOUT_GESTURE_MS_MAX = 120_000

export type LayoutPictureReason = 'off' | 'payment' | 'overflow' | 'broken' | 'page'

export interface LayoutHello {
  readonly t: 'lhello'
  readonly v: 1
  readonly gen: number
  readonly vw: number
  readonly vh: number
  /** The Mac can encode ROI video (H.264). */
  readonly video: boolean
}

export interface LayoutUpdate {
  readonly t: 'lupd'
  readonly kind: 'list' | 'delta'
  readonly gen: number
  readonly seq: number
  readonly echo: number
  readonly part: number
  readonly parts: number
  readonly data: string
  readonly enc?: 'gzip'
}

export interface LayoutEcho {
  readonly t: 'lecho'
  readonly gen: number
  readonly echo: number
}

export interface LayoutImageChunk {
  readonly t: 'limg'
  readonly gen: number
  readonly id: number
  readonly part: number
  readonly parts: number
  readonly data: string
}

export interface LayoutVideo {
  readonly t: 'rvideo'
  readonly gen: number
  /** The ROI's node (its list entry). */
  readonly id: number
  /** Per (gen, node), rising: a late chunk is not decoded after a newer key. */
  readonly seq: number
  readonly w: number
  readonly h: number
  readonly key: boolean
  /** Where the picture goes, in document CSS px. */
  readonly rect: readonly [number, number, number, number]
  readonly data: string
}

export interface LayoutFocus {
  readonly t: 'lfocus'
  readonly editable: boolean
}

export interface LayoutHint {
  readonly t: 'lhint'
  readonly hint: 'readonly'
}

export interface LayoutPicture {
  readonly t: 'lpicture'
  readonly reason: LayoutPictureReason
}

export type LayoutDown = LayoutHello | LayoutUpdate | LayoutEcho | LayoutImageChunk | LayoutVideo | LayoutFocus | LayoutHint | LayoutPicture

export interface LayoutPoint {
  /** ms since the gesture's down, on the phone's clock. */
  readonly t: number
  readonly x: number
  readonly y: number
  readonly seq: number
}

export type LayoutUp =
  | { readonly t: 'lhi'; readonly vw: number; readonly vh: number; readonly dpr: number }
  | { readonly t: 'ldown'; readonly seq: number; readonly kind: 'touch' | 'mouse'; readonly x: number; readonly y: number; readonly sy: number; readonly gen?: number }
  | { readonly t: 'lmove'; readonly pts: readonly LayoutPoint[]; readonly gen?: number }
  | { readonly t: 'lup' | 'lcancel'; readonly seq: number; readonly t0: number; readonly x: number; readonly y: number; readonly gen?: number }
  | { readonly t: 'lscroll'; readonly y: number; readonly gen?: number }
  | { readonly t: 'ltext'; readonly seq: number; readonly text: string; readonly gen?: number }
  | { readonly t: 'lkey'; readonly seq: number; readonly key: LayoutKey; readonly gen?: number }
  | { readonly t: 'lnear'; readonly on: boolean }
  | { readonly t: 'lkeyframe'; readonly id: number }
  | { readonly t: 'lresync'; readonly gen: number }

/** Keys a phone may press; anything else is refused (a phone cannot make the Mac type a shortcut). */
export const LAYOUT_KEYS = ['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const
export type LayoutKey = (typeof LAYOUT_KEYS)[number]

export const isLayoutKey = (value: unknown): value is LayoutKey =>
  typeof value === 'string' && (LAYOUT_KEYS as readonly string[]).includes(value)

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const GZIP_START = 'H4sI'
const COORD_MAX = 10_000_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const count = (value: unknown, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null

const positive = (value: unknown): number | null => {
  const n = count(value, Number.MAX_SAFE_INTEGER)
  return n !== null && n > 0 ? n : null
}

const coord = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= COORD_MAX ? value : null

const base64 = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length <= max && value.length % 4 === 0 && BASE64.test(value) ? value : null

function readParts(raw: Record<string, unknown>, max: number): { part: number; parts: number } | null {
  const part = count(raw.part, max)
  const parts = count(raw.parts, max)
  return part === null || parts === null || parts === 0 || part >= parts ? null : { part, parts }
}

function readUpdate(raw: Record<string, unknown>, gen: number): LayoutUpdate | null {
  if (raw.kind !== 'list' && raw.kind !== 'delta') return null
  const seq = positive(raw.seq)
  const echo = count(raw.echo, Number.MAX_SAFE_INTEGER)
  const parts = readParts(raw, LAYOUT_PARTS_MAX)
  if (seq === null || echo === null || parts === null || typeof raw.data !== 'string' || raw.data.length > LAYOUT_CHUNK) return null
  if (raw.enc === undefined) return { t: 'lupd', kind: raw.kind, gen, seq, echo, ...parts, data: raw.data }
  if (raw.enc !== 'gzip' || base64(raw.data, LAYOUT_CHUNK) === null || raw.data.length === 0) return null
  if (parts.part === 0 && !raw.data.startsWith(GZIP_START)) return null
  return { t: 'lupd', kind: raw.kind, gen, seq, echo, ...parts, data: raw.data, enc: 'gzip' }
}

function readVideo(raw: Record<string, unknown>, gen: number): LayoutVideo | null {
  const id = positive(raw.id)
  const seq = positive(raw.seq)
  const w = count(raw.w, LAYOUT_VIDEO_SIDE_MAX)
  const h = count(raw.h, LAYOUT_VIDEO_SIDE_MAX)
  const data = base64(raw.data, LAYOUT_VIDEO_MAX)
  const rect = Array.isArray(raw.rect) && raw.rect.length === 4 ? raw.rect.map(coord) : null
  if (id === null || seq === null || !w || !h || data === null || data.length === 0 || typeof raw.key !== 'boolean') return null
  if (rect === null || rect.some((value) => value === null)) return null
  const [x, y, rw, rh] = rect as number[]
  return { t: 'rvideo', gen, id, seq, w, h, key: raw.key, rect: [x, y, rw, rh], data }
}

const PICTURE_REASONS: readonly LayoutPictureReason[] = ['off', 'payment', 'overflow', 'broken', 'page']

/** One message from the Mac, or null for anything that is not one or is too big. */
export function readLayoutDown(raw: unknown): LayoutDown | null {
  if (!isRecord(raw)) return null
  if (raw.t === 'lfocus') return typeof raw.editable === 'boolean' ? { t: 'lfocus', editable: raw.editable } : null
  if (raw.t === 'lhint') return raw.hint === 'readonly' ? { t: 'lhint', hint: 'readonly' } : null
  if (raw.t === 'lpicture') {
    return PICTURE_REASONS.includes(raw.reason as LayoutPictureReason) ? { t: 'lpicture', reason: raw.reason as LayoutPictureReason } : null
  }
  const gen = count(raw.gen, Number.MAX_SAFE_INTEGER)
  if (gen === null) return null
  if (raw.t === 'lhello') {
    const vw = count(raw.vw, 20_000)
    const vh = count(raw.vh, 20_000)
    if (raw.v !== 1 || vw === null || vh === null || typeof raw.video !== 'boolean') return null
    return { t: 'lhello', v: 1, gen, vw, vh, video: raw.video }
  }
  if (raw.t === 'lupd') return readUpdate(raw, gen)
  if (raw.t === 'lecho') {
    const echo = count(raw.echo, Number.MAX_SAFE_INTEGER)
    return echo === null ? null : { t: 'lecho', gen, echo }
  }
  if (raw.t === 'limg') {
    const id = count(raw.id, Number.MAX_SAFE_INTEGER)
    const parts = readParts(raw, LAYOUT_IMAGE_PARTS_MAX)
    const data = base64(raw.data, LAYOUT_CHUNK)
    return id === null || parts === null || data === null ? null : { t: 'limg', gen, id, ...parts, data }
  }
  if (raw.t === 'rvideo') return readVideo(raw, gen)
  return null
}

function readPoint(raw: unknown): LayoutPoint | null {
  if (!isRecord(raw)) return null
  const t = count(raw.t, LAYOUT_GESTURE_MS_MAX)
  const x = coord(raw.x)
  const y = coord(raw.y)
  const seq = positive(raw.seq)
  return t === null || x === null || y === null || seq === null ? null : { t, x, y, seq }
}

/** One message from the phone, or null. */
/** The gen a finger message was meant for (a tap from the last document must not land on the next), or undefined. */
function readGen(raw: Record<string, unknown>): number | undefined | null {
  if (raw.gen === undefined) return undefined
  return count(raw.gen, Number.MAX_SAFE_INTEGER)
}

export function readLayoutUp(raw: unknown): LayoutUp | null {
  if (!isRecord(raw)) return null
  const gen = readGen(raw)
  if (gen === null) return null
  const g = gen === undefined ? {} : { gen }
  switch (raw.t) {
    case 'lhi': {
      const vw = coord(raw.vw)
      const vh = coord(raw.vh)
      const dpr = coord(raw.dpr)
      if (vw === null || vh === null || dpr === null || vw <= 0 || vh <= 0 || dpr <= 0 || dpr > 8) return null
      return { t: 'lhi', vw, vh, dpr }
    }
    case 'ldown': {
      const seq = positive(raw.seq)
      const x = coord(raw.x)
      const y = coord(raw.y)
      const sy = coord(raw.sy)
      if (seq === null || x === null || y === null || sy === null || (raw.kind !== 'touch' && raw.kind !== 'mouse')) return null
      return { t: 'ldown', seq, kind: raw.kind, x, y, sy, ...g }
    }
    case 'lmove': {
      if (!Array.isArray(raw.pts) || raw.pts.length === 0 || raw.pts.length > LAYOUT_MOVE_POINTS_MAX) return null
      const pts: LayoutPoint[] = []
      for (const one of raw.pts) {
        const point = readPoint(one)
        if (point === null) return null
        pts.push(point)
      }
      return { t: 'lmove', pts, ...g }
    }
    case 'lup':
    case 'lcancel': {
      const seq = positive(raw.seq)
      const t0 = count(raw.t0, LAYOUT_GESTURE_MS_MAX)
      const x = coord(raw.x)
      const y = coord(raw.y)
      return seq === null || t0 === null || x === null || y === null ? null : { t: raw.t, seq, t0, x, y, ...g }
    }
    case 'lscroll': {
      const y = coord(raw.y)
      return y === null ? null : { t: 'lscroll', y, ...g }
    }
    case 'ltext': {
      const seq = positive(raw.seq)
      if (seq === null || typeof raw.text !== 'string' || raw.text.length === 0 || raw.text.length > LAYOUT_TEXT_MAX) return null
      return { t: 'ltext', seq, text: raw.text, ...g }
    }
    case 'lkey': {
      const seq = positive(raw.seq)
      return seq === null || !isLayoutKey(raw.key) ? null : { t: 'lkey', seq, key: raw.key, ...g }
    }
    case 'lnear':
      return typeof raw.on === 'boolean' ? { t: 'lnear', on: raw.on } : null
    case 'lkeyframe': {
      const id = positive(raw.id)
      return id === null ? null : { t: 'lkeyframe', id }
    }
    case 'lresync': {
      const gen = count(raw.gen, Number.MAX_SAFE_INTEGER)
      return gen === null ? null : { t: 'lresync', gen }
    }
    default:
      return null
  }
}

/** The card's layout socket; `gzip` when this phone can open gzip. */
export const layoutSocketPath = (browserId: string, gzip: boolean): string =>
  `/api/browser/${encodeURIComponent(browserId)}/layout${gzip ? '?enc=gzip' : ''}`

const LAYOUT_SOCKET = /^\/api\/browser\/[^/?#]+\/layout$/

/** Is this pathname (no query) a card's layout socket? */
export const isLayoutSocketPath = (pathname: string): boolean => LAYOUT_SOCKET.test(pathname)

/** What a phone's query asks for: gzip only when it says exactly `enc=gzip`. */
export function layoutEncodingAsked(query: URLSearchParams): 'plain' | 'gzip' {
  return query.get('enc') === 'gzip' ? 'gzip' : 'plain'
}

/** Cut a text into parts the wire accepts (LAYOUT_CHUNK is a multiple of 4, so base64 parts decode alone). */
export function layoutParts(text: string): string[] {
  const parts = Math.max(1, Math.ceil(text.length / LAYOUT_CHUNK))
  return Array.from({ length: parts }, (_, part) => text.slice(part * LAYOUT_CHUNK, (part + 1) * LAYOUT_CHUNK))
}
