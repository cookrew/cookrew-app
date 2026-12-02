/**
 * WHAT MUST NOT LEAVE THE MAC INSIDE A PAGE REPLICA (design: docs/browser-native-view-design-2026-11-30.html).
 *
 * A replica carries what the page *looks like*, which is not the same as what the
 * page *knows*. Values are replaced before a recorded event leaves the Mac,
 * because a phone screen is a screen a stranger beside you can read, and
 * because the phone keeps no key to any of it:
 *
 *   - password fields, one-time codes and payment fields: never a value, only
 *     its length (a `<select>` of them: not even which option is chosen);
 *   - hidden inputs: never a value at all (a CSRF token, an id, a signature);
 *   - `<meta>`: only the few that lay the page out keep their content
 *     (META_CONTENT_KEPT); a `csrf-token`, an API key, a signed address do not.
 *
 * `autocomplete` is a LIST OF TOKENS (HTML: an optional `section-*`, an
 * optional `shipping`/`billing`, the field name, an optional `webauthn`), so a
 * field is secret when any token is one of SECRET_AUTOCOMPLETE's, wherever it
 * stands. This runs on the recorder's own output on the Mac, so a replica is
 * clean even if a future phone build forgets to be careful. It is not a
 * substitute for the sandbox the phone draws it in, it does not read text or
 * arbitrary `data-*` attributes, and it cannot make a page whose body is
 * secret safe to show.
 */

/** Any whitespace-separated token naming a secret field (the intents script reuses `.source` with the `i` flag). */
export const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z-]+)(?=\s|$)/i

/** A `cc-*` autocomplete token, anywhere in the list: a payment field. */
export const PAYMENT_AUTOCOMPLETE = /(?:^|\s)cc-[a-z-]+(?=\s|$)/i
/** What a payment field calls itself when it has no autocomplete: in its name, id, placeholder or label. */
export const PAYMENT_HINT = /card.?(num|no\b|number|code|exp|verif|security|cvc|cvv)|cc.?(num|number|exp|csc|cvc|cvv)|\bcvc\b|\bcvv\d?\b|\bcsc\b|\bcid\b|security.?code|cardnumber|creditcard|credit.?card/i

/**
 * A PAYMENT FIELD makes its whole document picture-only (review 2026-12-02: a
 * card echoed formatted, a 3-digit CVC, cannot be caught by any value search).
 * The page decides first, before anything crosses (main/replica/sensitive-
 * script.ts); the Mac decides again on whatever reaches it (replica-session.ts).
 */
export function isPaymentField(tagName: string | undefined, attributes: Record<string, unknown> | undefined): boolean {
  const tag = (tagName ?? '').toLowerCase()
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false
  const text = (name: string): string => (typeof attributes?.[name] === 'string' ? (attributes[name] as string) : '')
  if (PAYMENT_AUTOCOMPLETE.test(text('autocomplete'))) return true
  return PAYMENT_HINT.test(['name', 'id', 'placeholder', 'aria-label', 'data-stripe', 'data-card'].map(text).join(' '))
}

/** `<meta name>` values whose content is layout, not knowledge. */
const META_CONTENT_KEPT = new Set(['viewport', 'color-scheme', 'theme-color', 'supported-color-schemes'])

export interface RecorderNode {
  readonly tagName?: string
  readonly attributes?: Record<string, string | number | boolean | null>
  readonly childNodes?: readonly RecorderNode[]
  readonly type?: number
  readonly id?: number
  readonly textContent?: string
}

/** The attributes a recorded `<input>`/`<textarea>` should keep. */
export type MaskedValue = { readonly masked: true; readonly length: number } | { readonly masked: true; readonly length: null }

const attribute = (node: RecorderNode, name: string): string => {
  const value = node.attributes?.[name]
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
}

const tagOf = (node: RecorderNode): string => (node.tagName ?? '').toLowerCase()

/** A control whose value can be a secret: a text-ish input, a textarea, a select. */
const isControl = (node: RecorderNode): boolean => {
  const tag = tagOf(node)
  return tag === 'input' || tag === 'textarea' || tag === 'select'
}

const isHidden = (node: RecorderNode): boolean => tagOf(node) === 'input' && attribute(node, 'type').toLowerCase() === 'hidden'

