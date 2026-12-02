import { isPaymentField, isSecretControl, zoneWithin, type InSelect, type RecorderEvent, type RecorderNode, type SelectZone } from '../../shared/replica-sanitize'
import { StickySecrets } from './replica-sticky'

/**
 * WHICH RECORDED ID IS A FORM CONTROL OR A META, AND WHAT KIND (for replica-sanitize.ts).
 *
 * A typed value arrives as `{source: 5, id, text}`: whether `text` is a password
 * depends on the control that id names. The Mac knows that from the same stream
 * it sends: the snapshot's tree, nodes added since, and attribute changes (a
 * field whose type becomes `password` later is a password from then on). Kept:
 * <input>, <textarea>, <select> and <meta>, with only the attributes that
 * decide (type, autocomplete; name and http-equiv for a meta).
 *
 * EVERY NODE INSIDE A <select> (any wrapper, a text node, a customizable
 * select's button and <selectedcontent>) is answered with that select and its
 * zone in it (replica-sanitize.ts · SelectZone), because a customizable select
 * shows its choice in all of those: text mutations, children replaced under
 * <selectedcontent>, `selected` set on an option inside a <div>. Adds are
 * placed under their parent even when rrweb lists a child before the parent it
 * added in the same batch; a removed node is forgotten with everything under it.
 *
 * Bounded: past REPLICA_CONTROLS_MAX entries nothing more is indexed and
 * `overflowed` says so. The session then shows the picture instead, because an
 * unindexed password field or select would leave unmasked.
 */

export const REPLICA_CONTROLS_MAX = 20_000

const INCREMENTAL = 3
const FULL_SNAPSHOT = 2
const MUTATION = 0

const KEPT_TAGS = new Set(['input', 'textarea', 'select', 'meta'])
const FIELD_TAGS = new Set(['input', 'textarea', 'select'])
const INPUT = 5
/** `id` here is the HTML id (a field's key for stickiness, replica-sticky.ts), not the recorded one. */
const DECIDING = ['type', 'autocomplete', 'name', 'http-equiv', 'id', 'placeholder', 'aria-label', 'data-stripe', 'data-card'] as const

const tagOf = (node: RecorderNode): string => (node.tagName ?? '').toLowerCase()

const deciding = (attributes: RecorderNode['attributes']): Record<string, string | number | boolean | null> => {
  const out: Record<string, string | number | boolean | null> = {}
  for (const name of DECIDING) if (attributes?.[name] !== undefined) out[name] = attributes[name] as string | number | boolean | null
  return out
}

/** A node inside a select: which select, its zone there, and the node it hangs under. */
interface Owner {
  readonly select: number
  readonly zone: SelectZone
  readonly parent: number
  /** The node's own tag ('' for text): an attribute change does not say it, and an option keeps more than a span. */
  readonly tag: string
}

/** Where the children being indexed hang: inside which select, under which node, in which zone. */
interface Place {
  readonly select: number
  readonly parent: number
  readonly parentZone: SelectZone
}

interface Added {
  readonly parentId?: unknown
  readonly node?: RecorderNode
}

export class ReplicaControls {
  private nodes = new Map<number, RecorderNode>()
  private owners = new Map<number, Owner>()
  /** The indexed children of a select or of a node inside one, so a removal forgets the whole subtree. */
  private kids = new Map<number, Set<number>>()
  private over = false
  private secretSince = false
  /**
   * What was ever secret in the document on screen (replica-sticky.ts): kept
   * across snapshots; the session hands in each document's own (useDocument).
   */
  private sticky = new StickySecrets()

  get overflowed(): boolean {
    return this.over || this.sticky.overflowed
  }

  /** A payment field was seen in the document on screen: it is picture-only. */
  get paymentSeen(): boolean {
    return this.sticky.payment
  }

  /** The document on screen is this one: its sensitivity is `sticky` (the session keeps one per document). */
  useDocument(sticky: StickySecrets): void {
    this.sticky = sticky
    this.reset()
  }

  /** The document's secret values, for the backstop (never sent, never logged). */
  secretValues(): readonly string[] {
    return this.sticky.secrets()
  }

  /** For a snapshot or an added node: the attributes it was secret with, when it ever was. */
  readonly stuck = (node: RecorderNode): RecorderNode['attributes'] | null =>
    typeof node.id === 'number' ? (this.sticky.stuck(node.id) ?? null) : null

