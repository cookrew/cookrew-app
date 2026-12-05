/**
 * THE PHONE'S FINGER, REPLAYED ON THE CARD PAGE AS TRUSTED INPUT AT ITS OWN
 * TIMING (spike section 7c/9: a drag awaited call by call stretched a 16.7 ms
 * cadence to 35–63 ms, and real behaviour checks read exactly that speed).
 *
 * The phone decides what is input (its 8 px slop, ROIs: layout-gesture on the
 * phone). Here:
 *
 *   down    the Mac's tab is first scrolled to where the phone's was (`sy`),
 *           so a document point is the same viewport point on both; then
 *           touchStart (or a mouse press) at once;
 *   move    each point is due at the phone's own time since the down, on one
 *           due-time queue; a backlog older than LAYOUT_LATE_MS is re-anchored
 *           (the spacing is kept, the network's delay is not);
 *   up/cancel  due at its time, after every move before it;
 *   text/key   typed into the focused field.
 *
 * Every command goes out PIPELINED on one ordered chain (one CDP connection
 * keeps the order) and none is awaited before the next is sent. `echo` is the
 * highest phone seq whose command Chrome answered: the capture that follows
 * says it, so the phone can time input → picture on its own clock.
 *
 * An agent holding the card (or a viewer who may not drive) gets nothing done:
 * `allowed` is asked for each gesture and each key, and a refusal is said once
 * per gesture (`onRefused`).
 */
import { LAYOUT_GESTURE_MS_MAX, type LayoutUp, type LayoutKey } from '../../shared/layout-wire'
/** How each allowed key is pressed: its virtual key code, Enter's text, and macOS's editing command. */
export interface KeyCode {
  readonly code: number
  readonly text?: string
  readonly mac?: string
}