/** Is this control's value a secret (a password, a hidden value, a one-time code, a payment field)? */
export const isSecretControl = (node: RecorderNode): boolean => {
  if (!isControl(node)) return false
  const type = attribute(node, 'type').toLowerCase()
  return type === 'password' || type === 'hidden' || SECRET_AUTOCOMPLETE.test(attribute(node, 'autocomplete'))
}

/** A meta whose content may travel: one that lays the page out, or a charset. */
const metaContentKept = (node: RecorderNode): boolean => META_CONTENT_KEPT.has(attribute(node, 'name').trim().toLowerCase()) && attribute(node, 'http-equiv') === ''

/**
 * The replacement for a secret control's value: a mask with its length (a form
 * shows dots of the right count), or nothing at all for a hidden input or a
 * select, whose disclosure is the point.
 */
export function maskFor(node: RecorderNode, value: string | null | undefined): MaskedValue | null {
  if (!isSecretControl(node)) return null
  if (isHidden(node) || tagOf(node) === 'select') return { masked: true, length: null }
  return { masked: true, length: typeof value === 'string' ? value.length : null }
}

const maskText = (node: RecorderNode, value: unknown): string => {
  const masked = maskFor(node, typeof value === 'string' ? value : String(value ?? ''))
  return masked === null || masked.length === null ? '' : '•'.repeat(masked.length)
}

export interface RecorderEvent {
  readonly type: number
  readonly data?: unknown
}

/** rrweb's incremental source for an input's value (5) and the DOM change source we rewrite (0). */
const INCREMENTAL_SOURCE_INPUT = 5
const INCREMENTAL_SOURCE_MUTATION = 0

/**
 * Rewrite one recorded event's secret values. Recorded events are plain JSON, so
 * this walks the shapes rrweb emits (a full snapshot's node tree, and the
 * incremental input/mutation batches) and replaces only values that belong to a
 * secret control or a meta. `controls` names the node an id stands for: for any
 * node inside a select, that select and the node's zone (InSelect,
 * main/replica/replica-controls.ts). `stuck` says what a snapshot's or an
 * added node's field was secret as, when it ever was in this document
 * (main/replica/replica-sticky.ts): it is masked as that, whatever it says now.
 */
export function sanitizeRecordedEvent(event: RecorderEvent, controls: (id: number) => RecorderNode | null, stuck?: Stuck): RecorderEvent {
  const data = event.data
  if (typeof data !== 'object' || data === null) return event
  if (event.type === 2 && 'node' in data) {
    return { ...event, data: { ...data, node: maskTree((data as { node: RecorderNode }).node, stuck) } }
  }
  if (event.type !== 3) return event
  const record = data as { source?: number; id?: number; text?: string }
  if (record.source === INCREMENTAL_SOURCE_INPUT && typeof record.id === 'number') {
    const control = controls(record.id)
    if (control === null || !isSecretControl(control)) return event
    // The phone draws this text into the field, so it is the mask itself — '•' × its
    // length, as an attribute carries it — never a JSON description of one.
    return { ...event, data: { ...record, text: maskText(control, record.text) } }
  }
  if (record.source !== INCREMENTAL_SOURCE_MUTATION) return event
  const changes = data as { adds?: readonly AddedNode[]; attributes?: readonly AttributeChange[]; texts?: readonly TextChange[] }
  return {
    ...event,
    data: {
      ...data,
      ...(Array.isArray(changes.adds) ? { adds: changes.adds.map((add) => ({ ...add, node: maskAdded(add, controls, stuck) })) } : {}),
      ...(Array.isArray(changes.attributes) ? { attributes: changes.attributes.map((change) => maskAttributeChange(change, controls)) } : {}),
      ...(Array.isArray(changes.texts) ? { texts: changes.texts.map((change) => maskTextChange(change, controls)) } : {})
    }
  }
}

interface AttributeChange {
  readonly id: number
  readonly attributes: Record<string, unknown>
}

interface TextChange {
  readonly id: number
  readonly value: unknown
}

interface AddedNode {
  readonly parentId?: number
  readonly node: RecorderNode
}

/**
 * WHERE A NODE STANDS INSIDE A <select> (customizable selects included):
 *
 *   option  an <option> and its content: the list of choices, which may show;
 *   shown   <selectedcontent> and everything under it: the browser's copy of
 *           the chosen option. Of a secret select: no text, and only class,
 *           style and part on its elements;
 *   frame   anything else (the select's button, a wrapper <div>, a legend):
 *           of a secret select, its text is blanked too, since a page may
 *           write the choice there itself.
 *
 * Everywhere inside a secret select `selected` is dropped, whatever wraps the option.
 */
