import { useCallback, useEffect, useRef, useState } from 'react'
import { DECK_GAP, DECK_SETTLE_MS, FLICK_PX_MS, dragFrom, settleStep } from './deck'
import { WHEEL_QUIET_MS, WheelSwipe } from './deck-wheel'

/**
 * THE DECK'S GESTURE (stage/deck.ts), the workspace tile's own rules
 * (zoom/WorkspaceTile.tsx · useWorkspaceSwipe): a sideways drag past 6 px
 * takes the pointer, a vertical one gives it back to the page's scroll, the
 * ends rubber-band at 0.35, a flick past 0.45 px/ms turns a page. Controlled:
 * the card shown is the caller's, and a settled drag asks for the next one.
 *
 * Where it may start: a finger anywhere on the card but a field, a button, a
 * row that scrolls sideways or a page that takes its own touches; a mouse only
 * on the card's head, since a drag in a transcript is a text selection.
 *
 * A trackpad's two-finger swipe pages it too (deck-wheel.ts), from anywhere
 * on the card, unless what is under the fingers can still scroll that way
 * itself (a wide code block, the browsers-and-notes row): that scrolls first.
 */
const NEVER_WHEEL = 'input, textarea, select, [contenteditable="true"], .browser-frame, .cr-browser-stream'
const MOUSE_FROM = '.zv-fv-head, .cr-deck-preview'
const NEVER_FROM = 'input, textarea, select, button, a, [contenteditable="true"], .zv-fv-arts-list, .browser-frame, .cr-browser-stream, .xterm-screen'

interface Gesture {
  readonly x: number
  readonly y: number
  readonly t: number
  readonly pointer: number
  readonly width: number
  active: boolean
  lastX: number
  lastT: number
}

export interface DeckSwipe {
  /** How far the cards are moved off their rest, in card widths (negative = towards the next). */
  readonly drag: number
  /** A finger is on it: no transition, the cards follow it. */
  readonly dragging: boolean
  readonly handlers: {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => void
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => void
    onPointerCancel: () => void
    onClickCapture: (e: React.MouseEvent) => void
    onWheel: (e: React.WheelEvent<HTMLElement>) => void
  }
  /** Slide one card on (+1) or back (-1), as a settled drag would: the pager's arrows and keys. */
  readonly step: (by: -1 | 1) => void
}

/**
 * `frontKey` names the card in front; a settled page turn is handed over as
 * "one on (or back) from that card", not as an index, because the deck can
 * change during the slide (a subagent starts, a list empties) and an index
 * taken at the start would land on another card.
 */
