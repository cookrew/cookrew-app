/**
 * WHAT IS SECRET IN A DOCUMENT, REMEMBERED ON THE MAC (layout-scrub.ts uses it).
 *
 * The page replica keeps this book inside the page (replica/sensitive-script.ts);
 * the layout stream reads raw values from DOMSnapshot instead, so the same
 * rules are kept here, by backendNodeId, for the life of one document:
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
import { REPLICA_FIELD_HISTORY, REPLICA_SCRUB_MIN, REPLICA_SECRET_FIELDS } from '../replica/sensitive-script'

export const LAYOUT_SCRUB_MIN = REPLICA_SCRUB_MIN
export const LAYOUT_SECRET_FIELDS = REPLICA_SECRET_FIELDS
export const LAYOUT_FIELD_HISTORY = REPLICA_FIELD_HISTORY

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

  /** Every string with every known visible secret blanked (4+ characters, and prefixes of them). */
  scrubText(text: string): string {
    if (text.length < LAYOUT_SCRUB_MIN || this.entries.length === 0) return text
    let out = text
    for (const value of this.searchValues()) out = scrubValue(out, value)
    return out
  }

  hasEchoes(): boolean {
    return this.entries.some((entry) => entry.values.some((value) => value.length >= LAYOUT_SCRUB_MIN))
  }

  private searchCache: string[] | null = null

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
  }
}
