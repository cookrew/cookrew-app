/**
 * WHAT A NODE OF THE PHONE'S COPY IS, AND ITS RECORDED ID.
 *
 * rrweb 2 marks nothing in the copied DOM (no data attribute, no `__sn`): the
 * Replayer keeps node -> recorded id in its mirror (`replayer.getMirror()`), a
 * WeakMap filled as it builds the snapshot and every node a change adds later.
 * That id is the Mac's id for the same node (the recorder's mirror), so it is
 * what an intent names. A node the mirror never saw is -1.
 *
 * The copy's nodes belong to another frame's realm, so nothing here uses
 * `instanceof HTMLElement`: only nodeType, localName and attributes.
 */
import { isSecretControl } from '../../../shared/replica-sanitize'

/** The part of rrweb's replay mirror this uses. */
export interface ReplicaMirror {
  getId(node: Node): number
  /** Recorded id -> the copy's node (rrweb's Mirror has it): where a tile is painted (replica-tiles.ts). */
  getNode?(id: number): Node | null
}

/** The part of a copied node this reads. */
export interface CopyNode {
  readonly nodeType: number
  readonly localName?: string
  readonly parentNode: CopyNode | null
  getAttribute?(name: string): string | null
  hasAttribute?(name: string): boolean
  readonly value?: string
  readonly readOnly?: boolean
  readonly disabled?: boolean
  readonly isContentEditable?: boolean
}

const ELEMENT = 1

const asNode = (node: CopyNode): Node => node as unknown as Node

/** The node's own recorded id, or null. */
export function ownId(node: CopyNode | null, mirror: ReplicaMirror): number | null {
  if (node === null) return null
  const id = mirror.getId(asNode(node))
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The smallest node at or above `node` that the recording knows: what the finger meant. */
export function recordedId(node: CopyNode | null, mirror: ReplicaMirror): number | null {
  for (let at = node; at !== null; at = at.parentNode) {
    const id = ownId(at, mirror)
    if (id !== null) return id
  }
  return null
}

const nameOf = (node: CopyNode | null): string => (node?.nodeType === ELEMENT ? (node.localName ?? '') : '')
const attr = (node: CopyNode, name: string): string => (node.getAttribute?.(name) ?? '').toLowerCase()

/** Input types that hold no typed text: a toggle, a button, a file. */
const TOGGLES = new Set(['checkbox', 'radio'])
const NO_TEXT = new Set(['button', 'submit', 'reset', 'image', 'file', 'hidden'])
/** Controls whose value the phone's own picker sets: a tap on them is not sent, the value is. */
const PICKED = new Set(['range', 'color', 'date', 'datetime-local', 'month', 'time', 'week', 'file'])

export type FieldKind = 'text' | 'select' | 'toggle' | 'none'

export function fieldKind(node: CopyNode | null): FieldKind {
  const name = nameOf(node)
  if (name === 'textarea') return 'text'
  if (name === 'select') return 'select'
  if (name !== 'input' || node === null) return 'none'
  const type = attr(node, 'type')
  if (TOGGLES.has(type)) return 'toggle'
  return NO_TEXT.has(type) ? 'none' : 'text'
}

/** Is the finger editing text here (so keys that move a caret are the phone's own)? */
export function editsText(node: CopyNode | null): boolean {
  if (node === null) return false
  if (node.isContentEditable === true) return true
  return fieldKind(node) === 'text' && node.readOnly !== true && node.disabled !== true
}

export const isTextArea = (node: CopyNode | null): boolean => nameOf(node) === 'textarea'
export const isSelect = (node: CopyNode | null): boolean => nameOf(node) === 'select'

/** The phone's own picker sets this control's value (a select, a range, a date…). */
export function pickedOnPhone(node: CopyNode | null): boolean {
  if (isSelect(node)) return true
  return nameOf(node) === 'input' && node !== null && PICKED.has(attr(node, 'type'))
}

/** A password, a one-time code, a card number: the copy holds only its mask (shared/replica-sanitize.ts). */
export function isSecretField(node: CopyNode | null): boolean {
  const name = nameOf(node)
  if (node === null || (name !== 'input' && name !== 'textarea')) return false
  return isSecretControl({ tagName: name, attributes: { type: attr(node, 'type'), autocomplete: attr(node, 'autocomplete') } })
}

const CONTROL_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'option'])
const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option'])

/** Something a tap is expected to do something to, at or above `node`. */
export function isControl(node: CopyNode | null): boolean {
  for (let at = node; at !== null; at = at.parentNode) {
    const name = nameOf(at)
    if (name === '') continue
    if (CONTROL_TAGS.has(name) || CONTROL_ROLES.has(attr(at, 'role'))) return true
  }
  return false
}

/**
 * Would the copy itself act on this click: follow a link, or submit a form?
 * The Mac does that to the real page; the copy must not try (its frame may not
 * navigate, and a sandboxed submit only logs a refusal).
 */
export function copyWouldAct(node: CopyNode | null): boolean {
  for (let at = node; at !== null; at = at.parentNode) {
    const name = nameOf(at)
    if ((name === 'a' || name === 'area') && at.hasAttribute?.('href') === true) return true
    if (name === 'button' && (attr(at, 'type') === 'submit' || attr(at, 'type') === '')) return true
    if (name === 'input' && (attr(at, 'type') === 'submit' || attr(at, 'type') === 'image')) return true
  }
  return false
}