  /**
   * A masked field whose value a person sees and may find echoed: not a hidden
   * field (its token or "false" is no password, and must neither take a place in
   * the backstop nor blank the page's own words) and not a select.
   */
  private echoable(id: number): boolean {
    const control = this.lookup(id)
    if (control === null || 'zone' in control || !isSecretControl(control)) return false
    return tagOf(control) !== 'select' && String(control.attributes?.type ?? '').toLowerCase() !== 'hidden'
  }

  /** Is this id's field masked now (secret, or ever secret in this document)? */
  readonly masked = (id: number): boolean => {
    const control = this.lookup(id)
    return control !== null && !('zone' in control) && isSecretControl(control)
  }

  /** Entries held now (for the bound, and for tests). */
  get size(): number {
    return this.nodes.size + this.owners.size
  }

  reset(): void {
    this.nodes = new Map()
    this.owners = new Map()
    this.kids = new Map()
    this.over = false
    this.secretSince = false
  }

  /** The control or meta an id names; for a node inside a select, that select with the node's zone. */
  readonly lookup = (id: number): RecorderNode | InSelect | null => {
    const own = this.nodes.get(id)
    // Ever secret in this document: decided by what it was secret as, whatever it says now.
    const stuck = this.sticky.stuck(id)
    if (own && stuck) return { ...own, attributes: { ...own.attributes, ...stuck } }
    if (own) return own
    const owner = this.owners.get(id)
    const select = owner === undefined ? undefined : this.nodes.get(owner.select)
    return owner === undefined || select === undefined ? null : { ...select, zone: owner.zone, ownTag: owner.tag }
  }

  /** Learn from one recorded event, before it is sanitized. */
  update(event: RecorderEvent): void {
    const data = event.data as Record<string, unknown> | undefined
    if (typeof data !== 'object' || data === null) return
    if (event.type === FULL_SNAPSHOT) {
      this.reset()
      this.index(data.node as RecorderNode | undefined, null)
      return
    }
    if (event.type !== INCREMENTAL) return
    // Typed into a masked field: the value is a secret of this document (the backstop's).
    if (data.source === INPUT && typeof data.id === 'number') {
      if (this.echoable(data.id)) this.sticky.noteValue(data.text)
      return
    }
    if (data.source !== MUTATION) return
    for (const removed of Array.isArray(data.removes) ? (data.removes as { id?: unknown }[]) : []) {
      if (typeof removed?.id === 'number') this.forget(removed.id)
    }
    this.place(Array.isArray(data.adds) ? (data.adds as Added[]) : [])
    for (const change of Array.isArray(data.attributes) ? (data.attributes as { id?: unknown; attributes?: Record<string, unknown> }[]) : []) {
      const known = typeof change?.id === 'number' ? this.nodes.get(change.id) : undefined
      if (!known || typeof change.attributes !== 'object' || change.attributes === null) continue
      const id = change.id as number
      const was = this.masked(id)
      const next = { ...known, attributes: deciding({ ...known.attributes, ...(change.attributes as RecorderNode['attributes']) }) }
      this.nodes.set(id, next)
      if (isPaymentField(next.tagName, next.attributes)) this.sticky.payment = true
      if (FIELD_TAGS.has(tagOf(next)) && isSecretControl(next)) this.sticky.note(id, next)
      const now = this.masked(id)
      if (now && this.echoable(id) && 'value' in change.attributes) this.sticky.noteValue(change.attributes.value)
      if (!was && now) this.secretSince = true
    }
  }

  /** A field just indexed: remembered if secret now, adopted if it is a remembered one re-rendered; its value noted. */
  private learnField(id: number, kept: RecorderNode, raw: RecorderNode): void {
    if (!FIELD_TAGS.has(tagOf(kept))) return
    // Judged on the field as recorded, every attribute: a payment field makes the document picture-only.
    if (isPaymentField(raw.tagName, raw.attributes as Record<string, unknown> | undefined)) this.sticky.payment = true
    this.sticky.adopt(id, kept)
    if (isSecretControl(kept)) this.sticky.note(id, kept)
    if (this.echoable(id)) this.sticky.noteValue(raw.attributes?.value)
  }

  /**
   * True once after a control became secret through an attribute change: what
   * the phone already holds of it (an option drawn as chosen, a value) was sent
   * in the clear, and only a new snapshot draws it masked (replica-session.ts).
   */
  takeBecameSecret(): boolean {
    const was = this.secretSince
    this.secretSince = false
    return was
  }