export type SelectZone = 'frame' | 'option' | 'shown'

/** The zone of a node with tag `tag` whose parent stands in `parent` ('frame' for the select's own children). */
export const zoneWithin = (parent: SelectZone, tag: string): SelectZone =>
  parent === 'shown' || tag === 'selectedcontent' ? 'shown' : parent === 'option' || tag === 'option' ? 'option' : 'frame'

/** What the controls index answers for a node inside a select: that select, the node's zone in it, and the node's own tag. */
export interface InSelect extends RecorderNode {
  readonly zone: SelectZone
  readonly ownTag?: string
}

const zoneOf = (node: RecorderNode): SelectZone | null => {
  const zone = (node as Partial<InSelect>).zone
  return zone === 'frame' || zone === 'option' || zone === 'shown' ? zone : null
}

/**
 * ATTRIBUTES OF A SECRET SELECT, ALLOWLISTED. Its choice also shows in
 * attributes: `selected`, `aria-selected`, `aria-activedescendant`, a
 * `data-state`, a button's `aria-label`, a class like `isSelected`, a roving
 * `tabindex` (0 on the chosen option, -1 on the rest), an inline style on the
 * chosen one. So:
 *
 *   the select and its frame   what lays them out (LAYOUT); a class token naming
 *                              a selection state is dropped;
 *   an option                  only value, label and disabled: what it is and
 *                              whether it can be picked (the phone picks by value);
 *   inside an option           only a picture's source, alt and size; text stays;
 *   the shown copy             nothing at all (a brand class, a colour or a
 *                              picture there names the choice).
 *
 * The options' per-item look (their classes and styles) is lost on purpose: in
 * the copy every option looks alike, and a decoration the page showed on one
 * option only is shown on none or all. rrweb's own `rr_*` stays, except in the
 * shown copy.
 */
const LAYOUT = ['class', 'style', 'part', 'id', 'role', 'hidden', 'dir', 'lang', 'tabindex', 'disabled']
const SELECT_KEPT = new Set([...LAYOUT, 'autocomplete', 'name', 'multiple', 'size', 'required', 'form', 'value'])
const FRAME_KEPT = new Set([...LAYOUT, 'label', 'type'])
const OPTION_KEPT = new Set(['value', 'label', 'disabled'])
const PICTURE_KEPT = new Set(['src', 'srcset', 'sizes', 'alt', 'width', 'height'])
const PICTURE_TAGS = new Set(['img', 'source', 'picture'])
const NOTHING_KEPT = new Set<string>()
/** A class token naming a selection state, in any spelling (`selected`, `is-active`, `isChosen`, `optionCurrent`, …). */
const SELECTION_CLASS = /selected|active|current|checked|chosen|highlight/i

/** The mark on the copy's own "no choice" option (REPLICA_NO_CHOICE = the attribute). */
export const REPLICA_NO_CHOICE = 'data-cookrew-no-choice'

const without = (attributes: Record<string, unknown>, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(attributes).filter(([name]) => !names.includes(name)))

/** rrweb's own bookkeeping (`rr_width`, `rr_scrollTop`, …) stays: the replay needs it, and it names no choice. */
const keptBy = (kept: ReadonlySet<string>) => (name: string) => kept.has(name) || name.startsWith('rr_')

const unselectedClass = (value: unknown): unknown =>
  typeof value === 'string' ? value.split(/\s+/).filter((token) => token !== '' && !SELECTION_CLASS.test(token)).join(' ') : value

/** Which attributes a node of a secret select keeps: the select itself (`zone` null), or a node with `tag` in `zone`. */
function keeperFor(zone: SelectZone | null, tag: string): (name: string) => boolean {
  if (zone === null) return keptBy(SELECT_KEPT)
  if (zone === 'shown') return (name) => NOTHING_KEPT.has(name)
  if (zone === 'frame') return keptBy(FRAME_KEPT)
  return keptBy(tag === 'option' ? OPTION_KEPT : PICTURE_TAGS.has(tag) ? PICTURE_KEPT : NOTHING_KEPT)
}

/** One attribute set of a node of a secret select: the select itself (`zone` null) or a node with `tag` in `zone`. */
function inSelectAttributes(attributes: Record<string, unknown>, zone: SelectZone | null, tag = ''): Record<string, unknown> {
  const keep = keeperFor(zone, tag)
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(attributes)) if (keep(name)) out[name] = name === 'class' ? unselectedClass(value) : value
  return out
}

