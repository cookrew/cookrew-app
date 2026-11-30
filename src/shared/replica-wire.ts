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

/** Snapshot chunks are at most this many bytes of JSON, so the bridge's control queue stays small. */
export const REPLICA_SNAPSHOT_CHUNK = 48 * 1024
/** A snapshot larger than this is refused: the page falls back to the picture mode. */
export const REPLICA_SNAPSHOT_MAX = 8 * 1024 * 1024
/** One change batch is bounded the same way. */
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
}

export interface ReplicaSnapshot {
  readonly t: 'rsnap'
  readonly gen: number
  /** 0-based chunk number, and how many chunks the snapshot has. */
  readonly part: number
  readonly parts: number
  /** A piece of the recorded event array, as JSON. */
  readonly data: string
}

/** A batch of recorded changes, in order. */
export interface ReplicaMutations {
  readonly t: 'rmut'
  readonly gen: number
  readonly seq: number
  readonly ops: string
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
  readonly kind: 'tap' | 'input' | 'key' | 'select' | 'focus'
  readonly id: number
  /** input: the field's whole new value; select: the option's value; key: the key's name. */
  readonly value?: string
}

/** Keys an intent may press; anything else is refused (a phone cannot make the Mac type a shortcut). */
export const REPLICA_KEYS = ['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const
export type ReplicaKey = (typeof REPLICA_KEYS)[number]

/** The longest value an input intent may carry (a paste of a whole document is refused). */
export const REPLICA_VALUE_MAX = 4096
/** How many action ids a replica remembers, so a repeated intent is not done twice. */
export const REPLICA_AID_MEMORY = 64

export const isReplicaKey = (value: unknown): value is ReplicaKey =>
  typeof value === 'string' && (REPLICA_KEYS as readonly string[]).includes(value)

export type ReplicaDown = ReplicaHello | ReplicaSnapshot | ReplicaMutations
export type ReplicaUp = ReplicaResync | ReplicaScroll | ReplicaIntent

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const boundedText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length <= max ? value : null

const count = (value: unknown, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null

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
    return { t: 'rhello', v: 1, gen, title, vw, vh, ...(raw.picture === true ? { picture: true as const } : {}) }
  }
  if (raw.t === 'rsnap') {
    const part = count(raw.part, 10_000)
    const parts = count(raw.parts, 10_000)
    const data = boundedText(raw.data, REPLICA_SNAPSHOT_CHUNK)
    if (part === null || parts === null || parts === 0 || part >= parts || data === null) return null
    return { t: 'rsnap', gen, part, parts, data }
  }
  if (raw.t === 'rmut') {
    const seq = count(raw.seq, REPLICA_HISTORY_MAX * 10)
    const ops = boundedText(raw.ops, REPLICA_MUTATION_MAX)
    if (seq === null || ops === null) return null
    return { t: 'rmut', gen, seq, ops }
  }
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
    if (raw.kind === 'tap' || raw.kind === 'focus') return { t: 'rintent', gen, aid, kind: raw.kind, id }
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
 * (`/stream`), owner-paired the same way, and carried by the same bridges.
 */
export const replicaSocketPath = (browserId: string): string => `/api/browser/${encodeURIComponent(browserId)}/replica`

/** Is this pathname (no query) a card's replica socket? */
export const isReplicaSocketPath = (pathname: string): boolean => REPLICA_SOCKET.test(pathname)

/** Split a snapshot's JSON into chunks the wire accepts. */
export function snapshotChunks(gen: number, data: string): ReplicaSnapshot[] {
  const parts = Math.max(1, Math.ceil(data.length / REPLICA_SNAPSHOT_CHUNK))
  return Array.from({ length: parts }, (_, part) => ({
    t: 'rsnap' as const,
    gen,
    part,
    parts,
    data: data.slice(part * REPLICA_SNAPSHOT_CHUNK, (part + 1) * REPLICA_SNAPSHOT_CHUNK)
  }))
}

/** Put chunks back together; null until every part of one gen is present. */
export function joinSnapshot(chunks: Iterable<ReplicaSnapshot>, gen: number): string | null {
  const parts = [...chunks].filter((chunk) => chunk.gen === gen)
  const first = parts[0]
  if (!first || parts.length !== first.parts) return null
  const ordered = [...parts].sort((a, b) => a.part - b.part)
  return ordered.every((chunk, index) => chunk.part === index) ? ordered.map((chunk) => chunk.data).join('') : null
}