export const KEYS: Record<LayoutKey, KeyCode> = {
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



/** A backlog later than this is re-anchored to now. */
export const LAYOUT_LATE_MS = 40
/** A gesture with no up after this long is ended by the Mac. */
export const LAYOUT_GESTURE_IDLE_MS = 10_000
/** Phone points waiting to be dispatched, at most (a hostile phone cannot queue closures without end). */
export const LAYOUT_INPUT_QUEUE_MAX = 512
/** A point whose time is this far ahead of the Mac's clock is dropped rather than held. */
const LAYOUT_AHEAD_MS = 2_000
/** The phone's own document scroll is applied to the Mac at most this often. */
export const LAYOUT_SCROLL_MS = 80

export interface InputDeps {
  /** One CDP command on the card page; resolves when Chrome answered. */
  readonly send: (method: string, params: Record<string, unknown>) => Promise<unknown>
  /** Scroll the Mac's tab to document y; resolves with where it really is. */
  readonly scrollTo: (y: number) => Promise<number>
  readonly allowed: () => boolean
  readonly onRefused: () => void
  readonly platform?: string
  /** The document the finger is meant for; a message from another one is dropped. */
  readonly gen?: () => number | null
  readonly now?: () => number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

interface Gesture {
  readonly kind: 'touch' | 'mouse'
  /** The Mac's clock at the phone's t = 0. */
  base: number
  readonly scrollX: number
  readonly scrollY: number
  ended: boolean
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, Math.max(0, ms))
  return () => clearTimeout(timer)
}

export class LayoutInput {
  private gesture: Gesture | null = null
  private queue: { due: number; run: () => void }[] = []
  private cancelPump: (() => void) | null = null
  private cancelIdle: (() => void) | null = null
  private done = 0
  private chain: Promise<unknown> = Promise.resolve()
  private macScrollY = 0
  private lastScrollAt = Number.NEGATIVE_INFINITY
  private stopped = false
  private readonly now: () => number
  private readonly schedule: (run: () => void, ms: number) => () => void

  constructor(private readonly deps: InputDeps) {
    this.now = deps.now ?? Date.now
    this.schedule = deps.schedule ?? defaultSchedule
  }

  /** The highest phone seq Chrome has applied. */
  get echo(): number {
    return this.done
  }

  /** Every command sent so far has been answered (a capture waits for this). */
  settled(): Promise<void> {
    return this.chain.then(
      () => undefined,
      () => undefined
    )
  }

  /** Where the Mac's tab is scrolled (the capture's own reading wins). */
  setScrollY(y: number): void {
    this.macScrollY = y
  }

  async handle(message: LayoutUp): Promise<void> {
    if (this.stopped) return
    // A finger from the document before this one (the page navigated under it) lands on nothing.
    const intended = 'gen' in message ? message.gen : undefined
    const now = this.deps.gen?.() ?? null
    if (intended !== undefined && intended !== now) {
      this.release()
      return
    }
    // A card an agent has taken does not keep a finger: the gesture is cancelled, not just ignored.
    const finger = message.t === 'ldown' || message.t === 'lmove' || message.t === 'lup' || message.t === 'lcancel'
    if (finger && !this.deps.allowed()) {
      if (this.gesture) this.release()
      if (message.t === 'ldown') this.deps.onRefused()
      return
    }
    switch (message.t) {
      case 'ldown':
        return this.down(message)
      case 'lmove': {
        const g = this.gesture
        if (!g || g.ended) return
        for (const point of message.pts) this.enqueue(g, point.t, () => this.pointer(g, 1, point.x, point.y, point.seq))
        return this.keepAlive()
      }
      case 'lup':
      case 'lcancel': {
        const g = this.gesture
        if (!g || g.ended) return
        g.ended = true
        const phase = message.t === 'lup' ? 2 : 3
        this.enqueue(g, message.t0, () => {
          this.pointer(g, phase, message.x, message.y, message.seq)
          if (this.gesture === g) this.gesture = null
        })
        this.cancelIdle?.()
        return
      }
      case 'lscroll': {
        // The scroll is a hand on the page too: an agent's card, or a viewer who may not drive, gets none.
        if (this.gesture || !this.permit()) return
        const at = this.now()
        if (at - this.lastScrollAt < LAYOUT_SCROLL_MS) return
        this.lastScrollAt = at
        await this.scroll(message.y)
        return
      }
      case 'ltext':
        if (!this.permit()) return
        this.command('Input.insertText', { text: message.text }, message.seq)
        return
      case 'lkey': {
        if (!this.permit()) return
        const { code, text, mac } = KEYS[message.key]
        const base = { key: message.key, code: message.key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
        const onMac = (this.deps.platform ?? process.platform) === 'darwin'
        this.command(
          'Input.dispatchKeyEvent',
          {
            type: text === undefined ? 'rawKeyDown' : 'keyDown',
            ...base,
            ...(text === undefined ? {} : { text, unmodifiedText: text }),
            ...(onMac && mac !== undefined ? { commands: [mac] } : {})
          },
          0
        )
        this.command('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, message.seq)
        return
      }
      default:
        return
    }
  }

  stop(): void {
    this.release()
    this.stopped = true
  }

  /** The page under the finger goes (another tab, the session ends): a finger still down is lifted, the queue dropped. */
  release(): void {
    this.cancelPump?.()
    this.cancelPump = null
    this.cancelIdle?.()
    this.queue = []
    const g = this.gesture
    this.gesture = null
    // A finger still down on the page is lifted: a page must not be left mid-press.
    if (g && !g.ended) this.pointer(g, 3, 0, 0, 0)
  }

  private permit(): boolean {
    if (this.deps.allowed()) return true
    this.deps.onRefused()
    return false
  }

  private async down(message: Extract<LayoutUp, { t: 'ldown' }>): Promise<void> {
    const previous = this.gesture
    if (previous && !previous.ended) {
      // A down without its up (the phone lost it): the old one is cancelled first.
      previous.ended = true
      this.pointer(previous, 3, 0, 0, 0)
    }
    this.gesture = null
    this.queue = []
    if (!this.permit()) return
    await this.scroll(message.sy)
    const g: Gesture = { kind: message.kind, base: this.now(), scrollX: 0, scrollY: this.macScrollY, ended: false }
    this.gesture = g
    this.pointer(g, 0, message.x, message.y, message.seq)
    this.keepAlive()
  }

  private keepAlive(): void {
    this.cancelIdle?.()
    const g = this.gesture
    this.cancelIdle = this.schedule(() => {
      if (this.gesture === g && g && !g.ended) {
        g.ended = true
        this.gesture = null
        this.pointer(g, 3, 0, 0, 0)
      }
    }, LAYOUT_GESTURE_IDLE_MS)
  }

  private async scroll(y: number): Promise<void> {
    if (Math.abs(y - this.macScrollY) < 0.5) return
    try {
      this.macScrollY = await this.deps.scrollTo(y)
    } catch {
      // The page went away: the next capture says where it is.
    }
  }

  private enqueue(g: Gesture, t: number, run: () => void): void {
    // Bounded: past the cap a point is dropped (the gesture still ends with its up).
    if (this.queue.length >= LAYOUT_INPUT_QUEUE_MAX) return
    const now = this.now()
    const at = Math.min(Math.max(0, t), LAYOUT_GESTURE_MS_MAX)
    if (now > g.base + at + LAYOUT_LATE_MS) g.base = now - at
    const due = g.base + at
    if (due > now + LAYOUT_AHEAD_MS) return
    this.queue.push({ due, run })
    if (!this.cancelPump) this.pump()
  }

  private pump = (): void => {
    this.cancelPump = null
    while (this.queue.length > 0 && this.queue[0].due <= this.now() + 1) (this.queue.shift() as { run: () => void }).run()
    if (this.queue.length > 0) this.cancelPump = this.schedule(this.pump, this.queue[0].due - this.now())
  }

  /** phase 0 down, 1 move, 2 up, 3 cancel; document point → the Mac's viewport. */
  private pointer(g: Gesture, phase: 0 | 1 | 2 | 3, x: number, y: number, seq: number): void {
    const vx = x - g.scrollX
    const vy = y - g.scrollY
    if (g.kind === 'touch') {
      const type = (['touchStart', 'touchMove', 'touchEnd', 'touchCancel'] as const)[phase]
      this.command('Input.dispatchTouchEvent', { type, touchPoints: phase >= 2 ? [] : [{ x: vx, y: vy, id: 1 }] }, seq)
      return
    }
    const type = (['mousePressed', 'mouseMoved', 'mouseReleased', 'mouseReleased'] as const)[phase]
    this.command('Input.dispatchMouseEvent', { type, x: vx, y: vy, button: 'left', buttons: phase >= 2 ? 0 : 1, clickCount: phase === 1 ? 0 : 1 }, seq)
  }

  /** Sent now, never awaited before the next; the chain only tells a capture when all were answered. */
  private command(method: string, params: Record<string, unknown>, seq: number): void {
    const sent = this.deps.send(method, params)
    this.chain = Promise.allSettled([this.chain, sent])
    sent.then(
      () => {
        if (seq > this.done) this.done = seq
      },
      () => {
        // The page refused or went away: the seq still counts as handled, the picture will say what happened.
        if (seq > this.done) this.done = seq
      }
    )
  }
}
