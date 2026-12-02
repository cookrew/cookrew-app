/**
 * WHAT A PAGE REPLICA SAYS (design: docs/browser-native-view-design-2026-11-30.html).
 *
 * The Mac's card Chrome is the only real tab: it holds the login, the cookies and
 * the site's own scripts. The phone renders a copy of what that tab is doing —
 * a snapshot and then ordered changes — with its own browser, so scrolling and
 * typing are native on the phone instead of a picture arriving a round trip late.
 *
 * One document at a time, named by `gen` (a new top-level document is the next
 * gen). Inside a gen, `seq` counts the changes; a chunk may arrive twice and is
 * dropped by its seq, and a phone that missed one asks for the whole snapshot
 * again rather than applying a gap. Nothing here carries a URL, a cookie or a
 * password value: resources are fetched by an opaque `ref`.
 */

/**
 * Snapshot chunks are at most this many characters of the text that travels
 * (JSON, or base64 of its gzip), so the bridge's control queue stays small. A
 * multiple of 4: gzip chunks end on whole base64 quads.
 */
export const REPLICA_SNAPSHOT_CHUNK = 48 * 1024
/** A snapshot larger than this is refused: the page falls back to the picture mode. Its JSON once opened is held to it too. */
export const REPLICA_SNAPSHOT_MAX = 8 * 1024 * 1024
/** One change batch is bounded the same way, as it travels and once opened. */
export const REPLICA_MUTATION_MAX = 128 * 1024
/** Changes a phone may be behind before the Mac sends a fresh snapshot instead. */
export const REPLICA_QUEUE_MAX = 400
/** Ops kept per gen on the Mac, for a phone that reconnects. */
export const REPLICA_HISTORY_MAX = 1000

export interface ReplicaHello {
  readonly t: 'rhello'
  readonly v: 1
  readonly gen: number
  readonly title: string
  readonly vw: number
  readonly vh: number
  /** The page cannot be replicated faithfully (cross-origin form, canvas…): use the picture instead. */
  readonly picture?: true
  /**
   * With `picture` only: for now, not for good. A field turned secret after the
   * snapshot (main/replica/replica-session.ts · turnedSecret), so the copy the
   * phone holds is taken down at once, and a fresh, masked snapshot is coming as
   * the next gen: the phone keeps its line and draws it (replica-sequence.ts),
   * bounded by its own mount wait. A phone that does not know `pending` takes
   * the picture for good, which is safe.
   */
  readonly pending?: true
}

/**
 * HOW A SNAPSHOT OR A BATCH TRAVELS (QA 2026-12-01: a real page's snapshot was
 * 993 KB raw, 134 KB gzipped; 6.6 s against 0.9 s to first paint at 150 KB/s).
 *
 * `plain` is the JSON itself, as it always was. `gzip` is the base64 of the
 * gzip bytes of that same JSON, marked `enc: 'gzip'` on the message; the limits
 * are on the text that travels, so more events fit in a chunk. A snapshot is
 * compressed whole and then cut into chunks on whole base64 quads, so each part
 * decodes alone. Only a phone that asks for gzip (`?enc=gzip` on its socket)
 * is sent it, and even then a batch gzip would not make smaller goes plain: an
 * old phone never asks, and an old Mac never answers in gzip.
 */
export type ReplicaEncoding = 'plain' | 'gzip'

export interface ReplicaSnapshot {
  readonly t: 'rsnap'
  readonly gen: number
  /** 0-based chunk number, and how many chunks the snapshot has. */
  readonly part: number
  readonly parts: number
  /** A piece of the recorded event array, as JSON; with enc, a piece of its gzip as base64. */
  readonly data: string
  readonly enc?: 'gzip'
}

/** A batch of recorded changes, in order. */
export interface ReplicaMutations {
  readonly t: 'rmut'
  readonly gen: number
  readonly seq: number
  /** The changes as JSON; with enc, their gzip as base64. */
  readonly ops: string
  readonly enc?: 'gzip'
}

/** The phone missed a change: send gen `gen` from the start (snapshot again). */
export interface ReplicaResync {
  readonly t: 'rresync'
  readonly gen: number
  readonly have: number
}

/** The phone's scroll position, as an intent for the Mac to apply. */
export interface ReplicaScroll {
  readonly t: 'rscroll'
  readonly gen: number
  /** The scroll container's node id, or 0 for the document. */
  readonly id: number
  readonly x: number
  readonly y: number
}

/**
 * THE PHONE HAS DRAWN ITS COPY OF `gen` (QA 2026-12-01): the Mac's tiles for
 * that gen start only now, so their JPEGs never compete with the snapshot on a
 * slow line. Sent once per copy drawn, and only by a phone whose socket said it
 * would (`native=1`, replicaTellsNative); an old phone never says it, and an
 * old Mac ignores it.
 */
