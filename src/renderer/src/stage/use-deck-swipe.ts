import { useCallback, useEffect, useRef, useState } from 'react'
import { DECK_GAP, DECK_SETTLE_MS, FLICK_PX_MS, settleStep } from './deck'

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
 */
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
  const [drag, setDrag] = useState(0)
  const [dragging, setDragging] = useState(false)
  const gesture = useRef<Gesture | null>(null)
  const moved = useRef(false)
  const timer = useRef(0)
  const pending = useRef<{ fromKey: string; step: -1 | 1 } | null>(null)
  const settled = useRef(onSettle)
  settled.current = onSettle
  useEffect(() => () => window.clearTimeout(timer.current), [])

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
    onClickCapture: (e) => {
      if (!moved.current) return
      moved.current = false
      e.stopPropagation()
      e.preventDefault()
    }
  }
  return { drag, dragging, handlers, step }
}
