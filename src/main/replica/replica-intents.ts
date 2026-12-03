import { isFraction, isReplicaKey, type ReplicaIntent, type ReplicaKey } from '../../shared/replica-wire'
import { dragPath, spotOf, type Spot } from './replica-drag'
import type { ReplicaTap } from './replica-tap'

/**
 * WHAT THE FINGER DID ON THE PHONE, DONE TO THE CARD'S REAL PAGE (design
 * section 2). The site only ever sees its one real Chrome, so the phone's
 * intent becomes what a person's hand makes there: TRUSTED input through CDP's
 * `Input.*` (isTrusted true, real pointer and key sequences), aimed by the
 * recorder's controls (intent-script.ts), which turn rrweb's node id back into
 * the element.
 *
 *   tap      the element's centre, brought into view first if it is off
 *            screen; a real press there (moved, pressed, released) when that
 *            centre is inside the viewport, otherwise the DOM click. The rule
 *            the CLI's click keeps (headless-browser-command.ts): a press lands
 *            on whatever is at its point, and outside the viewport that is
 *            nothing. Aliyun's swas-select opens on a trusted press only.
 *   focus    `el.focus()`.
 *   input    the phone sends the field's whole new value. The page selects the
 *            range that changed and Chrome TYPES the new part over it with
 *            `Input.insertText` (a deletion is a trusted Backspace on the
 *            range). Chosen over the native-setter + input-event path the CLI's
 *            `fill` uses because typing is what a person does: beforeinput and
 *            input are trusted, `data` is the typed text, a contenteditable
 *            editor (which has no value setter at all) takes it, and a
 *            React-controlled field takes it too: its value tracker sees a
 *            native change, exactly as with a keyboard. The setter path is kept
 *            for controls with no text to type (date, time, colour, range).
 *            "Is this page React?" is never asked: React's marks live in the
 *            page's world, which the recorder's world cannot see, and no rule
 *            built on them would hold for Vue, Lit or a plain page.
 *   key      `Input.dispatchKeyEvent` for REPLICA_KEYS only (down, up; Enter
 *            carries its "\r" so a form submits). On macOS Chrome performs an
 *            editing key only with its editing command, so one goes with it.
 *   select   the option set by value in the page with input + change: a
 *            native select's popup cannot be opened and driven from CDP, so
 *            this is the closest a person's choice can be made.
 *   tap at fractions (fx, fy)
 *            a point of the element's own box, for a tile (replica-tiles.ts):
 *            a cross-origin frame or a canvas, whose inside the phone only has
 *            as pixels. The recorder finds the point in viewport points
 *            (tile-script.ts · spot), bringing it on screen first, and it is
 *            pressed for real there; Chrome routes the press into the frame.
 *            A point that cannot be on screen is not pressed: a frame of
 *            another site has no DOM click to fall back on.
 *   drag     pressed at (fx, fy), moved in REPLICA_DRAG_STEPS steps over
 *            REPLICA_DRAG_MS with the button held, released at (tx, ty): a
 *            slider captcha. Should the card be taken or the document change
 *            mid-way, the button is let go where it is: never left held.
 *            Fractions outside [0, 1] are refused, whatever let them through.
 *
 * WHO AND WHEN. Only for the gen the card shows now (`current`), checked when
 * the intent's turn comes and again before anything is pressed or typed, so an
 * id from a document that was replaced meanwhile is never acted on in the new
 * one. Nothing while the viewer may not steer the card (`allowed`: an agent
 * holds it, or the card refuses this viewer); the viewer checks that when the
 * intent arrives (replica-viewer.ts · handle) and it is checked here again at
 * each step. Intents run one at a time in the order they came, at most
 * REPLICA_INTENTS_PENDING_MAX waiting.
 */

export const REPLICA_INTENTS_PENDING_MAX = 32

export type ReplicaPage = Pick<ReplicaTap, 'control' | 'input'>

/** What became of one intent. */
export type IntentOutcome = 'done' | 'same' | 'gone' | 'stale' | 'held' | 'refused' | 'busy'

export { REPLICA_DRAG_MS, REPLICA_DRAG_STEPS } from './replica-drag'