export interface ReplicaNative {
  readonly t: 'rnative'
  readonly gen: number
}

/**
 * WHAT THE FINGER DID ON THE PHONE, for the Mac to do to the real page
 * (design section 2: the phone collects the intent, the Mac performs it with
 * trusted input, so a site only ever sees its one real Chrome).
 *
 * `id` is the recorded node's id (rrweb's id), never a coordinate: the two ends
 * lay the page out with different fonts, and a control can sit off the phone's
 * view while the Mac's own copy has it on screen.
 */
export interface ReplicaIntent {
  readonly t: 'rintent'
  readonly gen: number
  /** The phone's own action id, so a repeat of one intent is done once. */
  readonly aid: number
  readonly kind: 'tap' | 'input' | 'key' | 'select' | 'focus' | 'drag'
  readonly id: number
  /** input: the field's whole new value; select: the option's value; key: the key's name. */
  readonly value?: string
  /**
   * A point of the element's own box, as fractions of its width and height in
   * [0, 1] (a tile, replica-tiles.ts): where in a cross-origin frame the finger
   * was. A tap may carry one (both or neither); a drag starts there.
   */
  readonly fx?: number
  readonly fy?: number
  /** drag: where it ends, as fractions of the same box. */
  readonly tx?: number
  readonly ty?: number
}

/**
 * THE PIXELS OF ONE ELEMENT'S BOX (design section 4): what the replica cannot
 * copy (a cross-origin frame: a login form, a captcha) is captured on the Mac
 * and painted by the phone INSIDE the copied element's own box, stretched to
 * it, so it moves and scales with the element. Never part of a gen's history:
 * only the newest tile of a node matters, and an old gen's tile is nobody's.
 *
 * `id` is the recorded node; `seq` rises per gen so a late tile cannot paint
 * over a newer one; `w`/`h` the image's size in pixels (the box's CSS size);
 * `data` a JPEG, base64.
 */
export interface ReplicaTile {
  readonly t: 'rtile'
  readonly gen: number
  readonly id: number
  readonly seq: number
  readonly w: number
  readonly h: number
  readonly data: string
}

/** One tile's base64 is at most this many characters (about 384 KB of JPEG). */
export const REPLICA_TILE_MAX = 512 * 1024
/** A tile's side is at most this many pixels. */
export const REPLICA_TILE_SIDE_MAX = 4096

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
/** Every JPEG starts FF D8 FF: "/9j/" in base64. */
const JPEG_START = '/9j/'

