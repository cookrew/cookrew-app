import type { CdpInputCommand } from '../shared/cast-input'
import { SHIFTED } from './ansi-signs'

/**
 * THE CLOSED INPUT VOCABULARY, SPOKEN TO A PHONE.
 *
 * The cast hands every instance the same CDP literals (shared/cast-input.ts)
 * in viewport points. A phone has no mouse, so a gesture is read off the
 * sequence: a press and release in one place is a tap, a press that
 * travelled is a swipe timed by the gesture, a wheel is a swipe of its
 * delta, a key is the name vphoned knows, and printable text is typed.
 * Nothing else gets through — the vocabulary is as closed on this side as
 * on the wire.
 *
 * Pure and stateful only about the gesture in flight, so it is tested
 * without a VM.
 */

export interface VphoneCall {
  readonly method: 'input.tap' | 'input.swipe' | 'input.key' | 'input.type' | 'input.paste' | 'input.scroll'
  readonly params: Record<string, number | string>
}

/**
 * The same vocabulary is every pixel device's gesture language (adb, a Mac
 * window, pixel-instance.ts): a tap, a swipe, a named key, typed or pasted
 * text — and, for a device with a real scroll wheel, a scroll.
 */
export type Gesture = VphoneCall

/**
 * A pointer held on a device with a real one: the button down, the pointer
 * moved with it down, the button up. Only a mapper told to drag live says
 * these (GestureMapperOptions.liveDrag), and only to a device that takes them.
 */
export interface PointerCall {
  readonly method: 'input.down' | 'input.move' | 'input.up'
  /** `count`: which click of a row the press is (GestureMapperOptions.clickRows). */
  readonly params: { readonly x: number; readonly y: number; readonly count?: number }
}

export const isPointerCall = (call: VphoneCall | PointerCall): call is PointerCall =>
  call.method === 'input.down' || call.method === 'input.move' || call.method === 'input.up'

export interface GestureMapperOptions {
  /** A wheel is a scroll on a desktop, not a swipe of its delta (a phone has no wheel). */
  readonly wheelAsScroll?: boolean
  /**
   * A computer has shortcuts: Ctrl, ⌥ or ⌘ with a letter, digit or sign is a chord, not a
   * typed letter; a named key keeps its modifiers, and there are more named keys.
   */
  readonly chords?: boolean
  /**
   * A press that travels is held, moved and let go as the viewer does it
   * (PointerCall), not replayed as one swipe after the release: a window, a
   * slider, a selection follow the pointer.
   */
  readonly liveDrag?: boolean
  /**
   * A computer tells a double click from two clicks: the count a viewer's mouse
   * gave goes with its press. A finger gives none, and its quick second tap comes
   * already placed on the first one's spot (native/app/cast_screen_fingers.go),
   * by the one who knows how big the picture under it is: the system counts them.
   */
  readonly clickRows?: boolean
  /** A computer has a second button: a right click is a tap that says so (`button: 'right'`). */
  readonly rightClick?: boolean
}

export interface ScreenPoints {
  readonly width: number
  readonly height: number
}

/** A release this close to its press is a tap, not a swipe. */
export const TAP_SLOP_PT = 10
export const SWIPE_MIN_SECONDS = 0.1
export const SWIPE_MAX_SECONDS = 2
export const WHEEL_SWIPE_SECONDS = 0.2

const KEY_NAMES: Record<string, string> = {
  Enter: 'return',
  Backspace: 'delete',
  Tab: 'tab',
  Escape: 'escape',
  Space: 'space',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right'
}

/** What a computer's keyboard has besides: a phone has no such keys (Android's `home` is another thing). */
const COMPUTER_KEY_NAMES: Record<string, string> = {
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Delete: 'forwarddelete'
}

/** The vphoned `input.key` name for a browser key, or null for one a phone has no key for. */
export const vphoneKeyName = (key: string): string | null => KEY_NAMES[key] ?? null

