/**
 * WHAT THE FINGER DID ON THE PHONE'S COPY, AS rintent FOR THE MAC (shared/replica-wire.ts).
 *
 * The copy runs no script (replica-host-doc.ts: sandbox without allow-scripts),
 * so nothing inside it can listen. The console's own code can: the copy is
 * same-origin, and a listener added from here runs in the console's realm.
 * The listeners go on the copy's document in the capture phase, once rrweb has
 * rebuilt it (a rebuild reopens the document and drops listeners: attach is
 * called again for each new copy). The phone's own browser does the work it is
 * good at (the caret, the keyboard, a select's picker, a checkbox's tick) and
 * the Mac is told what it amounts to, naming the recorded node (replica-node.ts):
 *
 *   tap     the first click of a press (pointerdown first: a click a key or a
 *           label made is not a finger), on the smallest recorded node under
 *           it; not on a control whose value the phone's own picker sets. The
 *           copy does not follow a link or submit a form itself.
 *   focus   a node taking the focus.
 *   input   a text field's whole value, coalesced per field (replica-typing.ts);
 *           an input method's half-made word waits for compositionend.
 *   select  a select's chosen value.
 *   key     an allowed key (REPLICA_KEYS), unless it only edits the phone's own
 *           text (arrows, Backspace… in a field; Enter in a textarea) or moves
 *           a select's choice (that goes as the choice). No shortcut is sent.
 *
 * Held typing is sent before a tap, a key, a choice or a focus, so the Mac
 * types the final value before acting on it. Action ids rise by one for each
 * intent, for the life of the run: the Mac's viewer remembers recent ids per
 * line, not per gen, so they never restart.
 *
 * NO ECHO. rrweb applies the Mac's value changes by setting `.value`, which
 * fires no event in the copy, so nothing the Mac does arrives as an input
 * event here. What does arrive is the Mac's Input change for the field, which
 * is noted as what both ends hold: leaving the field, or choosing the option
 * the Mac chose, sends nothing. A field the finger is typing in keeps its own
 * value: an echo of something it sent (or any value at all for a secret
 * field, which comes back masked) is dropped before rrweb draws it; a value
 * the Mac made on its own (a site that formats a number) is drawn.
 *
 * A secret field's copy holds a mask, never the value: when it takes the
 * focus the mask is cleared so the finger types the whole value, and put back
 * if the field is left untouched.
 */
import { REPLICA_VALUE_MAX, isReplicaKey, type ReplicaIntent, type ReplicaKey } from '../../../shared/replica-wire'
import { createActingWatch, type ReplicaHint } from './replica-acting'
import type { RecordedEvent } from './replica-apply'
import {
  copyWouldAct,
  editsText,
  fieldKind,
  isControl,
  isSecretField,
  isSelect,
  isTextArea,
  ownId,
  pickedOnPhone,
  recordedId,
  type CopyNode,
  type ReplicaMirror
} from './replica-node'
import type { TileGesture } from './replica-tile-touch'
import { createTypingPump, type TypingPump } from './replica-typing'

export interface CaptureTiming {
  now(): number
  later(run: () => void, ms: number): unknown
  cancelLater(handle: unknown): void
}

export interface IntentCaptureOptions {
  /** The gen of the copy on screen; null sends nothing. */
  readonly gen: () => number | null
  readonly send: (intent: ReplicaIntent) => void
  readonly timing: CaptureTiming
  readonly onHint?: (hint: ReplicaHint | null) => void
}

export interface IntentCapture {
  /** A new copy is drawn: its document gets the listeners, the last copy's go, and so does its held typing. */
  attach(doc: Document, mirror: ReplicaMirror): void
  /** The Mac's events about to be drawn: noted, and a typed-in field's own echoes taken out. */
  remote(events: readonly RecordedEvent[]): readonly RecordedEvent[]
  /**
   * The finger on a tile (replica-tile-touch.ts): sent with the next action id,
   * after any held typing, like every other intent. False when no copy is on screen.
   */
  point(gesture: TileGesture): boolean
  dispose(): void
}

const EDIT_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])
const PICK_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])
/** What a keyboard sends for a key an input method is still deciding. */
const IME_KEY_CODE = 229

/** Is this key the phone's own business at `node`: it edits the text there, or moves a select's choice? */
export function keyStaysOnPhone(key: ReplicaKey, node: CopyNode | null): boolean {
  if (key === 'Enter') return isTextArea(node) || node?.isContentEditable === true
  if (editsText(node)) return EDIT_KEYS.has(key)
  return isSelect(node) && PICK_KEYS.has(key)
}

const INCREMENTAL = 3
const INPUT_SOURCE = 5

/** The Mac's Input change in one recorded event (its field and value), or null. */
const inputChange = (event: RecordedEvent): { id: number; text: string } | null => {
  if (event.type !== INCREMENTAL) return null
  const data = event.data as { source?: unknown; id?: unknown; text?: unknown } | undefined
  if (data?.source !== INPUT_SOURCE || typeof data.id !== 'number' || typeof data.text !== 'string') return null
  return { id: data.id, text: data.text }
}

type IntentBody = Pick<ReplicaIntent, 'kind' | 'id' | 'value' | 'fx' | 'fy' | 'tx' | 'ty'>
type Writable = CopyNode & { value: string }