/** Keys an intent may press; anything else is refused (a phone cannot make the Mac type a shortcut). */
export const REPLICA_KEYS = ['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const
export type ReplicaKey = (typeof REPLICA_KEYS)[number]

/** The longest value an input intent may carry (a paste of a whole document is refused). */
export const REPLICA_VALUE_MAX = 4096
/** How many action ids a replica remembers, so a repeated intent is not done twice. */
export const REPLICA_AID_MEMORY = 64

export const isReplicaKey = (value: unknown): value is ReplicaKey =>
  typeof value === 'string' && (REPLICA_KEYS as readonly string[]).includes(value)

export type ReplicaDown = ReplicaHello | ReplicaSnapshot | ReplicaMutations | ReplicaTile
export type ReplicaUp = ReplicaResync | ReplicaScroll | ReplicaIntent | ReplicaNative

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const boundedText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length <= max ? value : null

const count = (value: unknown, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null

/** A fraction of a box: a finite number in [0, 1], edges included. */
export const isFraction = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

/** A JPEG as base64, within the tile limit; null for anything else. */
const jpegData = (value: unknown): string | null => {
  const text = boundedText(value, REPLICA_TILE_MAX)
  return text !== null && text.startsWith(JPEG_START) && text.length % 4 === 0 && BASE64.test(text) ? text : null
}

function readTile(raw: Record<string, unknown>, gen: number): ReplicaTile | null {
  const id = count(raw.id, Number.MAX_SAFE_INTEGER)
  const seq = count(raw.seq, Number.MAX_SAFE_INTEGER)
  const w = count(raw.w, REPLICA_TILE_SIDE_MAX)
  const h = count(raw.h, REPLICA_TILE_SIDE_MAX)
  const data = jpegData(raw.data)
  if (id === null || id === 0 || seq === null || w === null || w === 0 || h === null || h === 0 || data === null) return null
  return { t: 'rtile', gen, id, seq, w, h, data }
}

type IntentHead = Pick<ReplicaIntent, 't' | 'gen' | 'aid' | 'id'>

/** A tap, with a point of the box when it names one: both fractions, or neither. */
function readTap(raw: Record<string, unknown>, head: IntentHead): ReplicaIntent | null {
  if (raw.fx === undefined && raw.fy === undefined) return { ...head, kind: 'tap' }
  return isFraction(raw.fx) && isFraction(raw.fy) ? { ...head, kind: 'tap', fx: raw.fx, fy: raw.fy } : null
}

function readDrag(raw: Record<string, unknown>, head: IntentHead): ReplicaIntent | null {
  const { fx, fy, tx, ty } = raw
  if (!isFraction(fx) || !isFraction(fy) || !isFraction(tx) || !isFraction(ty)) return null
  return { ...head, kind: 'drag', fx, fy, tx, ty }
}

/** Every gzip member starts 1f 8b 08: "H4sI" in base64. */
const GZIP_START = 'H4sI'

/**
 * The text of a snapshot chunk or a batch, read for its encoding: plain is any
 * text within the limit; gzip is whole base64 quads, and the start of a gzip
 * member where the body starts. `enc` absent is plain; any other value, refused.
 */
function encodedText(raw: Record<string, unknown>, value: unknown, max: number, first: boolean): { text: string; enc?: 'gzip' } | null {
  const text = boundedText(value, max)
  if (text === null) return null
  if (!('enc' in raw)) return { text }
  if (raw.enc !== 'gzip' || text.length === 0 || text.length % 4 !== 0 || !BASE64.test(text)) return null
  return first && !text.startsWith(GZIP_START) ? null : { text, enc: 'gzip' }
}

function readSnapshot(raw: Record<string, unknown>, gen: number): ReplicaSnapshot | null {
  const part = count(raw.part, 10_000)
  const parts = count(raw.parts, 10_000)
  if (part === null || parts === null || parts === 0 || part >= parts) return null
  const body = encodedText(raw, raw.data, REPLICA_SNAPSHOT_CHUNK, part === 0)
  if (body === null) return null
  return { t: 'rsnap', gen, part, parts, data: body.text, ...(body.enc ? { enc: body.enc } : {}) }
}

function readMutations(raw: Record<string, unknown>, gen: number): ReplicaMutations | null {
  const seq = count(raw.seq, REPLICA_HISTORY_MAX * 10)
  const body = encodedText(raw, raw.ops, REPLICA_MUTATION_MAX, true)
  if (seq === null || body === null) return null
  return { t: 'rmut', gen, seq, ops: body.text, ...(body.enc ? { enc: body.enc } : {}) }
}

/** Read one message from the Mac, or null for anything that is not one, or is too big. */
export function readReplicaDown(raw: unknown): ReplicaDown | null {
  if (!isRecord(raw)) return null
  const gen = count(raw.gen, Number.MAX_SAFE_INTEGER)
  if (gen === null) return null
  if (raw.t === 'rhello') {
    const title = boundedText(raw.title, 512)
    const vw = count(raw.vw, 20_000)
    const vh = count(raw.vh, 20_000)
    if (raw.v !== 1 || title === null || vw === null || vh === null) return null
    const picture = raw.picture === true
    return {
      t: 'rhello',
      v: 1,
      gen,
      title,
      vw,
      vh,
      ...(picture ? { picture: true as const } : {}),
      ...(picture && raw.pending === true ? { pending: true as const } : {})
    }
  }
  if (raw.t === 'rsnap') return readSnapshot(raw, gen)
  if (raw.t === 'rmut') return readMutations(raw, gen)
  if (raw.t === 'rtile') return readTile(raw, gen)
  return null
}

/** Read one message from the phone, or null. */
export function readReplicaUp(raw: unknown): ReplicaUp | null {
  if (!isRecord(raw)) return null
  const gen = count(raw.gen, Number.MAX_SAFE_INTEGER)
  if (gen === null) return null
  if (raw.t === 'rresync') {
    const have = count(raw.have, REPLICA_HISTORY_MAX * 10)
    return have === null ? null : { t: 'rresync', gen, have }
  }
  if (raw.t === 'rnative') return { t: 'rnative', gen }
  if (raw.t === 'rscroll') {
    const id = count(raw.id, Number.MAX_SAFE_INTEGER)
    const x = typeof raw.x === 'number' && Number.isFinite(raw.x) ? Math.round(raw.x) : null
    const y = typeof raw.y === 'number' && Number.isFinite(raw.y) ? Math.round(raw.y) : null
    if (id === null || x === null || y === null || Math.abs(x) > 10_000_000 || Math.abs(y) > 10_000_000) return null
    return { t: 'rscroll', gen, id, x, y }
  }
  if (raw.t === 'rintent') {
    const aid = count(raw.aid, Number.MAX_SAFE_INTEGER)
    const id = count(raw.id, Number.MAX_SAFE_INTEGER)
    if (aid === null || id === null) return null
    const head: IntentHead = { t: 'rintent', gen, aid, id }
    if (raw.kind === 'tap') return readTap(raw, head)
    if (raw.kind === 'drag') return readDrag(raw, head)
    if (raw.kind === 'focus') return { ...head, kind: 'focus' }
    if (raw.kind === 'key') return isReplicaKey(raw.value) ? { t: 'rintent', gen, aid, kind: 'key', id, value: raw.value } : null
    const value = boundedText(raw.value, REPLICA_VALUE_MAX)
    if (value === null) return null
    return raw.kind === 'input' || raw.kind === 'select' ? { t: 'rintent', gen, aid, kind: raw.kind, id, value } : null
  }
  return null
}

const REPLICA_SOCKET = /^\/api\/browser\/[^/?#]+\/replica$/

/**
 * Where a phone opens one card's replica: a socket beside the live view's
 * (`/stream`), owner-paired the same way, and carried by the same bridges. A
 * phone that can inflate gzip says so in the query (replicaEncodingAsked); a
 * phone that will say when its copy is drawn (rnative) says that too
 * (replicaTellsNative); a phone that wants the low-data tile plan says
 * `data=low` (replicaDataAsked). An old phone says none of it.
 */
export const replicaSocketPath = (browserId: string, encoding: ReplicaEncoding = 'plain', tellsNative = false, dataLow = false): string => {
  const query = [
    ...(encoding === 'gzip' ? ['enc=gzip'] : []),
    ...(tellsNative ? ['native=1'] : []),
    ...(dataLow ? ['data=low'] : [])
  ].join('&')
  return `/api/browser/${encodeURIComponent(browserId)}/replica${query ? `?${query}` : ''}`
}

/** What a phone's socket query asks for: gzip only when it says exactly that; an old phone says nothing. */
export const replicaEncodingAsked = (query: URLSearchParams): ReplicaEncoding => (query.get('enc') === 'gzip' ? 'gzip' : 'plain')

/** Will this phone say when its copy is drawn (rnative)? Only when its query says exactly `native=1`. */
export const replicaTellsNative = (query: URLSearchParams): boolean => query.get('native') === '1'

/**
 * Does this phone want the low-data tile plan? Only when its query says exactly
 * `data=low` (owner 2026-12-02: the phone's plan is nearly spent). A phone that
 * says nothing, or anything else, gets today's plan.
 */
export const replicaDataAsked = (query: URLSearchParams): boolean => query.get('data') === 'low'

/** Is this pathname (no query) a card's replica socket? */
export const isReplicaSocketPath = (pathname: string): boolean => REPLICA_SOCKET.test(pathname)

/**
 * Split a snapshot's text into chunks the wire accepts: its JSON, or (gzip) the
 * base64 of its gzip, which the chunk size cuts on whole quads (48 KB is a
 * multiple of 4), so every part decodes on its own.
 */
export function snapshotChunks(gen: number, data: string, enc?: 'gzip'): ReplicaSnapshot[] {
  const parts = Math.max(1, Math.ceil(data.length / REPLICA_SNAPSHOT_CHUNK))
  return Array.from({ length: parts }, (_, part) => ({
    t: 'rsnap' as const,
    gen,
    part,
    parts,
    data: data.slice(part * REPLICA_SNAPSHOT_CHUNK, (part + 1) * REPLICA_SNAPSHOT_CHUNK),
    ...(enc ? { enc } : {})
  }))
}

/** One gen's chunks in part order; null until every part is present, all of one count and one encoding. */
export function orderedSnapshot(chunks: Iterable<ReplicaSnapshot>, gen: number): ReplicaSnapshot[] | null {
  const parts = [...chunks].filter((chunk) => chunk.gen === gen)
  const first = parts[0]
  if (!first || parts.length !== first.parts) return null
  if (parts.some((chunk) => chunk.parts !== first.parts || chunk.enc !== first.enc)) return null
  const ordered = [...parts].sort((a, b) => a.part - b.part)
  return ordered.every((chunk, index) => chunk.part === index) ? ordered : null
}

/** Put chunks back together (the text as it travelled); null until every part of one gen is present. */
export function joinSnapshot(chunks: Iterable<ReplicaSnapshot>, gen: number): string | null {
  return orderedSnapshot(chunks, gen)?.map((chunk) => chunk.data).join('') ?? null
}
