import type { RecorderEvent, RecorderNode } from '../../shared/replica-sanitize'

/**
 * WHICH RECORDED ID IS A FORM CONTROL, AND WHAT KIND (for replica-sanitize.ts).
 *
 * A typed value arrives as `{source: 5, id, text}`: whether `text` is a password
 * depends on the control that id names. The Mac knows that from the same stream
 * it sends: the snapshot's tree, controls added since, and attribute changes
 * (a field whose type becomes `password` later is a password from then on).
 * Only <input> and <textarea> are kept, with the two attributes that decide.
 *
 * Bounded: a document with more controls than REPLICA_CONTROLS_MAX is not
 * indexed further and `overflowed` says so. The session then shows the picture
 * instead, because an unindexed password field would leave unmasked.
 */

export const REPLICA_CONTROLS_MAX = 20_000

const INCREMENTAL = 3
const FULL_SNAPSHOT = 2
const MUTATION = 0

const isControl = (node: RecorderNode): boolean => {
  const tag = (node.tagName ?? '').toLowerCase()
  return tag === 'input' || tag === 'textarea'
}

const deciding = (attributes: RecorderNode['attributes']): Record<string, string | number | boolean | null> => {
  const out: Record<string, string | number | boolean | null> = {}
  if (attributes?.type !== undefined) out.type = attributes.type
  if (attributes?.autocomplete !== undefined) out.autocomplete = attributes.autocomplete
  return out
}

export class ReplicaControls {
  private nodes = new Map<number, RecorderNode>()
  private over = false

  get overflowed(): boolean {
    return this.over
  }

  reset(): void {
    this.nodes = new Map()
    this.over = false
  }

  readonly lookup = (id: number): RecorderNode | null => this.nodes.get(id) ?? null

  /** Learn from one recorded event, before it is sanitized. */
  update(event: RecorderEvent): void {
    const data = event.data as Record<string, unknown> | undefined
    if (typeof data !== 'object' || data === null) return
    if (event.type === FULL_SNAPSHOT) {
      this.reset()
      this.index(data.node as RecorderNode | undefined)
      return
    }
    if (event.type !== INCREMENTAL || data.source !== MUTATION) return
    for (const removed of Array.isArray(data.removes) ? (data.removes as { id?: unknown }[]) : []) {
      if (typeof removed?.id === 'number') this.nodes.delete(removed.id)
    }
    for (const added of Array.isArray(data.adds) ? (data.adds as { node?: RecorderNode }[]) : []) this.index(added?.node)
    for (const change of Array.isArray(data.attributes) ? (data.attributes as { id?: unknown; attributes?: Record<string, unknown> }[]) : []) {
      const known = typeof change?.id === 'number' ? this.nodes.get(change.id) : undefined
      if (!known || typeof change.attributes !== 'object' || change.attributes === null) continue
      const next = deciding({ ...known.attributes, ...(change.attributes as RecorderNode['attributes']) })
      this.nodes.set(change.id as number, { ...known, attributes: next })
    }
  }

  private index(root: RecorderNode | undefined): void {
    const stack: RecorderNode[] = root ? [root] : []
    while (stack.length > 0) {
      const node = stack.pop() as RecorderNode
      if (isControl(node) && typeof node.id === 'number') {
        if (this.nodes.size >= REPLICA_CONTROLS_MAX) {
          this.over = true
          return
        }
        this.nodes.set(node.id, { tagName: node.tagName, id: node.id, attributes: deciding(node.attributes) })
      }
      // One at a time: a node with a hundred thousand children must not become as many call arguments.
      if (Array.isArray(node.childNodes)) for (const child of node.childNodes) stack.push(child)
    }
  }
}