export function createIntentCapture(options: IntentCaptureOptions): IntentCapture {
  let aid = 0
  let mirror: ReplicaMirror | null = null
  let unhook: (() => void) | null = null
  /** A press began on the copy: its first click is the tap. */
  let armed = false
  /** The field typed in since it took the focus, and whether it is a secret one. */
  let editing: { readonly id: number; readonly secret: boolean } | null = null
  /** Secret fields' masks, cleared on focus, put back when left untouched. */
  let masks: ReadonlyMap<number, string> = new Map()
  const acting = createActingWatch({ ...options.timing, onHint: (hint) => options.onHint?.(hint) })

  const emit = (body: IntentBody): boolean => {
    const gen = options.gen()
    if (gen === null) return false
    aid += 1
    options.send({ t: 'rintent', gen, aid, ...body } as ReplicaIntent)
    return true
  }

  const makeTyping = (): TypingPump =>
    createTypingPump({
      ...options.timing,
      send: (id, value) => {
        if (value.length > REPLICA_VALUE_MAX) {
          acting.say('long')
          return false
        }
        if (!emit({ kind: 'input', id, value })) return false
        acting.expect('input', id)
        return true
      }
    })
  let typing = makeTyping()

  const withoutMask = (id: number): ReadonlyMap<number, string> => new Map([...masks].filter(([key]) => key !== id))
  const nodeOf = (event: Event): CopyNode | null => (event.target as unknown as CopyNode | null) ?? null
  const idAt = (node: CopyNode | null): number | null => (mirror === null ? null : recordedId(node, mirror))
  const ownIdOf = (node: CopyNode | null): number | null => (mirror === null ? null : ownId(node, mirror))

  const onClick = (event: Event): void => {
    const node = nodeOf(event)
    if (copyWouldAct(node)) event.preventDefault()
    if (!armed) return
    armed = false
    const id = idAt(node)
    if (id === null || pickedOnPhone(node)) return
    typing.flush()
    if (emit({ kind: 'tap', id }) && isControl(node)) acting.expect('tap', id)
  }

  const onFocusIn = (event: Event): void => {
    const node = nodeOf(event)
    const id = idAt(node)
    if (id === null || node === null) return
    const shown = node.value ?? ''
    if (isSecretField(node) && shown !== '' && shown !== typing.known(id)) {
      masks = new Map(masks).set(id, shown)
      ;(node as Writable).value = ''
    }
    typing.flush()
    emit({ kind: 'focus', id })
  }

  const onFocusOut = (event: Event): void => {
    const node = nodeOf(event)
    const id = ownIdOf(node)
    if (id === null || node === null) return
    typing.flush(id)
    const mask = masks.get(id)
    masks = withoutMask(id)
    if (mask !== undefined && editing?.id !== id && (node.value ?? '') === '') (node as Writable).value = mask
    if (editing?.id === id) editing = null
  }

  const typedAt = (node: CopyNode | null): void => {
    const id = fieldKind(node) === 'text' ? ownIdOf(node) : null
    if (id === null || node === null) return
    editing = { id, secret: isSecretField(node) }
    masks = withoutMask(id)
    typing.typed(id, node.value ?? '')
  }

  const onInput = (event: Event): void => {
    if ((event as InputEvent).isComposing === true) return
    typedAt(nodeOf(event))
  }

  const onChange = (event: Event): void => {
    const node = nodeOf(event)
    const id = isSelect(node) ? ownIdOf(node) : null
    if (id === null || node === null) return
    const value = node.value ?? ''
    if (value === typing.known(id)) return
    if (value.length > REPLICA_VALUE_MAX) return acting.say('long')
    typing.flush()
    if (emit({ kind: 'select', id, value })) typing.agree(id, value)
  }

  const onKeyDown = (event: Event): void => {
    const key = event as KeyboardEvent
    if (key.isComposing === true || key.keyCode === IME_KEY_CODE || key.ctrlKey || key.metaKey || key.altKey) return
    if (!isReplicaKey(key.key)) return
    const node = nodeOf(event)
    if (keyStaysOnPhone(key.key, node)) return
    const id = idAt(node)
    if (id === null) return
    // A single-line field's Enter would submit the copy's form; the Mac's is the one that submits.
    if (key.key === 'Enter' && fieldKind(node) === 'text') event.preventDefault()
    typing.flush()
    emit({ kind: 'key', id, value: key.key })
  }

  const listeners: readonly (readonly [string, (event: Event) => void])[] = [
    ['pointerdown', () => void (armed = true)],
    ['pointercancel', () => void (armed = false)],
    ['pointerup', () => typing.flush()],
    ['click', onClick],
    ['focusin', onFocusIn],
    ['focusout', onFocusOut],
    ['input', onInput],
    ['compositionend', (event) => typedAt(nodeOf(event))],
    ['change', onChange],
    ['keydown', onKeyDown]
  ]

  const detach = (): void => {
    unhook?.()
    unhook = null
    typing.dispose()
    typing = makeTyping()
    armed = false
    editing = null
    masks = new Map()
  }

  return {
    attach: (doc, nextMirror) => {
      detach()
      mirror = nextMirror
      for (const [type, listener] of listeners) doc.addEventListener(type, listener, true)
      unhook = () => {
        for (const [type, listener] of listeners) doc.removeEventListener(type, listener, true)
      }
      acting.newDocument()
    },
    remote: (events) => {
      if (events.length === 0) return events
      const echoed = new Set<number>()
      const kept = events.filter((event) => {
        const change = inputChange(event)
        if (change === null) return true
        echoed.add(change.id)
        if (editing?.id === change.id && (editing.secret || typing.sentBefore(change.id, change.text))) return false
        typing.agree(change.id, change.text)
        return true
      })
      acting.changed(echoed)
      return kept
    },
    point: (gesture) => {
      typing.flush()
      return emit(gesture)
    },
    dispose: () => {
      detach()
      typing.dispose()
      mirror = null
      acting.dispose()
    }
  }
}