export interface ReplicaIntentsOptions {
  /** The gen this page's intents may act on now; null while it has none. */
  readonly current: () => number | null
  /**
   * Is this field masked on the phone's copy (replica-session.ts · masked)? A
   * field once secret stays masked after the page turns it to text, so the page
   * script cannot tell from the field itself: told here, it reads the phone's
   * value as an edit of the mask (intent-script.ts · edit).
   */
  readonly masked?: (id: number) => boolean
  /** Where the card's Chrome runs (its editing keys differ on macOS). */
  readonly platform?: NodeJS.Platform
  /** Waits between a drag's steps; setTimeout unless a test brings its own. */
  readonly wait?: (ms: number) => Promise<void>
}

export interface ReplicaIntents {
  act(intent: ReplicaIntent, allowed?: () => boolean): Promise<IntentOutcome>
}

export interface KeyCode {
  readonly code: number
  readonly text?: string
  /** macOS editing command (Chrome's name for the Cocoa selector). */
  readonly mac?: string
}

export const KEYS: Record<ReplicaKey, KeyCode> = {
  Enter: { code: 13, text: '\r' },
  Tab: { code: 9 },
  Backspace: { code: 8, mac: 'deleteBackward' },
  Delete: { code: 46, mac: 'deleteForward' },
  Escape: { code: 27, mac: 'cancelOperation' },
  ArrowUp: { code: 38, mac: 'moveUp' },
  ArrowDown: { code: 40, mac: 'moveDown' },
  ArrowLeft: { code: 37, mac: 'moveLeft' },
  ArrowRight: { code: 39, mac: 'moveRight' },
  Home: { code: 36, mac: 'scrollToBeginningOfDocument' },
  End: { code: 35, mac: 'scrollToEndOfDocument' },
  PageUp: { code: 33, mac: 'scrollPageUp' },
  PageDown: { code: 34, mac: 'scrollPageDown' }
}

interface Point {
  readonly x: number
  readonly y: number
  readonly inView: boolean
}

const pointOf = (raw: unknown): Point | null => {
  const at = raw as Partial<Point> | null
  if (typeof at !== 'object' || at === null) return null
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || typeof at.inView !== 'boolean') return null
  return { x: at.x as number, y: at.y as number, inView: at.inView }
}

type Edit = { readonly kind: 'text'; readonly insert: string } | { readonly kind: 'set' | 'same' | 'locked' }

const editOf = (raw: unknown): Edit | null => {
  const edit = raw as { kind?: unknown; insert?: unknown } | null
  if (typeof edit !== 'object' || edit === null) return null
  if (edit.kind === 'text') return typeof edit.insert === 'string' ? { kind: 'text', insert: edit.insert } : null
  return edit.kind === 'set' || edit.kind === 'same' || edit.kind === 'locked' ? { kind: edit.kind } : null
}

