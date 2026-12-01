/**
 * THE FINGER ON A TILE, AS FRACTIONS OF ITS BOX (design section 4).
 *
 * A painted tile (replica-tiles.ts) is a picture of something the copy does not
 * hold: a login form in another site's frame, a captcha, a chart. The finger
 * on it means a point INSIDE that thing, so it goes to the Mac as fractions of
 * the element's border box, and the Mac presses the same fractions of the real
 * element's box (main/replica/replica-intents.ts). Both ends measure their own
 * box, so neither layout has to match the other.
 *
 *   tap    pointerdown and pointerup within TILE_TAP_SLOP px: the point where
 *          the finger went down.
 *   drag   farther than that: from where it went down to where it lifted,
 *          the end kept inside the box (a slider captcha overshoots).
 *
 * The listeners go on the COPY'S WINDOW in the capture phase, so they hear the
 * press before anything in the copy's document does (replica-capture.ts
 * listens there). A press inside a tile is the tile's alone: it is stopped, and
 * so is the click it leaves behind, so the copy never sends a tap of its own
 * for the element under the picture. A touch that starts in a tile does not
 * scroll the copy: a drag on a slider must not move the page under it. A press
 * outside every tile is left alone.
 */

export const TILE_TAP_SLOP = 10

export type TileGesture =
  | { readonly kind: 'tap'; readonly id: number; readonly fx: number; readonly fy: number }
  | { readonly kind: 'drag'; readonly id: number; readonly fx: number; readonly fy: number; readonly tx: number; readonly ty: number }

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface TileTouchOptions {
  /** The painted boxes now (replica-tiles.ts · targets). */
  readonly targets: () => readonly { readonly id: number; box(): Box }[]
  readonly send: (gesture: TileGesture) => void
}

export interface TileTouch {
  /** A new copy is drawn: its window gets the listeners, the last one's go. */
  attach(win: Window): void
  dispose(): void
}

interface Press {
  readonly id: number
  readonly pointerId: number
  readonly box: () => Box
  readonly x: number
  readonly y: number
  lastX: number
  lastY: number
}

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1)
const fraction = (at: number, start: number, size: number): number => (size > 0 ? clamp01((at - start) / size) : 0)
const round = (value: number): number => Math.round(value * 10_000) / 10_000

const inside = (box: Box, x: number, y: number): boolean => x >= box.left && y >= box.top && x <= box.left + box.width && y <= box.top + box.height

interface PointerLike extends Event {
  readonly clientX: number
  readonly clientY: number
  readonly pointerId: number
}

const firstTouch = (event: Event): { clientX: number; clientY: number } | null => (event as TouchEvent).touches?.[0] ?? null

export function createTileTouch(options: TileTouchOptions): TileTouch {
  let press: Press | null = null
  let swallowClick = false
  let unhook: (() => void) | null = null

  const hit = (x: number, y: number): { id: number; box: () => Box } | null => {
    for (const target of options.targets()) if (inside(target.box(), x, y)) return target
    return null
  }

  const own = (event: Event): void => {
    event.stopPropagation()
    event.preventDefault()
  }

  const onDown = (event: Event): void => {
    const { clientX: x, clientY: y, pointerId } = event as PointerLike
    const target = hit(x, y)
    // A new press is a new gesture: a touch whose start was the tile's leaves no click to swallow.
    swallowClick = false
    if (target === null) return
    press = { id: target.id, pointerId, box: target.box, x, y, lastX: x, lastY: y }
    own(event)
  }

  const onMove = (event: Event): void => {
    const pointer = event as PointerLike
    if (press === null || pointer.pointerId !== press.pointerId) return
    press.lastX = pointer.clientX
    press.lastY = pointer.clientY
    own(event)
  }

  const onUp = (event: Event): void => {
    const pointer = event as PointerLike
    if (press === null || pointer.pointerId !== press.pointerId) return
    const done = press
    press = null
    swallowClick = true
    own(event)
    const box = done.box()
    const fx = round(fraction(done.x, box.left, box.width))
    const fy = round(fraction(done.y, box.top, box.height))
    const moved = Math.hypot(pointer.clientX - done.x, pointer.clientY - done.y)
    if (moved < TILE_TAP_SLOP) return options.send({ kind: 'tap', id: done.id, fx, fy })
    const tx = round(fraction(pointer.clientX, box.left, box.width))
    const ty = round(fraction(pointer.clientY, box.top, box.height))
    options.send({ kind: 'drag', id: done.id, fx, fy, tx, ty })
  }

  const onCancel = (event: Event): void => {
    if (press !== null && (event as PointerLike).pointerId === press.pointerId) press = null
  }

  const onClick = (event: Event): void => {
    if (!swallowClick) return
    swallowClick = false
    own(event)
  }

  const onTouchStart = (event: Event): void => {
    const touch = firstTouch(event)
    if (touch !== null && hit(touch.clientX, touch.clientY) !== null) event.preventDefault()
  }

  const onTouchMove = (event: Event): void => {
    if (press !== null) event.preventDefault()
  }

  const listeners: readonly (readonly [string, (event: Event) => void])[] = [
    ['pointerdown', onDown],
    ['pointermove', onMove],
    ['pointerup', onUp],
    ['pointercancel', onCancel],
    ['click', onClick],
    ['touchstart', onTouchStart],
    ['touchmove', onTouchMove]
  ]
  // Not passive: a touch in a tile must be able to keep the copy from scrolling.
  const LISTEN = { capture: true, passive: false } as const

  const detach = (): void => {
    unhook?.()
    unhook = null
    press = null
    swallowClick = false
  }

  return {
    attach: (win) => {
      detach()
      for (const [type, listener] of listeners) win.addEventListener(type, listener, LISTEN)
      unhook = () => {
        for (const [type, listener] of listeners) win.removeEventListener(type, listener, LISTEN)
      }
    },
    dispose: detach
  }
}