const isAsciiPrintable = (text: string): boolean => /^[\x20-\x7e]+$/.test(text)

/** CDP's modifier bits (shared/cast-input.ts), in the order a gesture's `mods` names them (mac-ax.ts · MOD_ORDER). */
const MODIFIER_WORDS: ReadonlyArray<readonly [number, string]> = [[2, 'ctrl'], [1, 'alt'], [8, 'shift'], [4, 'cmd']]
const CTRL = 2
const META = 4
const SHIFT = 8
/** Those that make a letter a chord. Shift alone makes another letter, which comes as its text. */
const CHORD_MODIFIERS = 1 | CTRL | META
/** A letter, a digit or a sign that has a key of its own. */
const CHORD_KEY = /^[a-z0-9\-=[\]\\;',./`]$/i

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

interface Press {
  readonly x: number
  readonly y: number
  readonly at: number
  /** The viewer's own count of this press, over 1. */
  readonly count?: number
}

export class VphoneGestureMapper {
  private press: Press | null = null
  private ignoring = false
  /** The right button's press, waiting for its release. */
  private secondary: { x: number; y: number } | null = null
  /** Where a live drag's pointer is; null when it holds no button down on the device. */
  private held: { x: number; y: number } | null = null

  constructor(
    private readonly now: () => number = Date.now,
    private readonly screen: ScreenPoints = { width: 430, height: 932 },
    private readonly options: GestureMapperOptions = {}
  ) {}

  /** What a mapper that drags live says: a gesture, or the pointer of a drag in flight. */
  mapLive(command: CdpInputCommand): Array<VphoneCall | PointerCall> {
    const params = command.params
    if (command.method === 'Input.dispatchMouseEvent') {
      const x = num(params.x)
      const y = num(params.y)
      if (params.type === 'mouseMoved') {
        // A move that names no held left button is a hover: a press whose release was lost ends there.
        const left = ((num(params.buttons) ?? 0) & 1) === 1
        if (!left) return this.cancel()
        return x === null || y === null ? [] : this.travel(x, y)
      }
      if (params.type === 'mouseReleased' && this.held) return this.letGo(x, y)
      // A press that lands while a button is still held: that one comes up first.
      if (params.type === 'mousePressed' && this.held) return this.cancel()
    }
    if (command.method === 'Input.dispatchTouchEvent') {
      const points = Array.isArray(params.touchPoints) ? (params.touchPoints as Array<Record<string, unknown>>) : []
      if (params.type === 'touchMove' && !this.ignoring && points.length === 1) {
        const x = num(points[0].x)
        const y = num(points[0].y)
        // The gesture in flight keeps its own note of where the finger is.
        this.map(command)
        return x === null || y === null ? [] : this.travel(x, y)
      }
      if (this.held && params.type === 'touchEnd') {
        this.map(command)
        return this.letGo(null, null)
      }
      if (params.type === 'touchCancel') {
        this.map(command)
        return this.cancel()
      }
      // A second finger landed mid-drag: the drag ends where it was.
      if (this.held && params.type === 'touchStart') {
        const up = this.cancel()
        this.map(command)
        return up
      }
    }
    return this.map(command)
  }

  /**
   * The pointer moved with the press still down. A live drag starts once it
   * has left the tap's slop: the button goes down where the press was, and
   * every move after it is the pointer's.
   */
  private travel(x: number, y: number): PointerCall[] {
    if (!this.options.liveDrag || !this.press) return []
    if (this.held) {
      this.held = { x, y }
      return [pointer('input.move', x, y)]
    }
    if (Math.hypot(x - this.press.x, y - this.press.y) < TAP_SLOP_PT) return []
    this.held = { x, y }
    return [pointer('input.down', this.press.x, this.press.y, this.press.count), pointer('input.move', x, y)]
  }

  private letGo(x: number | null, y: number | null): PointerCall[] {
    const held = this.held
    if (!held) return []
    this.held = null
    this.press = null
    return [pointer('input.up', x ?? held.x, y ?? held.y)]
  }

  /**
   * Lets go of a live drag whose release never came (the viewer left, a second
   * finger landed): the button comes up where the pointer last was.
   */
  cancel(): PointerCall[] {
    return this.letGo(null, null)
  }

  /** Whether a live drag holds the device's button down. */
  get dragging(): boolean {
    return this.held !== null
  }

  map(command: CdpInputCommand): VphoneCall[] {
    switch (command.method) {
      case 'Input.dispatchMouseEvent':
        return this.mouse(command.params)
      case 'Input.dispatchTouchEvent':
        return this.touch(command.params)
      case 'Input.dispatchKeyEvent':
        return this.key(command.params)
      case 'Input.insertText':
        // Committed text — a paste, a phone keyboard's word, an IME's result.
        // An uncommitted composition (imeSetComposition) has no screen to show on.
        return this.text(command.params)
      default:
        return []
    }
  }

  private mouse(params: Record<string, unknown>): VphoneCall[] {
    const x = num(params.x)
    const y = num(params.y)
    if (this.options.rightClick && params.button === 'right' && (params.type === 'mousePressed' || params.type === 'mouseReleased')) {
      return this.right(params.type === 'mousePressed', x, y)
    }
    // A screen has one kind of touch: a right or middle click is not a tap.
    if ((params.type === 'mousePressed' || params.type === 'mouseReleased') && params.button !== undefined && params.button !== 'left') {
      return []
    }
    switch (params.type) {
      case 'mousePressed':
        if (x === null || y === null) return []
        this.press = { x, y, at: this.now(), ...this.rowOf(params) }
        return []
      case 'mouseReleased':
        return x === null || y === null ? [] : this.release(x, y)
      case 'mouseWheel': {
        const dy = num(params.deltaY)
        if (this.options.wheelAsScroll) {
          const dx = num(params.deltaX) ?? 0
          if (x === null || y === null || ((dy ?? 0) === 0 && dx === 0)) return []
          return [{ method: 'input.scroll', params: { x: Math.round(x), y: Math.round(y), dx: Math.round(dx), dy: Math.round(dy ?? 0) } }]
        }
        if (x === null || y === null || dy === null || dy === 0) return []
        const toY = Math.min(Math.max(y - dy, 0), this.screen.height)
        return [swipe(x, y, x, toY, WHEEL_SWIPE_SECONDS)]
      }
      default:
        return []
    }
  }

  private touch(params: Record<string, unknown>): VphoneCall[] {
    const points = Array.isArray(params.touchPoints) ? (params.touchPoints as Array<Record<string, unknown>>) : []
    switch (params.type) {
      case 'touchStart': {
        // Two fingers would be a pinch. Not spoken yet: drop the whole
        // gesture rather than send half of it as a tap.
        if (points.length !== 1) {
          this.ignoring = true
          this.press = null
          return []
        }
        const x = num(points[0].x)
        const y = num(points[0].y)
        if (x === null || y === null) return []
        this.ignoring = false
        this.press = { x, y, at: this.now() }
        this.last = { x, y }
        return []
      }
      case 'touchMove': {
        if (this.ignoring || points.length !== 1) return []
        const x = num(points[0].x)
        const y = num(points[0].y)
        if (x !== null && y !== null) this.last = { x, y }
        return []
      }
      case 'touchEnd': {
        if (this.ignoring) {
          this.ignoring = false
          return []
        }
        const end = this.last
        this.last = null
        return end ? this.release(end.x, end.y) : []
      }
      case 'touchCancel':
        // Withdrawn, not lifted: it taps nothing (a finger held still, which goes on as a right click).
        this.ignoring = false
        this.press = null
        this.last = null
        return []
      default:
        return []
    }
  }

  private last: { x: number; y: number } | null = null

  private release(x: number, y: number): VphoneCall[] {
    const press = this.press
    this.press = null
    if (!press) return []
    const travelled = Math.hypot(x - press.x, y - press.y)
    if (travelled < TAP_SLOP_PT) return [tap(x, y, press.count)]
    const elapsed = (this.now() - press.at) / 1000
    const seconds = Math.min(SWIPE_MAX_SECONDS, Math.max(SWIPE_MIN_SECONDS, Math.round(elapsed * 100) / 100))
    return [swipe(press.x, press.y, x, y, seconds)]
  }

  /** A right click where it was pressed; one that travelled is nothing. */
  private right(pressed: boolean, x: number | null, y: number | null): VphoneCall[] {
    const from = this.secondary
    this.secondary = pressed && x !== null && y !== null ? { x, y } : null
    if (pressed || !from || x === null || y === null || Math.hypot(x - from.x, y - from.y) >= TAP_SLOP_PT) return []
    return [{ method: 'input.tap', params: { x: Math.round(from.x), y: Math.round(from.y), button: 'right' } }]
  }

  /** The count a mouse gave its press, for a machine that takes one. */
  private rowOf(params: Record<string, unknown>): { count?: number } {
    const count = num(params.clickCount) ?? 1
    return this.options.clickRows && count > 1 ? { count } : {}
  }

  private text(params: Record<string, unknown>): VphoneCall[] {
    const text = typeof params.text === 'string' ? params.text : ''
    if (text.length === 0) return []
    return isAsciiPrintable(text)
      ? [{ method: 'input.type', params: { text } }]
      : [{ method: 'input.paste', params: { text } }]
  }

  private key(params: Record<string, unknown>): VphoneCall[] {
    if (params.type !== 'keyDown') return []
    const text = typeof params.text === 'string' ? params.text : ''
    const key = typeof params.key === 'string' ? params.key : ''
    if (this.options.chords) {
      const held = num(params.modifiers) ?? 0
      const base = SHIFTED[key]
      if ((held & CHORD_MODIFIERS) !== 0 && base !== undefined) {
        // ⌘? is the key of / with Shift: a phone's keyboard says the sign and not the Shift.
        return this.key({ ...params, key: base, modifiers: held | SHIFT })
      }
      if ((held & CHORD_MODIFIERS) !== 0 && CHORD_KEY.test(key)) {
        // Ctrl with a letter is the shortcut key of most viewers, a phone's Copy among them: ⌘ here,
        // unless the viewer said it means Control.
        const shortcut = (held & CTRL) !== 0 && (held & META) === 0 && params.control !== true
        return [keyPress(key.toLowerCase(), shortcut ? (held & ~CTRL) | META : held)]
      }
      const name = vphoneKeyName(key) ?? COMPUTER_KEY_NAMES[key]
      if (name) return [keyPress(name, held)]
    }
    const named = vphoneKeyName(key)
    if (named) return [{ method: 'input.key', params: { name: named } }]
    if (text.length === 0) return []
    return isAsciiPrintable(text)
      ? [{ method: 'input.type', params: { text } }]
      : [{ method: 'input.paste', params: { text } }]
  }
}

const tap = (x: number, y: number, count?: number): VphoneCall => ({
  method: 'input.tap',
  params: { x: Math.round(x), y: Math.round(y), ...(count ? { count } : {}) }
})

const keyPress = (name: string, held: number): VphoneCall => {
  const mods = MODIFIER_WORDS.filter(([bit]) => (held & bit) !== 0).map(([, word]) => word).join('+')
  return { method: 'input.key', params: { name, ...(mods ? { mods } : {}) } }
}

const pointer = (method: PointerCall['method'], x: number, y: number, count?: number): PointerCall => ({
  method,
  params: { x: Math.round(x), y: Math.round(y), ...(count ? { count } : {}) }
})

const swipe = (x1: number, y1: number, x2: number, y2: number, seconds: number): VphoneCall => ({
  method: 'input.swipe',
  params: { x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2), seconds }
})