/**
 * The copy's "no choice": a hidden, disabled, selected, empty option. Without it
 * the phone's browser shows the FIRST option as chosen (measured in real Chrome:
 * a classic select and a customizable one's <selectedcontent> both did), which
 * is a wrong answer drawn as a right one. Its id is the select's, negated: no
 * recorded node has a negative id, and the recorder never names it.
 */
const noChoice = (select: RecorderNode): RecorderNode => ({
  type: 2,
  tagName: 'option',
  attributes: { value: '', selected: true, disabled: true, hidden: true, [REPLICA_NO_CHOICE]: '1' },
  childNodes: [],
  ...(typeof select.id === 'number' ? { id: -select.id } : {})
})

/** A customizable select's button must stay its first child: the placeholder goes right after it. */
const withNoChoice = (select: RecorderNode, children: readonly RecorderNode[]): RecorderNode[] => {
  const first = children.findIndex((child) => child.type === 2 || typeof child.tagName === 'string')
  const at = first >= 0 && tagOf(children[first] as RecorderNode) === 'button' ? first + 1 : 0
  return [...children.slice(0, at), noChoice(select), ...children.slice(at)]
}

/** A subtree standing in `zone` of a secret select: no choice in it, no text outside the options. */
function maskInSelect(node: RecorderNode, zone: SelectZone): RecorderNode {
  const attributes = node.attributes === undefined ? undefined : (inSelectAttributes(node.attributes, zone, tagOf(node)) as RecorderNode['attributes'])
  const children = Array.isArray(node.childNodes) ? node.childNodes.map((child) => maskInSelect(child, zoneWithin(zone, tagOf(child)))) : undefined
  return {
    ...node,
    ...(attributes === undefined ? {} : { attributes }),
    ...(typeof node.textContent === 'string' && zone !== 'option' ? { textContent: '' } : {}),
    ...(children === undefined ? {} : { childNodes: children })
  }
}

/** The secret select `control` names, with the zone the node is in; null when it is not inside one. */
const secretZone = (control: RecorderNode | null): SelectZone | null => {
  const zone = control === null ? null : zoneOf(control)
  return zone !== null && isSecretControl(control as RecorderNode) ? zone : null
}

/** An added subtree, masked; inside a secret select, by the zone it stands in. */
const maskAdded = (add: AddedNode, controls: (id: number) => RecorderNode | null, stuck?: Stuck): RecorderNode => {
  const node = add.node
  const own = typeof node?.id === 'number' ? controls(node.id) : null
  const zone = secretZone(own)
  if (zone !== null) return maskInSelect(node, zone)
  if (own === null && typeof add.parentId === 'number') {
    // Not indexed (no id, or the index is full): its parent says where it stands.
    const parent = controls(add.parentId)
    const parentZone = parent !== null && tagOf(parent) === 'select' && zoneOf(parent) === null && isSecretControl(parent) ? 'frame' : secretZone(parent)
    if (parentZone !== null) return maskInSelect(node, zoneWithin(parentZone, tagOf(node)))
  }
  return maskTree(node, stuck)
}

/** A text node's new value: blank inside a secret select's frame or its shown choice. */
const maskTextChange = (change: TextChange, controls: (id: number) => RecorderNode | null): TextChange => {
  const zone = typeof change?.id === 'number' ? secretZone(controls(change.id)) : null
  return zone === null || zone === 'option' ? change : { ...change, value: '' }
}

/** A script writing a secret control's value, choosing a secret option, or rewriting a meta: masked as the snapshot is. */
const maskAttributeChange = (change: AttributeChange, controls: (id: number) => RecorderNode | null): AttributeChange => {
  const attributes = change.attributes
  if (typeof attributes !== 'object' || attributes === null) return change
  const control = controls(change.id)
  if (control === null) return change
  if (zoneOf(control) !== null) {
    const zone = secretZone(control)
    // The node's own tag, as the index keeps it; unknown means the strictest (nothing but rr_*) for an option zone.
    const ownTag = (control as InSelect).ownTag ?? ''
    return zone === null ? change : { ...change, attributes: inSelectAttributes(attributes, zone, ownTag.toLowerCase()) }
  }
  if (tagOf(control) === 'meta') return 'content' in attributes && !metaContentKept(control) ? { ...change, attributes: without(attributes, ['content']) } : change
  if (tagOf(control) === 'select' && isSecretControl(control)) {
    const kept = inSelectAttributes(attributes, null)
    return { ...change, attributes: 'value' in kept ? { ...kept, value: '' } : kept }
  }
  if (!isSecretControl(control)) return change
  // A field that was secret stays one on the copy too: a script turning it to text (a "show password") or
  // dropping its autocomplete changes nothing there, so the phone keeps treating it as a mask.
  const kept = { ...attributes }
  if ('value' in attributes) kept.value = maskText(control, attributes.value)
  for (const name of SECRET_DECIDING) if (name in attributes && control.attributes?.[name] !== undefined) kept[name] = control.attributes[name]
  return { ...change, attributes: kept }
}

