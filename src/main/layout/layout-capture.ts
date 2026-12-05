/**
 * ONE DOCUMENT'S CAPTURES → WIRE MESSAGES (layout-session.ts runs it).
 *
 * A capture's answer (DOMSnapshot) is read strictly (layout-snapshot.ts),
 * normalized for a Retina host, SCRUBBED (layout-scrub.ts) before anything is
 * converted, converted (layout-convert.ts), and diffed against the last list
 * this phone was sent: the first list of a gen, or one after a resync, goes
 * whole; later ones as a delta keyed by node; nothing changed sends only an
 * echo when the input count moved. Every image a list names for the first
 * time in the gen has its bytes sent right after (`limg`), once.
 *
 * A seal (a payment field, a book that overflowed, a list too big) is final
 * for the document: the outcome says so and nothing of it is sent.
 */
import { gzipSync } from 'node:zlib'
import { diffLayoutLists, emptyLayoutDelta, type LayoutList } from '../../shared/layout-list'
import { LAYOUT_LIST_MAX, layoutParts, type LayoutDown, type LayoutPictureReason } from '../../shared/layout-wire'
import { newLayoutTables, toLayoutList, type LayoutTables } from './layout-convert'
import type { LayoutImages } from './layout-images'
import { scrubOutgoing } from './layout-echo'
import { scrubSnapshot } from './layout-scrub'
import { SecretBook } from './layout-secrets'
import { geometryScale, normalizeScale, readSnapshot } from './layout-snapshot'

export interface CaptureViewport {
  readonly width: number
  readonly height: number
  readonly scale: number
}

export type CaptureOutcome =
  | { readonly kind: 'messages'; readonly messages: LayoutDown[]; readonly list: LayoutList }
  | { readonly kind: 'none'; readonly list: LayoutList | null }
  | { readonly kind: 'sealed'; readonly reason: LayoutPictureReason }

/**
 * A cheap upper bound of a value's JSON length, walked without building the string: every string once, every
 * other value as a few characters. A list that cannot fit the wire is refused before the main thread spends a
 * stringify and a copy on it (review 2026-12-05).
 */
export function estimateJson(value: unknown): number {
  let total = 0
  const stack: unknown[] = [value]
  let visited = 0
  while (stack.length > 0 && visited < 2_000_000) {
    visited += 1
    const one = stack.pop()
    if (typeof one === 'string') total += one.length + 2
    else if (typeof one === 'number' || typeof one === 'boolean' || one === null) total += 8
    else if (Array.isArray(one)) {
      total += 2 + one.length
      for (const inner of one) stack.push(inner)
    } else if (typeof one === 'object') {
      total += 2
      for (const inner of Object.values(one)) stack.push(inner)
    }
    if (total > LAYOUT_LIST_MAX) return total
  }
  return total
}

/** Text gzipped as base64 when that is smaller on the wire; null otherwise. */
export function packed(text: string): string | null {
  const bytes = Buffer.from(text, 'utf8')
  const out = gzipSync(bytes).toString('base64')
  return out.length < bytes.length ? out : null
}

export class LayoutDocument {
  readonly book = new SecretBook()
  private readonly tables: LayoutTables = newLayoutTables()
  private last: LayoutList | null = null
  private seq = 0
  private lastEcho = 0
  private sentImages = new Set<number>()
  private needFull = true
  private sealed: LayoutPictureReason | null = null

  constructor(
    readonly gen: number,
    private readonly images: LayoutImages,
    private readonly gzip: boolean
  ) {}

  get seal(): LayoutPictureReason | null {
    return this.sealed
  }

  /** The phone lost its order: the next capture goes whole. */
  resync(): void {
    this.needFull = true
  }

  sealWith(reason: LayoutPictureReason): void {
    this.sealed ??= reason
  }

  /** One capture's raw answer → what to send. Throws only for a bug; a bad snapshot is a seal or nothing. */
  take(raw: unknown, echo: number, viewport: CaptureViewport): CaptureOutcome {
    if (this.sealed) return { kind: 'sealed', reason: this.sealed }
    const read = readSnapshot(raw)
    if (read === null) {
      this.sealed = 'overflow'
      return { kind: 'sealed', reason: 'overflow' }
    }
    const snap = normalizeScale(read, geometryScale(read, viewport.width))
    const scrubbed = scrubSnapshot(snap, this.book)
    if (scrubbed.kind === 'sealed') {
      this.sealed = scrubbed.reason
      return { kind: 'sealed', reason: scrubbed.reason }
    }
    const converted = toLayoutList(scrubbed.snap, {
      tables: this.tables,
      resolveImage: (url) => this.images.resolve(url),
      sensitive: (id) => this.book.isSticky(id),
      viewport
    })
    if (converted.kind === 'overflow') {
      this.sealed = 'overflow'
      return { kind: 'sealed', reason: 'overflow' }
    }
    // The last scrub, over what will actually be drawn (layout-echo.ts): CSS-transformed, spaced or split echoes.
    const list = scrubOutgoing(converted.list, this.book)
    const messages: LayoutDown[] = []
    const last = this.last
    // A new viewport (the phone's size taken, or lost to an agent) is a whole list: deltas carry no viewport.
    const resized = last !== null && (last.vw !== list.vw || last.vh !== list.vh || last.dpr !== list.dpr)
    // The size is known before the string is built: a page that cannot fit is the picture, never a stall.
    if (estimateJson(list) > LAYOUT_LIST_MAX) {
      this.sealed = 'overflow'
      return { kind: 'sealed', reason: 'overflow' }
    }
    if (last === null || this.needFull || resized) {
      const sent = this.update('list', JSON.stringify(list), echo, messages)
      if (!sent) return { kind: 'sealed', reason: this.sealed ?? 'overflow' }
      this.needFull = false
    } else {
      const delta = diffLayoutLists(last, list)
      if (emptyLayoutDelta(delta)) {
        this.last = list
        if (echo > this.lastEcho) {
          this.lastEcho = echo
          return { kind: 'messages', messages: [{ t: 'lecho', gen: this.gen, echo }], list }
        }
        return { kind: 'none', list }
      }
      if (!this.update('delta', JSON.stringify(delta), echo, messages)) return { kind: 'sealed', reason: this.sealed ?? 'overflow' }
    }
    this.last = list
    this.lastEcho = echo
    for (const [id] of list.imgs) {
      if (this.sentImages.has(id)) continue
      const body = this.images.body(id)
      if (!body) continue
      this.sentImages.add(id)
      const parts = layoutParts(body.toString('base64'))
      parts.forEach((data, part) => messages.push({ t: 'limg', gen: this.gen, id, part, parts: parts.length, data }))
    }
    return { kind: 'messages', messages, list }
  }

  private update(kind: 'list' | 'delta', json: string, echo: number, out: LayoutDown[]): boolean {
    if (json.length > LAYOUT_LIST_MAX) {
      this.sealed = 'overflow'
      return false
    }
    this.seq += 1
    const gz = this.gzip && json.length > 1024 ? packed(json) : null
    const parts = layoutParts(gz ?? json)
    parts.forEach((data, part) =>
      out.push({ t: 'lupd', kind, gen: this.gen, seq: this.seq, echo, part, parts: parts.length, data, ...(gz ? { enc: 'gzip' as const } : {}) })
    )
    return true
  }
}
