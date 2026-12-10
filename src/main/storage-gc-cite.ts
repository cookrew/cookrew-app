/**
 * WHICH ATTACHMENT NAMES A TEXT CITES, IN ONE PASS.
 *
 * The sweep keeps an attachment when any store's text contains its file name.
 * It used to ask `text.includes(name)` once per pending name per file, so the
 * cost was (bytes of every store) × (attachments not yet seen). On 2026-12-10
 * that was 452 names against 1.2 GB of team session sidecars, ~500 GB of
 * memchr: the sweep worker held a core for over a minute on EVERY launch, and
 * preview updates relaunch the app many times an hour.
 *
 * Same answer, one pass: a rolling hash over a fixed window (the shortest
 * name's length, from MIN_WINDOW up) finds where a name could start, and only
 * there is the name itself compared. Names shorter than MIN_WINDOW are rare
 * and keep the plain `includes`. The answer is exactly the set `includes`
 * gives — a hash hit is always confirmed by a full comparison.
 */

const MIN_WINDOW = 4
const MAX_WINDOW = 16
const BASE = 0x01000193
/** A cheap first filter on the hash before the Map lookup. */
const FILTER_BITS = 16
const FILTER_MASK = (1 << FILTER_BITS) - 1

export interface CiteIndex {
  window: number
  /** Names shorter than the window, searched with includes. */
  short: readonly string[]
  /** Hash of a name's first `window` chars → the names that start that way. */
  buckets: ReadonlyMap<number, readonly string[]>
  filter: Uint8Array
  /** BASE^(window-1), for taking the leaving char out of the rolling hash. */
  lead: number
}

function hashOf(text: string, start: number, length: number): number {
  let h = 0
  for (let i = start; i < start + length; i += 1) h = (Math.imul(h, BASE) + text.charCodeAt(i)) | 0
  return h
}

/** Build the search index for a set of names. Empty names are ignored. */
export function citeIndex(names: Iterable<string>): CiteIndex {
  const all = [...new Set(names)].filter((name) => name.length > 0)
  const long = all.filter((name) => name.length >= MIN_WINDOW)
  const window = long.length === 0 ? MIN_WINDOW : Math.min(MAX_WINDOW, ...long.map((name) => name.length))
  const buckets = new Map<number, string[]>()
  const filter = new Uint8Array(1 << FILTER_BITS)
  for (const name of long) {
    const h = hashOf(name, 0, window)
    buckets.set(h, [...(buckets.get(h) ?? []), name])
    filter[h & FILTER_MASK] = 1
  }
  let lead = 1
  for (let i = 1; i < window; i += 1) lead = Math.imul(lead, BASE)
  return { window, short: all.filter((name) => name.length < MIN_WINDOW), buckets, filter, lead }
}

/** The names of `pending` that occur anywhere in `text`. */
export function citedNames(text: string, index: CiteIndex, pending: ReadonlySet<string>): string[] {
  const hits = new Set<string>()
  for (const name of index.short) if (pending.has(name) && text.includes(name)) hits.add(name)
  const { window, buckets, filter, lead } = index
  if (buckets.size === 0 || text.length < window) return [...hits]
  let h = hashOf(text, 0, window)
  for (let start = 0; ; start += 1) {
    if (filter[h & FILTER_MASK] === 1) {
      for (const name of buckets.get(h) ?? []) {
        if (pending.has(name) && !hits.has(name) && text.startsWith(name, start)) hits.add(name)
      }
    }
    const next = start + window
    if (next >= text.length) break
    h = (Math.imul(h - Math.imul(text.charCodeAt(start), lead), BASE) + text.charCodeAt(next)) | 0
  }
  return [...hits]
}