/** What says a field is secret: kept as the field was secret, on the copy, whatever the page sets later. */
const SECRET_DECIDING = ['type', 'autocomplete'] as const

/** The attributes a field was ever secret with in this document (main/replica/replica-sticky.ts), or null. */
export type Stuck = (node: RecorderNode) => RecorderNode['attributes'] | null

/** `node` as it is masked: with what made it secret back on, when it ever was in this document. */
function asStuck(node: RecorderNode, stuck?: Stuck): RecorderNode {
  const was = stuck?.(node)
  if (!was) return node
  const back: Record<string, string | number | boolean | null> = {}
  for (const name of SECRET_DECIDING) if (was[name] !== undefined && was[name] !== null) back[name] = was[name]
  return { ...node, attributes: { ...(node.attributes ?? {}), ...back } }
}

/**
 * A snapshot node and everything under it, with secret controls' values masked
 * (and any field ever secret in this document, `stuck`), a secret select's
 * choice hidden (SelectZone), and metas' content dropped.
 */
export function maskTree(original: RecorderNode, stuck?: Stuck): RecorderNode {
  const node = asStuck(original, stuck)
  const secret = isSecretControl(node)
  const tag = tagOf(node)
  if (secret && tag === 'select') {
    const children = (node.childNodes ?? []).map((child) => maskInSelect(child, zoneWithin('frame', tagOf(child))))
    return { ...node, attributes: inSelectAttributes(maskAttributes(node), null) as RecorderNode['attributes'], childNodes: withNoChoice(node, children) }
  }
  const own = secret ? maskAttributes(node) : tag === 'meta' ? maskMeta(node) : node.attributes
  const children = Array.isArray(node.childNodes)
    ? node.childNodes.map((child) => (secret && tag === 'textarea' ? maskTextChild(node, child) : maskTree(child, stuck)))
    : undefined
  return {
    ...node,
    ...(own === undefined ? {} : { attributes: own }),
    ...(children === undefined ? {} : { childNodes: children })
  }
}

const maskAttributes = (node: RecorderNode): Record<string, string | number | boolean | null> => ({
  ...(node.attributes ?? {}),
  value: node.attributes?.value === undefined ? '' : maskText(node, node.attributes.value)
})

const maskMeta = (node: RecorderNode): RecorderNode['attributes'] =>
  node.attributes === undefined || metaContentKept(node) ? node.attributes : (without(node.attributes, ['content']) as RecorderNode['attributes'])

/**
 * THE BACKSTOP: `secrets` (a document's secret values, main/replica/replica-sticky.ts)
 * replaced by their mask in every STRING of `value`, never in a key, a number
 * or the JSON's own text, so the structure cannot break. Longest first.
 */
export function scrubSecrets<T>(value: T, secrets: readonly string[]): T {
  if (secrets.length === 0) return value
  const scrub = (inner: unknown): unknown => {
    if (typeof inner === 'string') {
      let out = inner
      for (const secret of secrets) if (out.includes(secret)) out = out.split(secret).join('•'.repeat(secret.length))
      return out
    }
    if (Array.isArray(inner)) return inner.map(scrub)
    if (typeof inner !== 'object' || inner === null) return inner
    return Object.fromEntries(Object.entries(inner).map(([key, one]) => [key, scrub(one)]))
  }
  return scrub(value) as T
}

/** A secret textarea's own text, as its value is: a mask of its length. */
const maskTextChild = (owner: RecorderNode, child: RecorderNode): RecorderNode =>
  typeof child.textContent === 'string' ? { ...child, textContent: maskText(owner, child.textContent) } : maskTree(child)
