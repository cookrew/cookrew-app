/**
 * NO SECRET LEAVES THE MAC IN A LAYOUT LIST (security audit carried over from
 * the audit of 2026-12-02; layout-secrets.ts keeps the book).
 *
 * DOMSnapshot hands the Mac every field's live value (`inputValue`, the value
 * attribute, a textarea's text), for every document in the capture and inside
 * every shadow root, open or closed (measured in real Chrome). So the snapshot
 * is scrubbed here, BEFORE it is converted, and the converter never sees a
 * secret to draw:
 *
 *   - every input and textarea of EVERY document is judged by the book; a
 *     sensitive one's value (inputValue, value attribute, text value, its text
 *     children) becomes bullets of the same length, or nothing for a hidden
 *     field. The table's strings are shared, so every other use of the same
 *     string is masked too (the safe side);
 *   - then every string of the table has the known visible secrets, and any
 *     4+ character prefix of them, blanked: an echo of a password in the page's
 *     text never reaches a list;
 *   - a payment field anywhere (a cc-* token, or a name, id, placeholder,
 *     aria-label, data-stripe/-card, <label>, aria-labelledby text or title
 *     that says card number, CVC or expiry) seals the document: nothing more is
 *     converted for it, the phone is told to show the picture;
 *   - a book that overflowed (more secret fields than it can keep apart, or a
 *     history that would forget an echo-able value) seals the same way.
 *
 * Frames' documents are judged (their secrets feed the echo search) but never
 * converted: a frame on the phone is ROI video, never its DOM.
 */
import { PAYMENT_HINT, SECRET_AUTOCOMPLETE, isPaymentField } from '../../shared/layout-sanitize'
import type { SecretBook, FieldFacts } from './layout-secrets'
import { STYLE_INDEX } from './layout-css'
import { indexDocument, type DocumentIndex, type Snapshot } from './layout-snapshot'

export type ScrubOutcome = { readonly kind: 'ok'; readonly snap: Snapshot; readonly masked: number } | { readonly kind: 'sealed'; readonly reason: 'payment' | 'overflow' }

/**
 * The most string bytes one scrub walks in a capture (review 2026-12-05: a page with a secret armed let the
 * scrub run over 37 MB of snapshot strings and a single 8 M-character node: 1.2-2.2 s of synchronous work per
 * capture, repeated by a self-mutating page). The scrub is linear (~72 ms per MB measured), so 2 MB keeps the
 * worst in-budget capture at about 150 ms. Past it the document fails closed: the card is the picture, and there
 * is never a partial scrub.
 */
export const LAYOUT_SCRUB_BYTES_MAX = 2 * 1024 * 1024

/**
 * The longest ONE string may be before the document fails closed. The table also holds strings no node draws —
 * an inline <script> (a hydration payload), an inline <style> (critical CSS), a JSON data block — which are
 * commonly 100 KB to 1 MB and whose size must not cost a page its layout. A drawn text longer than 64 KB is
 * clipped when it is drawn, and one longer than this is not a page a phone can draw.
 */
export const LAYOUT_SCRUB_STRING_MAX = 1024 * 1024

/** Are this snapshot's strings within what one scrub may walk? Checked before anything is read, converted or scrubbed. */
export function scrubWithinBounds(snap: Snapshot): boolean {
  let total = 0
  for (const text of snap.strings) {
    if (text.length > LAYOUT_SCRUB_STRING_MAX) return false
    total += text.length
    if (total > LAYOUT_SCRUB_BYTES_MAX) return false
  }
  return true
}

const DOT = '•'
/** Characters of a label read for its words. */
const LABEL_TEXT_MAX = 200
/** Nodes one label's text walk may visit. */
const LABEL_NODES_MAX = 400

const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** The text under a node (its text nodes, in order), bounded. */
function textUnder(ix: DocumentIndex, node: number): string {
  let out = ''
  let visited = 0
  const stack = [node]
  while (stack.length > 0 && out.length < LABEL_TEXT_MAX && visited < LABEL_NODES_MAX) {
    const n = stack.pop() as number
    visited += 1
    if (ix.N.nodeType[n] === 3) out += ix.str(ix.N.nodeValue[n])
    const kids = ix.children[n]
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i])
  }
  return out.slice(0, LABEL_TEXT_MAX)
}

/** What a person reads as each field's name: its <label>s (for= and wrapping), aria-labelledby, its title. */
function labelWords(ix: DocumentIndex): (n: number) => string {
  const byId = new Map<string, number>()
  const labelsFor = new Map<string, number[]>()
  for (let n = 0; n < ix.count; n += 1) {
    if (ix.N.nodeType[n] !== 1) continue
    const attrs = ix.attrsOf(n)
    if (attrs.id && !byId.has(attrs.id)) byId.set(attrs.id, n)
    if (ix.name(n) === 'LABEL' && attrs.for) labelsFor.set(attrs.for, [...(labelsFor.get(attrs.for) ?? []), n])
  }
  return (n) => {
    const attrs = ix.attrsOf(n)
    const parts: string[] = [attrs.title ?? '']
    for (const label of (attrs.id ? labelsFor.get(attrs.id) : undefined) ?? []) parts.push(textUnder(ix, label))
    for (let p = ix.N.parentIndex[n], depth = 0; p >= 0 && depth < 64; p = ix.N.parentIndex[p], depth += 1) {
      if (ix.name(p) === 'LABEL') {
        parts.push(textUnder(ix, p))
        break
      }
    }
    for (const id of (attrs['aria-labelledby'] ?? '').split(/\s+/).slice(0, 8)) {
      const named = id ? byId.get(id) : undefined
      if (named !== undefined) parts.push(textUnder(ix, named))
    }
    return parts.join(' ')
  }
}

