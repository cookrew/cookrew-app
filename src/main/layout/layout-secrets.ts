/**
 * WHAT IS SECRET IN A DOCUMENT, REMEMBERED ON THE MAC (layout-scrub.ts uses it).
 *
 * The security audit of 2026-12-02 kept this book inside the page; the layout stream reads raw values from
 * DOMSnapshot instead, so the same rules are kept here, by backendNodeId, for the life of one document:
 *
 *   A field is SENSITIVE when it is secret now (password, hidden, a secret
 *   autocomplete token anywhere in its token list), was ever secret in this
 *   document (sticky by node, so "show password" stays masked), has the key
 *   (tag + name, or tag + id) of a visible secret field, or is a text field
 *   holding a value a visible secret held (a PIN re-rendered as a new input).
 *
 *   Each VISIBLE secret field keeps its last LAYOUT_FIELD_HISTORY values for
 *   echo blanking; forgetting one of 4+ characters that is not a prefix of the
 *   newest fails the document closed, as does a 33rd field.
 *
 * A payment field, once seen, makes the whole document the picture.
 */
/** Values shorter than this are masked in their own field only, never searched for in other text. */
export const LAYOUT_SCRUB_MIN = 4
/** Visible secret fields one document may have before it fails closed. */
export const LAYOUT_SECRET_FIELDS = 32
/** Values kept per field (the newest), for echoes that lag behind; forgetting one that is not covered fails closed. */
export const LAYOUT_FIELD_HISTORY = 16


const DOT = '•'

interface SecretEntry {
  readonly keys: Set<string>
  readonly ids: Set<number>
  values: string[]
}

export interface FieldFacts {
  readonly id: number
  readonly tag: 'input' | 'textarea' | 'select'
  readonly keys: readonly string[]
  /** Secret by what it is now: password, hidden, a secret autocomplete token. */
  readonly secretNow: boolean
  /** A person sees and types in it (not hidden, not a select). */
  readonly visible: boolean
  readonly value: string
}

const usable = (value: string): boolean => value !== '' && value.length <= 1024 && value.split(DOT).join('') !== ''

/** One value out of a text, and any run of 4+ leading characters of it. */
export function scrubValue(text: string, value: string): string {
  if (value.length < LAYOUT_SCRUB_MIN) return text
  const head = value.slice(0, LAYOUT_SCRUB_MIN)
  let out = ''
  let from = 0
  let at = text.indexOf(head)
  while (at >= 0) {
    let length = LAYOUT_SCRUB_MIN
    while (at + length < text.length && length < value.length && text.charAt(at + length) === value.charAt(length)) length += 1
    out += text.slice(from, at) + DOT.repeat(length)
    from = at + length
    at = text.indexOf(head, from)
  }
  return out + text.slice(from)
}

/** A text for echo matching: lowercased, whitespace removed, and where each kept character was. */
export interface EchoText {
  readonly text: string
  readonly at: readonly number[]
}

/** The normalized text alone: what a search needs, without the index back to the original (cheap to build). */
export function normalizedText(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (!/\s/.test(ch)) out += ch.toLowerCase()
  }
  return out
}

export function normalizeForEcho(text: string): EchoText {
  let out = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (/\s/.test(ch)) continue
    out += ch.toLowerCase()
    at.push(i)
  }
  return { text: out, at }
}

/** One secret's four-character run and where it starts in the secret. */
export interface SecretGram {
  readonly value: string
  readonly offset: number
  /** The run's four characters, kept for a hash hit's check (no slice per position of a text). */
  readonly chars: string
}

/** A 32-bit key for four UTF-16 code units: a hash, verified on every hit (never trusted alone). */
const gramKey = (a: number, b: number, c: number, d: number): number =>
  ((((a * 33 + b) * 33 + c) * 33 + d) | 0) >>> 0

/** Grams built at most (a bound on memory: 32 fields x 16 values is well under it in practice). */
const GRAM_MAX = 200_000

export class SecretBook {
  private readonly sticky = new Set<number>()
  private readonly entries: SecretEntry[] = []
  private paymentSeen = false
  private overflowed = false

  get payment(): boolean {
    return this.paymentSeen
  }

  get over(): boolean {
    return this.overflowed
  }

  /** Was this node ever sensitive in this document (the converter's second lock)? */
  isSticky(id: number): boolean {
    return this.sticky.has(id)
  }

  markPayment(): void {
    this.paymentSeen = true
  }

  /** Nodes the page's watcher saw stop being secret between two captures: sensitive from now on. */
  stick(ids: Iterable<number>): void {
    for (const id of ids) this.sticky.add(id)
  }

  /** Is this field sensitive now? Remembers it, and its value, when it is. */
  sensitive(field: FieldFacts): boolean {
    let hit = this.sticky.has(field.id) || field.secretNow || this.entryByKey(field.keys) !== null
    if (!hit && field.visible) hit = this.entryByValue(field.value) !== null
    if (hit) this.remember(field)
    return hit
  }