export function createReplicaIntents(page: ReplicaPage, options: ReplicaIntentsOptions): ReplicaIntents {
  const mac = (options.platform ?? process.platform) === 'darwin'
  let tail: Promise<unknown> = Promise.resolve()
  let pending = 0

  const pressKey = async (key: ReplicaKey): Promise<void> => {
    const { code, text, mac: command } = KEYS[key]
    const base = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
    await page.input('Input.dispatchKeyEvent', {
      type: text === undefined ? 'rawKeyDown' : 'keyDown',
      ...base,
      ...(text === undefined ? {} : { text, unmodifiedText: text }),
      ...(mac && command !== undefined ? { commands: [command] } : {})
    })
    await page.input('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const mouse = (params: Record<string, unknown>): Promise<void> => page.input('Input.dispatchMouseEvent', params)

  /** The point of the box the intent names, or why there is none. */
  const spotFor = async (intent: ReplicaIntent, to: { tx: number; ty: number }): Promise<Spot | IntentOutcome> => {
    const { fx, fy } = intent
    if (!isFraction(fx) || !isFraction(fy) || !isFraction(to.tx) || !isFraction(to.ty)) return 'refused'
    const at = spotOf(await page.control('spot', [intent.id, fx, fy, to.tx, to.ty]))
    return at === null || !at.inView ? 'gone' : at
  }

  const drag = async (at: Spot, blocked: () => IntentOutcome | null): Promise<IntentOutcome> => {
    const held = { button: 'left', buttons: 1 }
    await mouse({ type: 'mouseMoved', x: at.x, y: at.y })
    await mouse({ type: 'mousePressed', x: at.x, y: at.y, ...held, clickCount: 1 })
    let where = { x: at.x, y: at.y }
    let outcome: IntentOutcome = 'done'
    for (const step of dragPath(at)) {
      await wait(step.wait)
      const now = blocked()
      if (now !== null) {
        outcome = now
        break
      }
      where = { x: step.x, y: step.y }
      await mouse({ type: 'mouseMoved', ...where, ...held })
    }
    // Always let go: a button left held would drag whatever the page shows next.
    await mouse({ type: 'mouseReleased', ...where, button: 'left', buttons: 0, clickCount: 1 })
    return outcome
  }

  const press = async ({ x, y }: Point): Promise<void> => {
    await page.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await page.input('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await page.input('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  }

  async function perform(intent: ReplicaIntent, allowed: () => boolean): Promise<IntentOutcome> {
    // Asked before every step that touches the page: the document or the card's holder may have changed meanwhile.
    const blocked = (): IntentOutcome | null => (options.current() !== intent.gen ? 'stale' : allowed() ? null : 'held')
    const first = blocked()
    if (first !== null) return first
    const value = intent.value ?? ''
    switch (intent.kind) {
      case 'tap': {
        if (intent.fx !== undefined || intent.fy !== undefined) {
          const at = await spotFor(intent, { tx: intent.fx ?? -1, ty: intent.fy ?? -1 })
          if (typeof at === 'string') return at
          const now = blocked()
          if (now !== null) return now
          await press({ x: at.x, y: at.y, inView: true })
          return 'done'
        }
        const at = pointOf(await page.control('locate', [intent.id]))
        if (at === null) return 'gone'
        const now = blocked()
        if (now !== null) return now
        if (at.inView) {
          await press(at)
          return 'done'
        }
        return (await page.control('press', [intent.id])) === true ? 'done' : 'gone'
      }
      case 'focus':
        return (await page.control('focus', [intent.id])) === true ? 'done' : 'gone'
      case 'input': {
        const masked = options.masked?.(intent.id) === true
        // A control call takes whole numbers and text only: 1 says "the phone's value is an edit of the mask".
        const edit = editOf(await page.control('edit', masked ? [intent.id, value, 1] : [intent.id, value]))
        if (edit === null) return 'gone'
        if (edit.kind === 'locked') return 'refused'
        if (edit.kind !== 'text') return edit.kind === 'same' ? 'same' : 'done'
        const now = blocked()
        if (now !== null) return now
        if (edit.insert === '') await pressKey('Backspace')
        else await page.input('Input.insertText', { text: edit.insert })
        return 'done'
      }
      case 'key': {
        if (!isReplicaKey(intent.value)) return 'refused'
        // Id 0: the page as it is, the focus where it already is.
        if (intent.id !== 0 && (await page.control('aim', [intent.id])) !== true) return 'gone'
        const now = blocked()
        if (now !== null) return now
        await pressKey(intent.value)
        return 'done'
      }
      case 'select': {
        const answer = await page.control('choose', [intent.id, value])
        return answer === 'done' || answer === 'same' || answer === 'refused' ? answer : 'gone'
      }
      case 'drag': {
        const at = await spotFor(intent, { tx: intent.tx ?? -1, ty: intent.ty ?? -1 })
        if (typeof at === 'string') return at
        const now = blocked()
        if (now !== null) return now
        return drag(at, blocked)
      }
    }
  }

  return {
    act(intent, allowed = () => true) {
      if (intent.kind === 'key' && !isReplicaKey(intent.value)) return Promise.resolve('refused')
      if (pending >= REPLICA_INTENTS_PENDING_MAX) return Promise.resolve('busy')
      pending += 1
      const run = tail.then(() => perform(intent, allowed)).finally(() => {
        pending -= 1
      })
      tail = run.catch(() => undefined)
      return run
    }
  }
}