interface Field {
  readonly n: number
  readonly facts: FieldFacts
}

/** Is this field masked by CSS (`-webkit-text-security: disc|circle|square`, the bank PIN pattern)? */
function cssMasked(ix: DocumentIndex, n: number): boolean {
  const li = ix.layoutOf.get(n)
  if (li === undefined) return false
  const value = ix.str(ix.L.styles[li]?.[STYLE_INDEX['-webkit-text-security']])
  return value !== '' && value !== 'none'
}

function fieldsOf(ix: DocumentIndex, book: SecretBook): Field[] {
  const words = labelWords(ix)
  const out: Field[] = []
  for (let n = 0; n < ix.count; n += 1) {
    const name = ix.name(n)
    if (ix.N.nodeType[n] !== 1 || !FIELD_TAGS.has(name)) continue
    const attrs = ix.attrsOf(n)
    const tag = name.toLowerCase() as FieldFacts['tag']
    if (isPaymentField(tag, attrs) || PAYMENT_HINT.test(words(n))) book.markPayment()
    if (tag === 'select') continue
    const type = (attrs.type ?? '').toLowerCase()
    const value =
      tag === 'textarea' ? ix.str(ix.textValue.get(n) ?? -1) || ix.str(ix.inputValue.get(n) ?? -1) : ix.str(ix.inputValue.get(n) ?? -1) || (attrs.value ?? '')
    const keys = [attrs.name ? `${tag}|name|${attrs.name}` : '', attrs.id ? `${tag}|id|${attrs.id}` : ''].filter(Boolean)
    // A PIN or a CVV is often a text field masked by CSS alone: secret like any password.
    const secretNow = type === 'password' || type === 'hidden' || SECRET_AUTOCOMPLETE.test(attrs.autocomplete ?? '') || cssMasked(ix, n)
    out.push({ n, facts: { id: ix.N.backendNodeId[n], tag, keys, secretNow, visible: type !== 'hidden', value } })
  }
  return out
}

/** Every string index that holds a sensitive field's value, and what it becomes. */
function maskField(ix: DocumentIndex, field: Field, masked: Map<number, string>): void {
  const hidden = !field.facts.visible
  const mask = (index: number | undefined): void => {
    if (index === undefined || index < 0) return
    const text = ix.str(index)
    if (text === '') return
    masked.set(index, hidden ? '' : DOT.repeat(text.length))
  }
  mask(ix.inputValue.get(field.n))
  mask(ix.textValue.get(field.n))
  const list = ix.N.attributes[field.n] ?? []
  for (let k = 0; k + 1 < list.length; k += 2) if (ix.str(list[k]).toLowerCase() === 'value') mask(list[k + 1])
  for (const child of ix.children[field.n]) if (ix.N.nodeType[child] === 3) mask(ix.N.nodeValue[child])
}

/** The snapshot as it may be converted, or the seal. Never throws for a well-read snapshot. */
export function scrubSnapshot(snap: Snapshot, book: SecretBook): ScrubOutcome {
  // A string the list would clip, or a table too big to walk, is the picture: fail closed, never scrub half.
  if (!scrubWithinBounds(snap)) return { kind: 'sealed', reason: 'overflow' }
  const masked = new Map<number, string>()
  const indexes = snap.documents.map((_, i) => indexDocument(snap, i))
  const fields = indexes.map((ix) => fieldsOf(ix, book))
  if (book.payment) return { kind: 'sealed', reason: 'payment' }
  // Twice: a value seen in a later document can make an earlier field sensitive (a PIN moved between frames).
  for (let round = 0; round < 2; round += 1) {
    indexes.forEach((ix, i) => {
      for (const field of fields[i]) if (book.sensitive(field.facts)) maskField(ix, field, masked)
    })
  }
  if (book.over) return { kind: 'sealed', reason: 'overflow' }
  const echoes = book.hasEchoes()
  if (masked.size === 0 && !echoes) return { kind: 'ok', snap, masked: 0 }
  let changed = masked.size
  const strings = snap.strings.map((text, i) => {
    const own = masked.get(i)
    if (own !== undefined) return own
    if (!echoes) return text
    const out = book.scrubText(text)
    if (out !== text) changed += 1
    return out
  })
  return { kind: 'ok', snap: { ...snap, strings }, masked: changed }
}
