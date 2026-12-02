import type { RecorderNode } from '../../shared/replica-sanitize'

/**
 * ONCE SECRET, SECRET FOR THE DOCUMENT (review 2026-12-02: a "show password"
 * toggle, password -> text, sent the value in the clear: the sanitizer decided
 * by the field's type NOW).
 *
 * A form control that was ever secret in a document stays secret for that
 * document, whatever its attributes say later (type -> text, autocomplete
 * removed), across moves (rrweb keeps a moved node's id), removals (rrweb never
 * reuses an id within a document) and recovery snapshots of the same document.
 * Three ways, so one gap does not leak:
 *
 *   by id     the recorded id (stable for the life of the recorder's mirror);
 *   by key    the same tag with the same `name` or HTML `id`: a framework that
 *             re-renders the field as a new element (a new recorded id) is
 *             still that field;
 *   by value  the document's recent secret values (at least
 *             REPLICA_SECRET_VALUE_MIN characters) are blanked from every
 *             outgoing string (main/replica/replica-session.ts · scrub): an
 *             echo, a title, a nameless re-render. Kept in memory on the Mac
 *             only, never sent and never logged, and forgotten with the document.
 *
 * One of these per DOCUMENT, kept for the last REPLICA_DOCUMENTS_MAX documents a
 * card showed (replica-session.ts): switching tabs A -> B -> A, or a page coming
 * back from the back/forward cache, finds A's again. Ids are per RECORDER
 * INCARNATION as well (forgetIds): a recorder put back into the same document
 * numbers its nodes anew. The page keeps its own, stronger copy of all of this
 * and masks at the source (recorder-script.ts); this is the Mac's second line.
 */

/** Documents whose sensitivity a session keeps (the newest). */
export const REPLICA_DOCUMENTS_MAX = 16

/** Fields remembered as secret in one document; more is the picture (the index overflows). */
export const REPLICA_STICKY_MAX = 5000
/** Secret values held for the backstop, newest kept. */
export const REPLICA_SECRET_VALUES_MAX = 32
/** Shorter values are not blanked by value (a 3-letter word would blank unrelated text); id and key still hold. */
export const REPLICA_SECRET_VALUE_MIN = 6
/** Longer values are not held (a pasted document is not a password). */
const SECRET_VALUE_MAX = 1024

type Attrs = Record<string, string | number | boolean | null>

const FIELD_TAGS = new Set(['input', 'textarea', 'select'])

/** The keys a field is known by besides its recorded id: tag + name, tag + HTML id. */
function keysOf(node: RecorderNode): string[] {
  const tag = (node.tagName ?? '').toLowerCase()
  if (!FIELD_TAGS.has(tag)) return []
  const keys: string[] = []
  for (const name of ['name', 'id'] as const) {
    const value = node.attributes?.[name]
    if (typeof value === 'string' && value.trim() !== '') keys.push(`${tag}|${name}|${value}`)
  }
  return keys
}

export class StickySecrets {
  private byId = new Map<number, Attrs>()
  private byKey = new Map<string, Attrs>()
  private values: string[] = []
  private full = false
  /** A payment field was seen in this document: it is picture-only from then on (replica-session.ts). */
  payment = false

  get overflowed(): boolean {
    return this.full
  }

  /** A new document: nothing of the last one holds. */
  forget(): void {
    this.byId = new Map()
    this.byKey = new Map()
    this.values = []
    this.full = false
    this.payment = false
  }

  /**
   * A new recorder in the same document: its recorded ids start over, so what an
   * old id named means nothing now (it is never applied to whatever reuses it).
   * Keys and values are the document's and stay.
   */
  forgetIds(): void {
    this.byId = new Map()
  }

  /** Nothing secret was ever seen in this document. */
  isEmpty(): boolean {
    return this.byId.size === 0 && this.byKey.size === 0 && this.values.length === 0 && !this.payment
  }

  /** `node` (its deciding attributes) is secret now: remember it by id and by key. */
  note(id: number, node: RecorderNode): void {
    const attrs = { ...(node.attributes ?? {}) } as Attrs
    if (!this.byId.has(id) && this.byId.size >= REPLICA_STICKY_MAX) {
      this.full = true
      return
    }
    this.byId.set(id, attrs)
    for (const key of keysOf(node)) if (this.byKey.size < REPLICA_STICKY_MAX) this.byKey.set(key, attrs)
  }

  /** A field indexed now that is a remembered one under another id (re-rendered): it is secret too. */
  adopt(id: number, node: RecorderNode): void {
    if (this.byId.has(id)) return
    for (const key of keysOf(node)) {
      const attrs = this.byKey.get(key)
      if (attrs === undefined) continue
      if (this.byId.size >= REPLICA_STICKY_MAX) {
        this.full = true
        return
      }
      this.byId.set(id, attrs)
      return
    }
  }

  /** The attributes this field was secret with, or undefined when it never was. */
  stuck(id: number): Attrs | undefined {
    return this.byId.get(id)
  }

  /** A value a secret field held: blanked wherever it shows up later in this document. */
  noteValue(value: unknown): void {
    if (typeof value !== 'string' || value.length < REPLICA_SECRET_VALUE_MIN || value.length > SECRET_VALUE_MAX) return
    this.values = [...this.values.filter((one) => one !== value), value].slice(-REPLICA_SECRET_VALUES_MAX)
  }

  /** The values to blank, longest first (a longer one may contain a shorter one). */
  secrets(): readonly string[] {
    return [...this.values].sort((a, b) => b.length - a.length)
  }
}