export function useDeckSwipe(frontKey: string, at: number, count: number, onSettle: (fromKey: string, step: -1 | 1) => void): DeckSwipe {
  // HOW FAR, AND FROM WHICH CARD (2026-11-29 recording: a bounce from the left
  // after the page had turned). The hand-over moves the front (a store) and
  // resets the drag (this state) in two renders; for one frame the new card
  // stood where the old one had slid to, then animated back to the middle. A
  // drag measured from one card means nothing once another is in front, so it
  // reads as zero from that very render.
  const [offset, setOffset] = useState({ key: frontKey, value: 0 })
  const front = useRef(frontKey)
  front.current = frontKey
  const setDrag = useCallback((value: number) => setOffset({ key: front.current, value }), [])
  const drag = dragFrom(offset, frontKey)
  const [dragging, setDragging] = useState(false)
  const gesture = useRef<Gesture | null>(null)
  const moved = useRef(false)
  const timer = useRef(0)
  const pending = useRef<{ fromKey: string; step: -1 | 1 } | null>(null)
  const settled = useRef(onSettle)
  settled.current = onSettle
  const wheel = useRef<{ swipe: WheelSwipe; quiet: number } | null>(null)
  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      if (wheel.current) window.clearTimeout(wheel.current.quiet)
    },
    []
  )

  // A slide still under way hands its card over now: a new drag starts from it.
  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    const turn = pending.current
    pending.current = null
    if (turn) {
      settled.current(turn.fromKey, turn.step)
      setDrag(0)
    }
  }, [])

  // Slide to the neighbour, then hand it over: the card that arrives stands
  // where it already is once the front moves, so nothing jumps at the hand-over.
  const settle = useCallback(
    (step: -1 | 0 | 1) => {
      flush()
      setDrag(-step)
      if (step === 0) return
      pending.current = { fromKey: frontKey, step }
      timer.current = window.setTimeout(flush, DECK_SETTLE_MS)
    },
    [frontKey, flush]
  )

  const step = useCallback((by: -1 | 1) => settle(at + by < 0 || at + by > count - 1 ? 0 : by), [at, count, settle])

  const handlers: DeckSwipe['handlers'] = {
    onPointerDown: (e) => {
      if (e.button !== 0 || count < 2) return
      const target = e.target as Element
      if (target.closest(NEVER_FROM)) return
      if (e.pointerType === 'mouse' && !target.closest(MOUSE_FROM)) return
      const now = performance.now()
      gesture.current = { x: e.clientX, y: e.clientY, t: now, pointer: e.pointerId, width: e.currentTarget.clientWidth + DECK_GAP, active: false, lastX: e.clientX, lastT: now }
      moved.current = false
    },
    onPointerMove: (e) => {
      const g = gesture.current
      if (!g || g.pointer !== e.pointerId) return
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      if (!g.active) {
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
          gesture.current = null
          return
        }
        if (Math.abs(dx) < 6) return
        g.active = true
        moved.current = true
        flush()
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      g.lastX = e.clientX
      g.lastT = performance.now()
      const beyond = (at === 0 && dx > 0) || (at === count - 1 && dx < 0)
      setDrag((beyond ? dx * 0.35 : dx) / g.width)
    },
    onPointerUp: (e) => {
      const g = gesture.current
      gesture.current = null
      if (!g || g.pointer !== e.pointerId || !g.active) return
      setDragging(false)
      const dx = e.clientX - g.x
      const speed = dx / Math.max(1, performance.now() - g.t)
      const flick = Math.abs(speed) > FLICK_PX_MS ? (Math.sign(speed) as -1 | 1) : 0
      settle(settleStep(dx / g.width, flick, at, count))
    },
    onPointerCancel: () => {
      gesture.current = null
      setDragging(false)
      setDrag(0)
    },
    onWheel: (e) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? e.currentTarget.clientWidth : 1
      const dx = e.deltaX * unit
      const dy = e.deltaY * unit
      let w = wheel.current
      if (!w) {
        if (count < 2 || Math.abs(dx) < 2 || Math.abs(dx) <= Math.abs(dy)) return
        if (scrollsItself(e.target as Element, e.currentTarget, dx)) return
        flush()
        w = { swipe: new WheelSwipe(e.currentTarget.clientWidth + DECK_GAP, at, count), quiet: 0 }
        wheel.current = w
        setDragging(true)
      }
      const live = w
      window.clearTimeout(live.quiet)
      // The swipe ends when its events stop: momentum included, so it is swallowed whole.
      live.quiet = window.setTimeout(() => {
        wheel.current = null
        if (live.swipe.done) return
        setDragging(false)
        settle(live.swipe.end())
      }, WHEEL_QUIET_MS)
      if (live.swipe.done) return
      const { drag: moved, step } = live.swipe.feed(dx)
      if (step === null) {
        setDrag(moved)
        return
      }
      setDragging(false)
      settle(step)
    },
    onClickCapture: (e) => {
      if (!moved.current) return
      moved.current = false
      e.stopPropagation()
      e.preventDefault()
    }
  }
  return { drag, dragging, handlers, step }
}

/**
 * Whether something between the fingers and the deck can still scroll that
 * way on its own (a wide code block, a row of thumbnails): it keeps the swipe.
 */
function scrollsItself(from: Element, deck: Element, dx: number): boolean {
  if (from.closest(NEVER_WHEEL)) return true
  for (let el: Element | null = from; el && el !== deck; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 1) continue
    const overflow = getComputedStyle(el).overflowX
    if (overflow !== 'auto' && overflow !== 'scroll') continue
    if (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0) return true
  }
  return false
}