  /**
   * Index a batch of adds, each after the parent it hangs under when that
   * parent is in the same batch, in O(adds): adds whose parent is not in the
   * batch go first, in their order; each placed node then releases the adds
   * waiting on it, in theirs. A node added twice is placed twice (the last
   * placement stands), releasing its children after the first. Adds left over
   * form a cycle (never from rrweb) and are placed in their order, under
   * whatever their parent is by then. A batch larger than the index could ever
   * hold is not looked at: the index overflows and the gen becomes the picture.
   */
  private place(adds: readonly Added[]): void {
    if (adds.length > REPLICA_CONTROLS_MAX) {
      this.over = true
      return
    }
    const entries: { readonly parent: number | null; readonly node: RecorderNode }[] = []
    for (const add of adds) {
      if (typeof add?.node === 'object' && add.node !== null) entries.push({ parent: typeof add.parentId === 'number' ? add.parentId : null, node: add.node })
    }
    const incoming = new Set<number>()
    for (const entry of entries) if (typeof entry.node.id === 'number') incoming.add(entry.node.id)
    const waitingOn = new Map<number, number[]>()
    const queue: number[] = []
    entries.forEach((entry, at) => {
      const parent = entry.parent
      if (parent !== null && parent !== entry.node.id && incoming.has(parent)) {
        const list = waitingOn.get(parent)
        if (list) list.push(at)
        else waitingOn.set(parent, [at])
      } else queue.push(at)
    })
    const done = new Uint8Array(entries.length)
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head] as number
      const entry = entries[at] as (typeof entries)[number]
      done[at] = 1
      this.index(entry.node, entry.parent === null ? null : this.placeUnder(entry.parent))
      const released = typeof entry.node.id === 'number' ? waitingOn.get(entry.node.id) : undefined
      if (released === undefined) continue
      waitingOn.delete(entry.node.id as number)
      for (const next of released) queue.push(next)
    }
    entries.forEach((entry, at) => {
      if (done[at] === 0) this.index(entry.node, entry.parent === null ? null : this.placeUnder(entry.parent))
    })
  }

  /** Where a child of `parent` hangs: inside a select, or nowhere that matters. */
  private placeUnder(parent: number): Place | null {
    const node = this.nodes.get(parent)
    if (node && tagOf(node) === 'select') return { select: parent, parent, parentZone: 'frame' }
    const owner = this.owners.get(parent)
    return owner === undefined ? null : { select: owner.select, parent, parentZone: owner.zone }
  }

  /** Forget `id` and everything indexed under it. */
  private forget(id: number): void {
    const stack = [id]
    while (stack.length > 0) {
      const one = stack.pop() as number
      this.nodes.delete(one)
      this.unhang(one)
      for (const kid of this.kids.get(one) ?? []) stack.push(kid)
      this.kids.delete(one)
    }
  }

  /** Take `id` off the parent it was indexed under (it moved, or it is gone). */
  private unhang(id: number): void {
    const owner = this.owners.get(id)
    if (owner === undefined) return
    this.owners.delete(id)
    this.kids.get(owner.parent)?.delete(id)
  }

  private full(): boolean {
    if (this.size < REPLICA_CONTROLS_MAX) return false
    this.over = true
    return true
  }

  private index(root: RecorderNode | undefined, place: Place | null): void {
    const stack: { node: RecorderNode; place: Place | null }[] = root ? [{ node: root, place }] : []
    while (stack.length > 0) {
      const { node, place: at } = stack.pop() as { node: RecorderNode; place: Place | null }
      const tag = tagOf(node)
      const id = node.id
      const zone = at === null ? null : zoneWithin(at.parentZone, tag)
      if (typeof id === 'number' && (KEPT_TAGS.has(tag) || at !== null)) {
        if (this.full()) return
        if (KEPT_TAGS.has(tag)) {
          const kept: RecorderNode = { tagName: node.tagName, id, attributes: deciding(node.attributes) }
          this.nodes.set(id, kept)
          this.learnField(id, kept, node)
        }
        if (at !== null && zone !== null) {
          this.unhang(id)
          this.owners.set(id, { select: at.select, zone, parent: at.parent, tag })
          this.kids.set(at.parent, (this.kids.get(at.parent) ?? new Set()).add(id))
        }
      }
      // Moved out of a select: it stands nowhere special any more.
      if (typeof id === 'number' && at === null) this.unhang(id)
      const below: Place | null =
        tag === 'select' && typeof id === 'number'
          ? { select: id, parent: id, parentZone: 'frame' }
          : at !== null && zone !== null
            ? { select: at.select, parent: typeof id === 'number' ? id : at.parent, parentZone: zone }
            : null
      // One at a time: a node with a hundred thousand children must not become as many call arguments.
      if (Array.isArray(node.childNodes)) for (const child of node.childNodes) stack.push({ node: child, place: below })
    }
  }
}
