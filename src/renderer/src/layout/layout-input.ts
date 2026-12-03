/**
 * THE FINGER AND THE KEYBOARD ON A LAYOUT VIEW'S CANVAS (layout-run.ts wires it).
 *
 * Pointer events become the gesture machine's samples (layout-gesture.ts);
 * a wheel scrolls the copy locally like a vertical drag; a tap on a field (or
 * the Mac saying a field took the focus right after a tap) opens the phone's
 * keyboard on the proxy (layout-keyboard.ts). Every input that should show on
 * the page is timed until it is drawn (layout-marks.ts).
 */
import type { LayoutUp } from '../../../shared/layout-wire'
import { createGestureMachine, type GestureMachine, type PointerSample } from './layout-gesture'
import { createLayoutKeyboard, type LayoutKeyboard } from './layout-keyboard'
import type { LayoutMarks } from './layout-marks'
import { entryBox, type LayoutView } from './layout-view'

/** An lfocus this soon after a tap opens the keyboard (the tap put the focus there). */
const FOCUS_AFTER_TAP_MS = 1500
/** The phone's scroll goes to the Mac at most this often while it moves (and once when it stops). */
export const LAYOUT_SCROLL_MS = 80

export interface LayoutInput {
  readonly gestures: GestureMachine
  readonly keyboard: LayoutKeyboard
  /** The Mac says whether a field that takes text has the focus. */
  focus(editable: boolean): void
  /** When the phone last sent its scroll (performance.now()). */
  lastScrollSent(): number
  dispose(): void
}

export interface LayoutInputOptions {
  readonly canvas: HTMLCanvasElement
  readonly host: HTMLElement
  readonly view: () => LayoutView | null
  readonly send: (msg: LayoutUp) => void
  readonly nextSeq: () => number
  readonly marks: LayoutMarks
}

export function attachLayoutInput(options: LayoutInputOptions): LayoutInput {
  const { canvas, marks } = options
  let scrollSentAt = Number.NEGATIVE_INFINITY
  let scrollTimer: ReturnType<typeof setTimeout> | null = null
  let tappedAt = Number.NEGATIVE_INFINITY

  const sendScroll = (): void => {
    const view = options.view()
    if (!view) return
    scrollSentAt = performance.now()
    options.send({ t: 'lscroll', y: Math.round(view.scrollY * 100) / 100 })
  }
  const scrolled = (final: boolean): void => {
    if (scrollTimer) clearTimeout(scrollTimer)
    scrollTimer = null
    if (final || performance.now() - scrollSentAt >= LAYOUT_SCROLL_MS) return sendScroll()
    scrollTimer = setTimeout(sendScroll, LAYOUT_SCROLL_MS)
  }

  const gestures = createGestureMachine({
    zoom: () => options.view()?.zoom ?? 1,
    scrollY: () => options.view()?.scrollY ?? 0,
    scrollTo: (y) => void options.view()?.scrollTo(y),
    docPoint: (sample) => {
      const rect = canvas.getBoundingClientRect()
      const view = options.view()
      const cssScale = rect.width > 0 && canvas.clientWidth > 0 ? rect.width / canvas.clientWidth : 1
      const zoom = (view?.zoom ?? 1) * cssScale
      return { x: (sample.clientX - rect.left) / zoom, y: (sample.clientY - rect.top) / zoom + (view?.scrollY ?? 0) }
    },
    roiAt: (p) => options.view()?.rois().find(({ rect }) => p.x >= rect[0] && p.x <= rect[0] + rect[2] && p.y >= rect[1] && p.y <= rect[1] + rect[3]) ?? null,
    hit: (p) => options.view()?.hit(p) ?? null,
    dragGroup: (p) => options.view()?.dragGroup(p) ?? null,
    entryBox: (nid) => {
      const entry = options.view()?.list?.e.find((one) => one.n === nid)
      return entry ? entryBox(entry) : null
    },
    predict: (nids, dx) => options.view()?.predict(nids, dx),
    send: options.send,
    nextSeq: options.nextSeq,
    frame: (run) => {
      const handle = requestAnimationFrame(run)
      return () => cancelAnimationFrame(handle)
    },
    later: (run, ms) => {
      const handle = setTimeout(run, ms)
      return () => clearTimeout(handle)
    },
    scrolled
  })

  const keyboard = createLayoutKeyboard({
    host: options.host,
    send: options.send,
    nextSeq: options.nextSeq,
    onSent: (seq, at) => marks.wait('type', seq, at)
  })

  const sample = (event: PointerEvent): PointerSample => ({ clientX: event.clientX, clientY: event.clientY, timeStamp: event.timeStamp })

  const onDown = (event: PointerEvent): void => {
    if (!options.view()?.list) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // A pointer that is already gone: the gesture still runs from its events.
    }
    gestures.down(sample(event), event.pointerType)
  }
  const onMove = (event: PointerEvent): void => {
    if (!gestures.active()) return
    const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents().map(sample) : []
    gestures.move(sample(event), coalesced)
    const view = options.view()
    if (view && view.renderer && event.pointerType) marks.next('dragLocal', event.timeStamp)
  }
  const onEnd = (event: PointerEvent): void => {
    const end = gestures.up(sample(event), event.type === 'pointercancel')
    if (!end) return
    if (end.kind === 'tap') {
      tappedAt = performance.now()
      const field = end.hit?.h === 't'
      if (!end.roi) marks.wait(field ? 'tapField' : 'tap', end.seq, event.timeStamp)
      if (field) keyboard.open()
      else keyboard.close()
    }
  }
  const onWheel = (event: WheelEvent): void => {
    const view = options.view()
    if (!view?.list) return
    event.preventDefault()
    view.scrollTo(view.scrollY + event.deltaY / view.zoom)
    scrolled(false)
  }

  canvas.style.touchAction = 'none'
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onEnd)
  canvas.addEventListener('pointercancel', onEnd)
  canvas.addEventListener('wheel', onWheel, { passive: false })

  return {
    gestures,
    keyboard,
    focus(editable) {
      if (editable && performance.now() - tappedAt < FOCUS_AFTER_TAP_MS) keyboard.open()
      else if (!editable) keyboard.close()
    },
    lastScrollSent: () => scrollSentAt,
    dispose() {
      if (scrollTimer) clearTimeout(scrollTimer)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onEnd)
      canvas.removeEventListener('pointercancel', onEnd)
      canvas.removeEventListener('wheel', onWheel)
      keyboard.dispose()
    }
  }
}