  /**
   * Every string with every known visible secret blanked: case-insensitive, whitespace-insensitive, any 4+
   * character run of a secret (not only its start), so a transformed or spaced echo is caught too.
   */
  scrubText(text: string): string {
    if (text.length < LAYOUT_SCRUB_MIN || this.entries.length === 0) return text
    // The normal form is cheap; the index back to the original is built only for a text that actually matched.
    if (this.matchRanges(normalizedText(text)).length === 0) return text
    const norm = normalizeForEcho(text)
    const ranges = this.matchRanges(norm.text)
    if (ranges.length === 0) return text
    let out = ''
    let last = 0
    for (const [from, to] of ranges) {
      const start = norm.at[from]
      const stop = norm.at[to - 1] + 1
      if (start === undefined || stop <= last) continue
      out += text.slice(last, start) + DOT
      last = stop
    }
    return out + text.slice(last)
  }

  /** The ranges of known secrets in a NORMALIZED text (see normalizeForEcho), any 4+ character run. */
  matchRanges(normalized: string): [number, number][] {
    const grams = this.grams()
    if (grams.size === 0) return []
    const out: [number, number][] = []
    const length = normalized.length
    for (let i = 0; i + 4 <= length; ) {
      const found = grams.get(gramKey(normalized.charCodeAt(i), normalized.charCodeAt(i + 1), normalized.charCodeAt(i + 2), normalized.charCodeAt(i + 3)))
      let best = 0
      if (found !== undefined) {
        for (const one of found) {
          // A hash hit is checked against the run itself, then extended: only hits pay for a slice.
          if (normalized.startsWith(one.chars, i)) {
            let run = 4
            while (i + run < length && one.offset + run < one.value.length && normalized.charCodeAt(i + run) === one.value.charCodeAt(one.offset + run)) run += 1
            if (run > best) best = run
          }
        }
      }
      if (best === 0) {
        i += 1
        continue
      }
      out.push([i, i + best])
      i += best
    }
    return out
  }

  /**
   * Every four-character run of every known value, keyed by a hash of its characters (a lookup per position of a
   * text, no slice allocated). Only built while there is a secret worth searching; rebuilt when one is remembered.
   */
  grams(): ReadonlyMap<number, readonly SecretGram[]> {
    if (this.gramCache) return this.gramCache
    const map = new Map<number, SecretGram[]>()
    let built = 0
    for (const entry of this.entries) {
      for (const raw of entry.values) {
        const value = normalizeForEcho(raw).text
        if (value.length < LAYOUT_SCRUB_MIN) continue
        for (let offset = 0; offset + 4 <= value.length && built < GRAM_MAX; offset += 1) {
          const chars = value.slice(offset, offset + 4)
          const key = gramKey(chars.charCodeAt(0), chars.charCodeAt(1), chars.charCodeAt(2), chars.charCodeAt(3))
          const one: SecretGram = { value, offset, chars }
          const list = map.get(key)
          if (list) list.push(one)
          else map.set(key, [one])
          built += 1
        }
      }
    }
    this.gramCache = map
    return map
  }

  hasEchoes(): boolean {
    return this.entries.some((entry) => entry.values.some((value) => value.length >= LAYOUT_SCRUB_MIN))
  }

  private searchCache: string[] | null = null
  private gramCache: ReadonlyMap<number, readonly SecretGram[]> | null = null

  /** The values worth searching: each entry's values that are not a prefix of another kept one (that one covers them). */
  private searchValues(): string[] {
    if (this.searchCache) return this.searchCache
    const all = this.entries.flatMap((entry) => entry.values).filter((value) => value.length >= LAYOUT_SCRUB_MIN)
    const unique = [...new Set(all)]
    this.searchCache = unique.filter((value) => !unique.some((other) => other !== value && other.startsWith(value)))
    return this.searchCache
  }

  private entryByKey(keys: readonly string[]): SecretEntry | null {
    if (keys.length === 0) return null
    return this.entries.find((entry) => keys.some((key) => entry.keys.has(key))) ?? null
  }

  private entryByValue(value: string): SecretEntry | null {
    if (value.length < LAYOUT_SCRUB_MIN) return null
    return this.entries.find((entry) => entry.values.includes(value)) ?? null
  }

  private remember(field: FieldFacts): void {
    this.sticky.add(field.id)
    // A hidden field is masked in itself but holds no secret a person typed: it never takes a place among the visible ones.
    if (!field.visible) return
    const entry = this.entries.find((one) => one.ids.has(field.id)) ?? this.entryByKey(field.keys) ?? this.entryByValue(field.value) ?? this.newEntry()
    if (entry === null) return
    entry.ids.add(field.id)
    for (const key of field.keys) entry.keys.add(key)
    this.note(entry, field.value)
  }

  private newEntry(): SecretEntry | null {
    if (this.entries.length >= LAYOUT_SECRET_FIELDS) {
      this.overflowed = true
      return null
    }
    const entry: SecretEntry = { keys: new Set(), ids: new Set(), values: [] }
    this.entries.push(entry)
    return entry
  }

  private note(entry: SecretEntry, value: string): void {
    if (!usable(value)) return
    const values = [...entry.values.filter((one) => one !== value), value]
    while (values.length > LAYOUT_FIELD_HISTORY) {
      const gone = values.shift() as string
      // Forgotten and not a prefix of the newest (which the prefix match still catches): an echo of it would go out.
      if (gone.length >= LAYOUT_SCRUB_MIN && !value.startsWith(gone)) this.overflowed = true
    }
    entry.values = values
    this.searchCache = null
    this.gramCache = null
  }
}
