/**
 * WHAT MUST NOT LEAVE THE MAC INSIDE A PAGE REPLICA (design: docs/browser-native-view-design-2026-11-30.html).
 *
 * A replica carries what the page *looks like*, which is not the same as what the
 * page *knows*. Two kinds of value are replaced before a recorded event leaves the
 * Mac, because a phone screen is a screen a stranger beside you can read, and
 * because the phone keeps no key to any of it:
 *
 *   - password fields: never a value, only its length;
 *   - hidden inputs: never a value at all (a CSRF token, an id, a signature).
 *
 * One-time codes and payment fields are masked like passwords. This runs on the
 * recorder's own output on the Mac, so a replica is clean even if a future phone
 * build forgets to be careful. It is not a substitute for the sandbox the phone
 * draws it in, and it cannot make a page whose body is secret safe to show.
 */

export const SECRET_AUTOCOMPLETE = /^(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/i

export interface RecorderNode {
  readonly tagName?: string
  readonly attributes?: Record<string, string | number | boolean | null>
  readonly childNodes?: readonly RecorderNode[]
  readonly type?: number
  readonly id?: number
}

/** The attributes a recorded `<input>`/`<textarea>` should keep. */
export type MaskedValue = { readonly masked: true; readonly length: number } | { readonly masked: true; readonly length: null }

const attribute = (node: RecorderNode, name: string): string => {
  const value = node.attributes?.[name]
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
}

const isInput = (node: RecorderNode): boolean =>
  (node.tagName ?? '').toLowerCase() === 'input' || (node.tagName ?? '').toLowerCase() === 'textarea'

/** Is this control's value a secret (a password, a one-time code, a card number)? */
export const isSecretControl = (node: RecorderNode): boolean => {
  if (!isInput(node)) return false
  const type = attribute(node, 'type').toLowerCase()
  return type === 'password' || type === 'hidden' || SECRET_AUTOCOMPLETE.test(attribute(node, 'autocomplete'))
}

/**
 * The replacement for a secret control's value: a mask with its length (a form
 * shows dots of the right count), or nothing at all for a hidden input, whose
 * disclosure is the point of hiding it.
 */
export function maskFor(node: RecorderNode, value: string | null | undefined): MaskedValue | null {
  if (!isSecretControl(node)) return null
  if (attribute(node, 'type').toLowerCase() === 'hidden') return { masked: true, length: null }
  return { masked: true, length: typeof value === 'string' ? value.length : null }
}

export interface RecorderEvent {
  readonly type: number
  readonly data?: unknown
}

/** rrweb's incremental source for an input's value (5) and the two change sources we rewrite (0 DOM, 3 text). */
const INCREMENTAL_SOURCE_INPUT = 5
const INCREMENTAL_SOURCE_MUTATION = 0

/**
 * Rewrite one recorded event's secret values. Recorded events are plain JSON, so
 * this walks the shapes rrweb emits (a full snapshot's node tree, and the
 * incremental input/mutation batches) and replaces only values that belong to a
 * secret control. Everything else is returned as it came.
 */
export function sanitizeRecordedEvent(event: RecorderEvent, controls: (id: number) => RecorderNode | null): RecorderEvent {
  const data = event.data
  if (typeof data !== 'object' || data === null) return event
  if (event.type === 2 && 'node' in data) {
    return { ...event, data: { ...data, node: maskTree((data as { node: RecorderNode }).node) } }
  }
  if (event.type === 3) {
    const record = data as { source?: number; id?: number; text?: string; adds?: readonly { node: RecorderNode }[] }
    if (record.source === INCREMENTAL_SOURCE_INPUT && typeof record.id === 'number') {
      const control = controls(record.id)
      const masked = control === null ? null : maskFor(control, record.text)
      if (masked === null) return event
      // The phone draws this text into the field, so it is the mask itself — '•' × its
      // length, as an attribute carries it — never a JSON description of one.
      return { ...event, data: { ...record, text: masked.length === null ? '' : '•'.repeat(masked.length) } }
    }
    if (record.source === INCREMENTAL_SOURCE_MUTATION) {
      const changes = record as { adds?: readonly { node: RecorderNode }[]; attributes?: readonly AttributeChange[] }
      return {
        ...event,
        data: {
          ...record,
          ...(Array.isArray(changes.adds) ? { adds: changes.adds.map((add) => ({ ...add, node: maskTree(add.node) })) } : {}),
          ...(Array.isArray(changes.attributes) ? { attributes: changes.attributes.map((change) => maskAttributeChange(change, controls)) } : {})
        }
      }
    }
  }
  return event
}

interface AttributeChange {
  readonly id: number
  readonly attributes: Record<string, unknown>
}

/** A script writing `value` into a secret control's attribute: the same mask a typed value gets. */
const maskAttributeChange = (change: AttributeChange, controls: (id: number) => RecorderNode | null): AttributeChange => {
  const attributes = change.attributes
  if (typeof attributes !== 'object' || attributes === null || !('value' in attributes)) return change
  const control = controls(change.id)
  if (control === null || !isSecretControl(control)) return change
  const hidden = attribute(control, 'type').toLowerCase() === 'hidden'
  const value = attributes.value
  const masked = hidden || typeof value !== 'string' ? '' : '•'.repeat(value.length)
  return { ...change, attributes: { ...attributes, value: masked } }
}

/** A snapshot node and everything under it, with secret controls' values masked. */
export function maskTree(node: RecorderNode): RecorderNode {
  const own = isInput(node) && isSecretControl(node) ? maskAttributes(node) : node.attributes
  const children = Array.isArray(node.childNodes) ? node.childNodes.map(maskTree) : undefined
  return {
    ...node,
    ...(own === undefined ? {} : { attributes: own }),
    ...(children === undefined ? {} : { childNodes: children })
  }
}

const maskAttributes = (node: RecorderNode): Record<string, string | number | boolean | null> => {
  const attributes = { ...(node.attributes ?? {}) }
  const hidden = attribute(node, 'type').toLowerCase() === 'hidden'
  attributes.value = hidden ? '' : attributes.value === undefined ? '' : `${'•'.repeat(String(attributes.value).length)}`
  return attributes
}
