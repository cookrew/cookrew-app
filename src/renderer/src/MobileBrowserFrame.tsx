import { cookrew } from './api'
import { remoteBarControl, UseOverlay } from './use/UseOverlay'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CrIcon } from './icons'
import {
  FRAME_POLL_MS,
  createFramePoller,
  fitContain,
  frameSrc,
  shouldPollFrame
} from './browser-frame'
import {
  buttonName,
  emptyTouchGesture,
  fieldAt,
  keyMsg,
  pasteMsg,
  frameSource,
  inputWithFrameSeq,
  mobileViewportPreference,
  modsOf,
  moveMsg,
  pinchMsg,
  pinchScaleFromWheel,
  pointerMsg,
  releaseTouchGesture,
  streamSurfaceState,
  updateTouchGesture,
  viewToFramePoint,
  wheelDeltaPx,
  wheelMsg,
  type CastInputMsg,
  type FieldMode,
  type StreamSurfaceState,
  type StreamTouchPointer
} from './browser-stream'
import { currentClient, useBrowserStream } from './useBrowserStream'
import { useSteadyAsk } from './use-steady-ask'
import { askMode } from './viewport-steady'
import { NO_ZOOM, panZoom, pinchZoom, type FrameZoom } from './frame-zoom'
import { hitArea, pictureFit, remoteLayout, ROW_HEIGHT_GUESS } from './use/remote-layout'
import { onFrameControl } from './use/RemotePanel'
import { thumbStore, useThumb } from './activity-thumb-store'
import { zoomStore } from './zoom/zoom-store'
import { handOffPicture, shouldHandOff } from './browser-poster'
import { useRemoteKeyboard } from './useRemoteKeyboard'
import { FramePainter } from './frame-painter'
import { pressMark, pressMoved, type PressMark } from './press-mark'
import { createInputPump } from './input-pump'
import { useGestureLead, type GestureLead } from './use-gesture-lead'
import { RemoteKeyBar } from './RemoteKeyBar'
import { LONG_PRESS_MS, stillHolding, type HoldStart } from './touch-select'
import { readClipboardText, writeClipboardLater, writeClipboardText } from './clipboard'

/** A touch that moved less than this (view px), and let go sooner than TAP_MS, is a tap. */
/**
 * DOES THE PICTURE MOVE BEFORE THE PAGE DOES? No (owner, 2026-11-30: "想要画面完全不动
 * 的老行为"). The gesture lead (use-gesture-lead.ts) slides the last picture with the
 * finger, which reads as responsive only when frames come fast; at 3-4 fps it moved
 * the page ahead of what had arrived. With this off the picture changes only when a
 * frame does, as it did before 11-06, and a scroll never shows moved-blank content.
 */
const LEAD_MOVES_THE_PICTURE = false

const TAP_SLOP_PX = 12
const TAP_MS = 650
/** The page's own focus may raise the keyboard this long after a tap (Android allows it; iOS ignores it). */
const FOCUS_RAISE_WINDOW_MS = 2500
/** Right after a raise, a stale "nothing focused" report must not close it again. */
const RAISE_GRACE_MS = 700
/** How long a Copy waits for the page to say what it copied. */
const COPY_WAIT_MS = 1500
const CTRL = 2

/**
 * Shared LIVE browser viewport for phone and desktop. In headless mode, both
 * clients render and drive the same CDP screencast and fail closed on neutral
 * loading/unavailable surfaces. Only the flag-off phone path uses /thumb.
 */
export function MobileBrowserFrame({
  browserId,
  open,
  streamEnabled,
  desktopStreamToken,
  fallback = 'thumb',
  phoneScreen = false,
  actions
}: {
  browserId: string
  /** True while this browser pane is zoomed open (stream/poll only then). */
  open: boolean
  /** Resolved main/remote capability; false never opens the stream socket. */
  streamEnabled: boolean
  /** Per-process credential for native Electron; always null on the phone. */
  desktopStreamToken: string | null
  /** Flag-off phone uses /thumb; headless clients use a neutral fallback. */
  fallback?: 'thumb' | 'loading'
  phoneScreen?: boolean
  /**
   * Page-level actions (open in browser) joined to the frame's own controls in
   * one floating cluster — the parent owns them because it knows the active
   * tab's url.
   */
  actions?: React.ReactNode
}): React.JSX.Element {
  const [seq, setSeq] = useState(0) // /thumb cache-buster (fallback mode)
  const [loaded, setLoaded] = useState(false)
  const [paintedRevision, setPaintedRevision] = useState<number | null>(null)
  const [view, setView] = useState({ w: 0, h: 0 })
  const [natural, setNatural] = useState({ w: 0, h: 0 })
  const [frameZoom, setFrameZoom] = useState<FrameZoom>(NO_ZOOM)
  /** The remote bar's row, as measured: its band is this tall (remote-layout.ts). */
  const [barHeight, setBarHeight] = useState(ROW_HEIGHT_GUESS)
  // Read at mount, not after: the first viewport offer must already say phone or desktop.
  const [coarsePointer, setCoarsePointer] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  )
  /** The canvas holds a picture from this open (it survives a reconnect). */
  const [hasPicture, setHasPicture] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const paintedFrameSeq = useRef<number | null>(null)
  const leadRef = useRef<GestureLead | null>(null)
  /**
   * The painted frame's own pixel size, set in the same breath as its seq:
   * input is mapped against exactly the frame the server will map it back
   * with (its context is per seq), never against a size React has not caught
   * up with yet.
   */
  const paintedSize = useRef({ w: 0, h: 0 })
  /**
   * THE CARD'S OWN PICTURE, read here for two reasons and fetched for neither.
   * It is the POSTER under the status chip while the stream has no decoded
   * frame (connecting, stalled, unavailable — over the relay, always); and it
   * is where the last painted live frame goes at zoom-out, so the card keeps
   * the picture the owner was just looking at instead of the poll's last
   * guess (browser-poster.ts).
   */
  const poster = useThumb(browserId)
  /** The last painted live frame's JPEG: the card's picture at zoom-out. */
  /** The last painted picture: its JPEG, or the canvas itself when it came as H.264 and has no JPEG. */
  const lastPaintedRef = useRef<Blob | HTMLCanvasElement | null>(null)
  const wasOpenRef = useRef(open)
  const mobilePreference = mobileViewportPreference(view.w, coarsePointer)
  // A fine pointer has a keyboard: its keys come as keys, not a soft keyboard's input.
  const desktopInput = !coarsePointer
  // NO SCALE FROM HERE. 11-03: headless screencast ignored deviceScaleFactor,
  // so a 2x ask made frames alternate 1x/2x. 11-24: card Chrome is launched
  // with its scale forced (headless-chrome.ts · CAST_SCALE_CEILING) and frames
  // follow each ask; a phone asks its own pixel ratio, held to what the Mac
  // allows it (useBrowserStream.ts · viewportAsk). The desktop stays at 1x.
  const scale = 1
  // THE ASK IS NOT THE BOX on a phone (viewport-steady.ts, 11-26): the page's width at the box's
  // shape, and a height within ASK_HEIGHT_SLACK_PX of the last ask is not asked again, so hosts of
  // nearly the same shape share one page size and moving between them does not restart its encoder.
  // A host of another shape (a half panel against the full view) is still one resize. The box fits
  // the picture, below.
  const ask = useSteadyAsk(boxRef, view, askMode(currentClient(), coarsePointer))
  const stream = useBrowserStream(
    browserId,
    open,
    streamEnabled,
    desktopStreamToken,
    {
      width: ask.width,
      height: ask.height,
      mobile: mobilePreference,
      ...(scale > 1 ? { scale } : {})
    },
    // A touch viewer asks where the page's text fields are, so a tap on one
    // raises the keyboard (page-fields.ts).
    { watchFields: !desktopInput }
  )
  const streaming = frameSource(stream.status) === 'stream'

  // Observers still see and drive the shared frame. The viewport owner controls
  // layout fit only; input requires a decoded, live frame at the current revision.
  const streamFrameLoaded = paintedRevision !== null && paintedRevision === stream.frameRevision
  const frameReady = streaming && stream.live && stream.hasFrame && streamFrameLoaded
  // A use card whose device refuses input (a Mac nobody may drive, a camera)
  // is watched only: no pointer handlers that would send into a void.
  const interactive = frameReady && !stream.reconnecting && stream.canDrive && (stream.deviceStatus?.input ?? true)
  const sendFrameInput = useCallback((msg: CastInputMsg): void => {
    const frameSeq = paintedFrameSeq.current
    if (frameSeq !== null) stream.send(inputWithFrameSeq(msg, frameSeq))
  }, [stream.send])
  // Keyboard bridge: the stream is a picture, so a hidden field takes the keys.
  // Desktop: focused by the first click into the page. Phone: the ⌨ button
  // focuses it within the tap gesture (the only way iOS shows the keyboard).
  const kbd = useRemoteKeyboard(stream.send, desktopInput ? 'desktop' : 'touch')
  const kbdRef = useRef(kbd)
  kbdRef.current = kbd
  const tapStart = useRef<{ x: number; y: number; at: number } | null>(null)
  /** The press ring under the finger, if one is showing (press-mark.ts): a scroll or a pinch takes it away. */
  const press = useRef<PressMark | null>(null)
  const lastTapAt = useRef(0)
  const raisedAt = useRef(0)
  const [fieldMode, setFieldMode] = useState<FieldMode>('text')
  // Words typed for one field are not shown under another's rules: a password stays dots.
  const { clearTyped } = kbd
  useEffect(() => clearTyped(), [fieldMode, clearTyped])
  /** A short word on the frame: "Copied", "Nothing selected". */
  const [note, setNote] = useState<string | null>(null)
  /** A copy this phone could not write without a tap (iOS), offered as one. */
  const [localOffer, setLocalOffer] = useState<string | null>(null)
  const copyOffer = localOffer ?? stream.copyOffer
  useEffect(() => {
    if (note === null) return
    const timer = setTimeout(() => setNote(null), 1800)
    return () => clearTimeout(timer)
  }, [note])

  useEffect(() => {
    // The zoom-out EDGE: the last painted live frame becomes the card's
    // picture — once, here, never per frame. Read before the reset below
    // forgets it.
    if (shouldHandOff({ wasOpen: wasOpenRef.current, open, painted: lastPaintedRef.current !== null, computer: stream.deviceStatus?.use === 'computer' })) {
      handOffPicture(thumbStore, browserId, lastPaintedRef.current as Blob | HTMLCanvasElement)
    }
    wasOpenRef.current = open
    lastPaintedRef.current = null
    paintedFrameSeq.current = null
    paintedSize.current = { w: 0, h: 0 }
    setPaintedRevision(null)
    setHasPicture(false)
    setFrameZoom(NO_ZOOM)
    if (!open) {
      setLoaded(false)
      setNatural({ w: 0, h: 0 })
    }
  }, [open, browserId])

  // Unmounted while open — the layer took the frame down with the zoom, so
  // the edge above never ran. Same hand-off, from the cleanup.
  useEffect(
    () => () => {
      if (wasOpenRef.current && lastPaintedRef.current !== null) {
        handOffPicture(thumbStore, browserId, lastPaintedRef.current)
      }
    },
    [browserId]
  )

  // The canvas keeps its picture across line changes. Input is separately
  // gated on the revision that actually reached the painter, not on receipt.

  // THE PAINTER: frames go from the stream to the canvas without React.
  // Only the frame's size and "painted at this revision" ever re-render.
  const { subscribeFrames, subscribeBeats, latestFrame, receipt } = stream
  // The same picture again: the line is alive, and input may be bound to this seq.
  useEffect(
    () =>
      subscribeBeats((seq) => {
        if (paintedFrameSeq.current !== null) paintedFrameSeq.current = seq
        if (boxRef.current) boxRef.current.dataset.lastFrameAt = String(Date.now())
      }),
    [subscribeBeats]
  )
  useEffect(() => {
    const canvas = canvasRef.current
    if (!open || !canvas) return
    const painter = new FramePainter(canvas, {
      onPainted: (frame) => {
        receipt(frame.seq, true)
        paintedFrameSeq.current = frame.seq
        paintedSize.current = { w: frame.width, h: frame.height }
        lastPaintedRef.current = frame.blob ?? canvas
        leadRef.current?.painted(frame.scrollY ?? null, frame.pageScale ?? null)
        const box = boxRef.current
        if (box) {
          // Probe-facing, set here rather than rendered: per frame, never a render.
          box.dataset.frameSeq = String(frame.seq)
          box.dataset.lastFrameAt = String(Date.now())
        }
        setNatural((current) =>
          current.w === frame.width && current.h === frame.height ? current : { w: frame.width, h: frame.height }
        )
        setPaintedRevision(frame.revision)
        setHasPicture(true)
      },
      onSkipped: (seq) => receipt(seq)
    })
    const pending = latestFrame()
    if (pending) painter.push(pending)
    const unsubscribe = subscribeFrames((frame) => painter.push(frame))
    return () => {
      unsubscribe()
      painter.dispose()
    }
  }, [open, browserId, subscribeFrames, latestFrame, receipt])


  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(pointer: coarse)')
    const update = (): void => setCoarsePointer(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  // Measure the view box so either source fit-scales (letterbox) into it.
  useEffect(() => {
    const el = boxRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const commit = (width: number, height: number): void => {
      const next = { w: Math.round(width), h: Math.round(height) }
      setView((current) => (current.w === next.w && current.h === next.h ? current : next))
    }
    const measure = (): void => commit(el.clientWidth, el.clientHeight)
    // Commit on the NEXT frame, not inside the observation cycle. setView here
    // re-renders and relays out the frame, which the observer then sees as a
    // fresh resize before the cycle closes — "ResizeObserver loop completed
    // with undelivered notifications", once per frame while the overlay rect
    // tracks a zoom. It converged (commit no-ops on an unchanged size) but paid
    // an extra layout pass every frame of the animation to get there.
    let frame = 0
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (rect) commit(rect.width, rect.height)
        else measure()
      })
    })
    ro.observe(el)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [])

  // LEGACY FLAG-OFF poll: the /thumb refetch loop, gated on open + visible so
  // a closed/occluded phone view stops fetching. Headless mode never enters it.
  useEffect(() => {
    if (fallback !== 'thumb' || streaming) return
    const poller = createFramePoller(() => setSeq((s) => s + 1), FRAME_POLL_MS)
    const sync = (): void => {
      if (shouldPollFrame({ open, hidden: document.hidden })) poller.start()
      else poller.stop()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      poller.stop()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [fallback, streaming, open])

  // Both sources report their pixel size — the stream's on the canvas, the
  // thumb's via the <img> — used as the letterbox + input-coord basis.
  // A computer's screen zooms HERE, on the viewer: it is the only way to read a
  // Mac on a phone, and it moves the rect every mapping already reads.
  const computerCard = stream.deviceStatus?.use === 'computer'
  // Its bar has a band of its own, in both modes, and the picture fits what is left:
  // no pixel of a screen someone can drive is ever under Cookrew's controls.
  const layout = remoteLayout(view, natural, computerCard && remoteBarControl(stream.deviceStatus) ? barHeight : null)
  const area = { w: layout.area.width, h: layout.area.height }
  const origin = { x: layout.area.left, y: layout.area.top }
  // The letterbox in AREA coordinates: zoom works there, so a picture panned to its edge stops at the band.
  const baseFit = fitContain(natural.w, natural.h, area.w, area.h)
  // Held inside the area on every render: a phone turned sideways moves its edges.
  const fit = computerCard ? pictureFit(layout, natural, frameZoom) : { ...baseFit, left: baseFit.left + origin.x, top: baseFit.top + origin.y }
  const banded = computerCard && layout.band !== null
  const zoomRef = useRef({ fit: baseFit, view: area, origin, control: false })
  zoomRef.current = { fit: baseFit, view: area, origin, control: interactive }
  /** Leaving the card is what ends a viewer: the stream closes as it goes. */
  const endSession = (): void => {
    if (phoneScreen) {
      // End now, rather than waiting out the disconnect grace. If transport
      // is already gone, the server's viewer lease still handles cleanup.
      void cookrew().remoteControl?.({ card: browserId, on: false, endSession: true }).catch(() => undefined)
    }
    zoomStore.back('pane')
  }
  // A screen that went blind leaves nothing behind to become the card's picture.
  const blind = stream.deviceStatus?.remote !== undefined
  useEffect(() => {
    if (!blind) return
    lastPaintedRef.current = null
    thumbStore.delete(browserId)
  }, [blind, browserId])

  // Headless: the live canvas, else the card's picture as the poster, else
  // nothing. The legacy flag-off phone keeps its own /thumb poll while open.
  // Reconnecting keeps the last picture: a dropped line is a chip, not a blank card.
  const holdingFrame = stream.reconnecting && hasPicture
  const canvasShown = (streaming || holdingFrame) && hasPicture
  const imgSrc =
    streaming || holdingFrame
      ? null
      : fallback === 'thumb'
        ? open
          ? frameSrc(browserId, seq)
          : null
        : (poster ?? null)
  // In stream mode the placeholder shows until the view is genuinely live, so a
  // frozen frame reads as "connecting…", not an interactive surface. Headless
  // with a poster: the picture shows and the status chip says the state — the
  // glyph would only cover the one thing worth looking at.
  const showPlaceholder = holdingFrame
    ? false
    : streaming
      ? !frameReady && !(stream.deviceStatus !== null && hasPicture)
      : fallback === 'loading' ? poster === undefined : !loaded
  const surfaceState = streamSurfaceState({
    open,
    status: stream.status,
    frameLoaded: streamFrameLoaded,
    live: stream.live,
    fallback,
    reconnecting: stream.reconnecting,
    hasPicture
  })
  // A use card's device that is offline on purpose is not "loading": say what it is.
  const statusText =
    stream.deviceStatus?.state === 'offline' && !stream.live
      ? 'device offline'
      : stream.deviceStatus?.state === 'connecting' && !stream.live
        ? 'connecting to the device'
        : streamStatusText(surfaceState, stream)
  // Fitting the viewport means nothing on a machine's screen: nobody reshapes a Mac from here.
  const showControl = streaming && stream.controlAvailable && !computerCard
  const controlDisabled = stream.agentHeld || stream.transitioning
  const controlLabel = stream.agentHeld
    ? 'Viewport fit is held while the agent is driving'
    : stream.transitioning
      ? 'Browser viewport fit is changing'
      : stream.isOwner
        ? 'Release viewport fit'
        : 'Fit browser to this view'

  // THE PAGE'S FOCUS, on a phone: a field that loses focus closes the keyboard
  // a tap on it raised; a field the page focuses itself, right after a tap,
  // raises it (Android lets a focus that close to a gesture show the keyboard).
  const { subscribeFields } = stream
  useEffect(() => {
    if (desktopInput) return
    let closing: ReturnType<typeof setTimeout> | null = null
    const unsubscribe = subscribeFields((fields) => {
      const keys = kbdRef.current
      if (fields.focus.editable) {
        if (closing) clearTimeout(closing)
        closing = null
        setFieldMode(fields.focus.mode)
        if (!keys.open && Date.now() - lastTapAt.current < FOCUS_RAISE_WINDOW_MS) {
          keys.raise({ mode: fields.focus.mode, auto: true })
          raisedAt.current = Date.now()
        }
        return
      }
      if (!keys.open || !keys.auto || Date.now() - raisedAt.current < RAISE_GRACE_MS) return
      if (closing) clearTimeout(closing)
      closing = setTimeout(() => {
        closing = null
        if (kbdRef.current.auto) kbdRef.current.close()
      }, 250)
    })
    return () => {
      unsubscribe()
      if (closing) clearTimeout(closing)
    }
  }, [desktopInput, subscribeFields])

  // ---- clipboard, both ways ----
  /** Copy what is selected on the page onto THIS device, written inside the tap (clipboard.ts). */
  const copyFromPage = (): void => {
    const copied = stream.expectCopy(COPY_WAIT_MS)
    stream.send(keyMsg('c', 'KeyC', CTRL))
    void writeClipboardLater(copied).then(({ text, ok }) => {
      if (ok) setNote('Copied')
      else if (text) setLocalOffer(text)
      else setNote('Nothing selected')
    })
  }
  /** This device's clipboard into the page's field, as a paste the page sees. */
  const pasteIntoPage = (): void => {
    void readClipboardText().then((text) => {
      const msg = text ? pasteMsg(text) : null
      if (msg) stream.send(msg)
      else setNote(text === null ? 'This phone will not share its clipboard here' : 'The clipboard is empty')
    })
  }
  const takeCopyOffer = (): void => {
    const text = copyOffer
    if (text === null) return
    void writeClipboardText(text).then((ok) => setNote(ok ? 'Copied' : 'Could not copy'))
    setLocalOffer(null)
    stream.clearCopyOffer()
  }

  /**
   * A TAP ON A TEXT FIELD RAISES THE KEYBOARD. Decided here, synchronously, in
   * the touch's own handler — the only place iOS will show a keyboard for a
   * focus — against where the page last said its fields are.
   */
  /** A touch on the frame's own controls (or the bar, portaled but still a React child) is not a tap on the page. */
  const onControl = (e: React.TouchEvent): boolean =>
    onFrameControl(e.target)
  const onTouchStart = (e: React.TouchEvent): void => {
    if (onControl(e)) {
      tapStart.current = null
      return
    }
    if (e.touches.length === 1) selectedThisTouch.current = false
    const touch = e.touches.length === 1 ? e.touches[0] : null
    tapStart.current = touch ? { x: touch.clientX, y: touch.clientY, at: Date.now() } : null
  }
  /** The tap landed, said here and now: the page's own answer is a round trip away. */
  const showTap = (clientX: number, clientY: number): void => {
    const box = boxRef.current
    if (!box || stream.direct) return
    const r = box.getBoundingClientRect()
    const ring = document.createElement('span')
    ring.className = 'browser-tap-ring'
    ring.style.left = `${clientX - r.left}px`
    ring.style.top = `${clientY - r.top}px`
    ring.addEventListener('animationend', () => ring.remove())
    box.append(ring)
  }
  const onTouchEnd = (e: React.TouchEvent): void => {
    const start = tapStart.current
    tapStart.current = null
    if (selectedThisTouch.current) return // a selection, not a tap on a field
    if (!interactive || desktopInput || !start || e.touches.length > 0 || e.changedTouches.length !== 1) return
    const touch = e.changedTouches[0]
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_SLOP_PX || Date.now() - start.at > TAP_MS) return
    lastTapAt.current = Date.now()
    showTap(touch.clientX, touch.clientY)
    const point = framePointAt(touch.clientX, touch.clientY)
    const fields = stream.latestFields()
    if (!point || !fields || fields.revision !== stream.frameRevision) return
    const field = fieldAt(fields, point)
    if (!field) return
    const r = boxRef.current?.getBoundingClientRect()
    setFieldMode(field.mode)
    kbd.raise({ mode: field.mode, auto: true, at: r ? { x: touch.clientX - r.left, y: touch.clientY - r.top } : undefined })
    raisedAt.current = Date.now()
  }

  // ---- input forwarding (stream mode only): map view point → FRAME px, then send
  // the compact `t`-tagged message; Forge maps FRAME px → page px + whitelists. ----
  const touchGesture = useRef(emptyTouchGesture())
  const mousePointerId = useRef<number | null>(null)
  const mouseLastPoint = useRef<{ x: number; y: number } | null>(null)
  const mouseButton = useRef<number>(0)
  // Moves, wheels and pinch steps arrive faster than a frame; one of each goes
  // per animation frame, and a click flushes what is pending before it.
  const [pump] = useState(() => createInputPump(sendFrameInput))
  pump.retarget(sendFrameInput)
  useEffect(() => () => pump.cancel(), [pump])
  // THE PICTURE LEADS THE FINGER on a web page seen through a socket; a device's
  // own screen answers for itself, and the desktop's port has no lag to hide.
  const leadView = (): { fitWidth: number; deviceWidth: number } => ({
    fitWidth: fit.width,
    deviceWidth: stream.effectiveViewport?.width ?? natural.w
  })
  const flingPoint = useRef<{ x: number; y: number } | null>(null)
  const gestureLead = useGestureLead(canvasRef, LEAD_MOVES_THE_PICTURE && interactive && !desktopInput && !stream.direct && stream.deviceStatus === null, leadView, (viewDelta) => {
    const point = flingPoint.current
    const { fitWidth, deviceWidth } = leadView()
    if (point && fitWidth > 0) pump.wheel(point, 0, (-viewDelta * deviceWidth) / fitWidth, 0)
  })
  leadRef.current = gestureLead

  // PRESS AND HOLD SELECTS (touch-select.ts): the held finger becomes a mouse
  // that double-pressed, so the word is selected and a drag extends it.
  const holdStart = useRef<HoldStart | null>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selecting = useRef<{ pointerId: number; last: { x: number; y: number } } | null>(null)
  /** This touch became a selection: its lift is not a tap (no keyboard raised). */
  const selectedThisTouch = useRef(false)
  const stopHold = (): void => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = null
    holdStart.current = null
  }
  useEffect(() => () => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
  }, [])
  const startSelecting = (): void => {
    const start = holdStart.current
    stopHold()
    const gesture = touchGesture.current
    const contact = gesture.contacts[0]
    if (!start || gesture.contacts.length !== 1 || !contact || contact.pointerId !== start.pointerId) return
    touchGesture.current = emptyTouchGesture()
    leadRef.current?.cancel()
    sendFrameInput({ t: 'touchcancel' })
    const point = { x: contact.x, y: contact.y }
    selecting.current = { pointerId: start.pointerId, last: point }
    selectedThisTouch.current = true
    sendFrameInput(pointerMsg('down', point, 2))
    if (typeof navigator.vibrate === 'function') navigator.vibrate(12)
  }

  // If freshness disappears mid-gesture, release every remote contact before
  // input is disabled so Chromium is never left with a stuck mouse or touch.
  useEffect(() => {
    if (interactive) return
    pump.cancel()
    stopHold()
    const held = selecting.current
    selecting.current = null
    if (held) sendFrameInput(pointerMsg('up', held.last, 2))
    const touches = touchGesture.current
    const touchRelease = releaseTouchGesture(touches)
    touchGesture.current = emptyTouchGesture()
    for (const contact of touches.contacts) {
      if (boxRef.current?.hasPointerCapture?.(contact.pointerId)) {
        boxRef.current.releasePointerCapture(contact.pointerId)
      }
    }
    if (touchRelease) sendFrameInput(touchRelease.message)

    const pointerId = mousePointerId.current
    mousePointerId.current = null
    if (pointerId !== null && boxRef.current?.hasPointerCapture?.(pointerId)) {
      boxRef.current.releasePointerCapture(pointerId)
    }
    if (pointerId !== null && mouseLastPoint.current) {
      sendFrameInput(pointerMsg('up', mouseLastPoint.current, 1, { button: buttonName(mouseButton.current) }))
    }
  }, [interactive, sendFrameInput, pump])

  /** A view point is on the picture itself, not on the bar, its band or a margin (remote-layout.ts · hitArea). */
  const onPicture = (clientX: number, clientY: number): boolean => {
    const r = boxRef.current?.getBoundingClientRect()
    return r !== undefined && hitArea(layout, fit, { x: clientX - r.left, y: clientY - r.top }) === 'picture'
  }
  const framePointAt = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const box = boxRef.current
    if (!box || natural.w <= 0) return null
    const r = box.getBoundingClientRect()
    const size = streaming && paintedSize.current.w > 0 ? paintedSize.current : natural
    return viewToFramePoint(clientX - r.left, clientY - r.top, fit, size.w, size.h)
  }
  const framePoint = (e: React.PointerEvent): { x: number; y: number } | null => framePointAt(e.clientX, e.clientY)
  const touchPoint = (e: React.PointerEvent): StreamTouchPointer | null => {
    const point = framePoint(e)
    return point ? { pointerId: e.pointerId, ...point } : null
  }
  /** Desktop: the keys follow the click, with the IME's window where the click was. */
  const takeKeys = (e: React.PointerEvent): void => {
    if (!desktopInput) return
    const r = boxRef.current?.getBoundingClientRect()
    kbd.focusAt(r ? e.clientX - r.left : 0, r ? e.clientY - r.top : 0)
  }
  const onPointerDown = (e: React.PointerEvent): void => {
    if (!interactive) return
    // A press on the frame's own controls is theirs: captured here, its click
    // would land on the frame (and the page under it), never on the control.
    if (onFrameControl(e.target)) return
    if (e.pointerType === 'touch') {
      if (mousePointerId.current !== null) return
      const point = touchPoint(e)
      if (!point) return
      const update = updateTouchGesture(touchGesture.current, 'start', point)
      if (!update) return // At most two active touch pointers.
      e.preventDefault()
      // No focus move: the key field keeps the keyboard up while the page is tapped.
      touchGesture.current = update.state
      e.currentTarget.setPointerCapture(e.pointerId)
      sendFrameInput(update.message)
      // The first finger's press is shown here at once; the page's answer is a round trip away.
      // A second finger makes it a pinch, not a tap: the ring goes.
      press.current?.cancel()
      press.current = update.state.contacts.length === 1 && !stream.direct && boxRef.current ? pressMark(boxRef.current, e.clientX, e.clientY) : null
      gestureLead.down(e.pointerId, e.clientX, e.clientY)
      flingPoint.current = point
      // One finger on a web page may become a selection; a second is a pinch.
      // A device's screen (a use card) keeps its own touch.
      if (update.state.contacts.length === 1 && stream.deviceStatus === null) {
        stopHold()
        holdStart.current = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY }
        holdTimer.current = setTimeout(startSelecting, LONG_PRESS_MS)
      } else stopHold()
      return
    }

    if (mousePointerId.current !== null || touchGesture.current.contacts.length > 0) return
    const point = framePoint(e)
    if (!point) return
    e.preventDefault()
    // A click mid-composition commits it where it was being typed, first —
    // never into the field the click is about to focus.
    kbd.endComposition()
    takeKeys(e)
    mousePointerId.current = e.pointerId
    mouseLastPoint.current = point
    mouseButton.current = e.button
    e.currentTarget.setPointerCapture(e.pointerId)
    pump.flush()
    // e.detail is the click multiplicity — a double-click carries 2 so the page
    // can select a word (3 = triple → select line/all).
    sendFrameInput(pointerMsg('down', point, e.detail, { button: buttonName(e.button), mods: modsOf(e) }))
    // A left click is shown at once; a drag takes the ring away as it starts (onPointerMove).
    press.current?.cancel()
    press.current = e.button === 0 && !stream.direct && boxRef.current ? pressMark(boxRef.current, e.clientX, e.clientY) : null
  }
  const onPointerMove = (e: React.PointerEvent): void => {
    if (!interactive) return
    // Past tap slop it is a scroll or a drag, and the picture moves with it: no ring left behind.
    if (press.current && pressMoved(press.current, e.clientX, e.clientY, TAP_SLOP_PX)) {
      press.current.cancel()
      press.current = null
    }
    const held = selecting.current
    if (held && held.pointerId === e.pointerId) {
      const point = framePoint(e)
      if (!point) return
      held.last = point
      pump.move(moveMsg(point, 1))
      return
    }
    if (holdStart.current && !stillHolding(holdStart.current, e.pointerId, e.clientX, e.clientY)) stopHold()
    if (touchGesture.current.contacts.some((contact) => contact.pointerId === e.pointerId)) {
      const point = touchPoint(e)
      if (!point) return
      const update = updateTouchGesture(touchGesture.current, 'move', point)
      if (!update) return
      touchGesture.current = update.state
      sendFrameInput(update.message)
      gestureLead.move(e.pointerId, e.clientX, e.clientY)
      flingPoint.current = point
      return
    }
    if (e.pointerType === 'touch') return
    const dragging = e.pointerId === mousePointerId.current
    // Not pressed: a HOVER, so menus open, links underline and tooltips show.
    if (!dragging && mousePointerId.current !== null) return
    // A hover off the picture (the bar, its band, a margin) is not the machine's: mapped, it
    // would be clamped onto the screen's edge and move its pointer there (hot corners, menu bar).
    if (!dragging && computerCard && !onPicture(e.clientX, e.clientY)) return
    const point = framePoint(e)
    if (!point) return
    if (dragging) mouseLastPoint.current = point
    pump.move(moveMsg(point, dragging ? e.buttons : 0, modsOf(e)))
  }
  const onPointerUp = (e: React.PointerEvent): void => {
    // Before the gesture's own bookkeeping, which forgets both fingers at the first lift.
    gestureLead.up(e.pointerId)
    if (holdStart.current?.pointerId === e.pointerId) stopHold()
    const held = selecting.current
    if (held && held.pointerId === e.pointerId) {
      selecting.current = null
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      pump.flush()
      sendFrameInput(pointerMsg('up', framePoint(e) ?? held.last, 2))
      return
    }
    const contact = touchGesture.current.contacts.find((point) => point.pointerId === e.pointerId)
    if (contact) {
      const point = touchPoint(e) ?? contact
      const contacts = touchGesture.current.contacts
      const update = updateTouchGesture(touchGesture.current, 'end', point)
      if (update) {
        touchGesture.current = update.state
        sendFrameInput(update.message)
      }
      for (const active of contacts) {
        if (e.currentTarget.hasPointerCapture?.(active.pointerId)) {
          e.currentTarget.releasePointerCapture(active.pointerId)
        }
      }
      return
    }

    if (e.pointerId !== mousePointerId.current) return
    mousePointerId.current = null
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const point = framePoint(e) ?? mouseLastPoint.current
    pump.flush()
    if (point) {
      sendFrameInput(pointerMsg('up', point, e.detail, { button: buttonName(mouseButton.current), mods: modsOf(e) }))
    }
  }
  /**
   * Scroll is forwarded to the remote page, so the local surface must NOT also
   * scroll — which means preventDefault has to actually land.
   *
   * React registers `wheel` on its root as a PASSIVE listener, so calling
   * preventDefault from an onWheel prop is silently ignored and logs "Unable to
   * preventDefault inside passive event listener invocation" for every tick of
   * the wheel. This attaches the real thing with { passive: false } instead.
   *
   * Held in a ref and attached once: the handler closes over fit/natural/stream,
   * which change on almost every render, and re-registering a wheel listener
   * that often is its own problem.
   *
   * A TRACKPAD PINCH arrives as ctrl+wheel (Chromium's convention): it zooms
   * the page (Input.synthesizePinchGesture) instead of scrolling it — a ctrl
   * wheel forwarded as a wheel only scrolled. Two-finger swipes carry dx too.
   */
  const onWheelRef = useRef<(e: WheelEvent) => void>(() => {})
  onWheelRef.current = (e: WheelEvent): void => {
    // Native, so the bar's own stopPropagation never reaches here: a wheel on Cookrew's controls is theirs.
    if (onFrameControl(e.target)) {
      // A pinch on the bar would zoom the whole app instead.
      if (e.ctrlKey) e.preventDefault()
      return
    }
    if (computerCard && e.ctrlKey) {
      // A trackpad pinch zooms the picture, not the Mac.
      e.preventDefault()
      const r = boxRef.current?.getBoundingClientRect()
      const at = { x: e.clientX - (r?.left ?? 0) - origin.x, y: e.clientY - (r?.top ?? 0) - origin.y }
      setFrameZoom((zoom) => pinchZoom(zoom, baseFit, area, pinchScaleFromWheel(e.deltaY), at))
      return
    }
    if (!interactive) return
    const p = framePointAt(e.clientX, e.clientY)
    if (!p) return
    e.preventDefault()
    if (e.ctrlKey) {
      pump.pinch(p, pinchScaleFromWheel(e.deltaY))
      return
    }
    const { dx, dy } = wheelDeltaPx(e, view.h)
    pump.wheel(p, dx, dy, modsOf(e))
  }
  // Two fingers zoom and move the picture, always; one finger moves it while it
  // is only being watched. Native and not passive, so the page itself stays put.
  useEffect(() => {
    const box = boxRef.current
    if (!box || !computerCard) return
    let pinch: { distance: number; x: number; y: number } | null = null
    let drag: { x: number; y: number } | null = null
    const onControl = (e: TouchEvent): boolean => onFrameControl(e.target)
    const pairOf = (e: TouchEvent): { distance: number; x: number; y: number } => {
      const [a, b] = [e.touches[0], e.touches[1]]
      const r = box.getBoundingClientRect()
      return { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }
    }
    const start = (e: TouchEvent): void => {
      if (onControl(e)) return
      if (e.touches.length === 2) {
        pinch = pairOf(e)
        drag = null
      } else if (e.touches.length === 1 && !zoomRef.current.control) drag = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    }
    const move = (e: TouchEvent): void => {
      const { fit: base, view: size, origin: at } = zoomRef.current
      if (pinch && e.touches.length === 2) {
        e.preventDefault()
        const now = pairOf(e)
        const was = pinch
        pinch = now
        const centre = { x: now.x - at.x, y: now.y - at.y }
        setFrameZoom((zoom) => panZoom(pinchZoom(zoom, base, size, was.distance > 0 ? now.distance / was.distance : 1, centre), base, size, now.x - was.x, now.y - was.y))
      } else if (drag && e.touches.length === 1) {
        e.preventDefault()
        const touch = e.touches[0]
        const was = drag
        drag = { x: touch.clientX, y: touch.clientY }
        setFrameZoom((zoom) => panZoom(zoom, base, size, touch.clientX - was.x, touch.clientY - was.y))
      }
    }
    const end = (e: TouchEvent): void => {
      if (e.touches.length < 2) pinch = null
      if (e.touches.length === 0) drag = null
    }
    box.addEventListener('touchstart', start, { passive: true })
    box.addEventListener('touchmove', move, { passive: false })
    box.addEventListener('touchend', end)
    box.addEventListener('touchcancel', end)
    return () => {
      box.removeEventListener('touchstart', start)
      box.removeEventListener('touchmove', move)
      box.removeEventListener('touchend', end)
      box.removeEventListener('touchcancel', end)
    }
  }, [computerCard])
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (e: WheelEvent): void => onWheelRef.current(e)
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [])

  // A word after a copy stands in the bar's row, not on a screen someone may be driving.
  // In a band they take the status's place in the bar instead: never on the picture, never on the bar's buttons.
  const barNotice = !banded ? null : copyOffer !== null ? (
    <button type="button" className="rp-notice-btn" onClick={takeCopyOffer}>
      Copied on the page · tap to copy here
    </button>
  ) : note !== null && !kbd.open ? (
    <span role="status">{note}</span>
  ) : null
  /** The frame's own buttons: a cluster over a page, the bar's for a computer's screen. */
  const frameButtons =
    // In a band they stay in their places, only disabled, so a stalled frame does not move the bar's buttons.
    showControl || interactive || actions || banded ? (
      <>
          {showControl && (
            <button
              type="button"
              className={`browser-frame-btn${stream.isOwner ? ' on' : ''}`}
              title={controlLabel}
              aria-label={controlLabel}
              aria-pressed={stream.isOwner === true}
              disabled={controlDisabled}
              onPointerDown={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={stream.isOwner ? stream.release : stream.claim}
            >
              <CrIcon name={stream.isOwner ? 'check' : 'select'} />
            </button>
          )}
          {(interactive || banded) && !desktopInput && (
            <button
              type="button"
              className="browser-frame-btn"
              disabled={!interactive}
              title="Copy what is selected on the page"
              aria-label="Copy what is selected on the page"
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={copyFromPage}
            >
              <span aria-hidden="true">⧉</span>
            </button>
          )}
          {(interactive || banded) && !desktopInput && (
            <button
              type="button"
              className={`browser-frame-btn${kbd.open ? ' on' : ''}`}
              disabled={!interactive}
              title={kbd.open ? 'Hide keyboard' : 'Show keyboard'}
              aria-label={kbd.open ? 'Hide keyboard' : 'Show keyboard'}
              aria-pressed={kbd.open}
              // Focus must happen in the tap gesture (onClick) for iOS to raise
              // the keyboard; stop pointer events reaching the drag handlers.
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={kbd.toggle}
            >
              <span aria-hidden="true">⌨</span>
            </button>
          )}
          {actions}
      </>
    ) : null

  return (
    <div
      ref={boxRef}
      className={`browser-body browser-frame nodrag nowheel${interactive ? ' streaming' : ''}`}
      data-browser-id={browserId}
      data-stream-status={stream.status}
      data-stream-state={surfaceState}
      data-frame-revision={stream.frameRevision ?? 'none'}
      data-stream-line={stream.direct ? 'port' : 'socket'}
      data-last-frame-fresh={stream.live ? 'true' : 'false'}
      data-interactive={interactive ? 'true' : 'false'}
      data-viewport-owner={stream.isOwner ? 'self' : (stream.owner ?? 'none')}
      data-viewport-revision={stream.viewportRevision ?? 'none'}
      data-viewport-width={stream.effectiveViewport?.width ?? 'none'}
      data-viewport-height={stream.effectiveViewport?.height ?? 'none'}
      data-viewport-mobile={stream.effectiveMobile === null ? 'unknown' : String(stream.effectiveMobile)}
      data-viewer-count={stream.viewerCount ?? 'unknown'}
      data-agent-held={stream.agentHeld ? 'true' : 'false'}
      data-viewport-transitioning={stream.transitioning ? 'true' : 'false'}
      data-control-available={stream.controlAvailable ? 'true' : 'false'}
      data-offer-width={ask.width || 'none'}
      data-offer-height={ask.height || 'none'}
      data-offer-mobile={mobilePreference ? 'true' : 'false'}
      // Interactive drive ONLY while frames are actively flowing (not merely WS
      // open); the tabIndex lets it take keys.
      tabIndex={interactive && desktopInput ? 0 : undefined}
      onPointerDown={interactive ? onPointerDown : undefined}
      onPointerMove={interactive ? onPointerMove : undefined}
      onPointerUp={interactive ? onPointerUp : undefined}
      onPointerCancel={interactive ? onPointerUp : undefined}
      onTouchStart={interactive && !desktopInput ? onTouchStart : undefined}
      onTouchEnd={interactive && !desktopInput ? onTouchEnd : undefined}
      // The page's own context menu, not the app's: a right click is the page's.
      onContextMenu={interactive ? (event) => event.preventDefault() : undefined}
    >
      <span className="browser-frame-status" role="status" aria-live="polite" aria-atomic="true">
        {statusText}
      </span>
      {showPlaceholder && (
        <div className="browser-frame-loading" aria-hidden="true">
          <span className="browser-frame-glyph">
            <CrIcon name="browser" />
          </span>
          <span className="cr-kicker">{statusText}</span>
        </div>
      )}
      {/* One floating cluster, bottom-right OVER the page: translucent so it
          costs the browser no layout height at all — every pixel of the view
          stays the page's. A computer's screen carries them in its bar instead. */}
      {frameButtons && !banded && <div className="browser-frame-actions">{frameButtons}</div>}
      {/* Hidden keystroke capture — the desktop's after a click into the page,
          the phone's within the ⌨ gesture so its keyboard rises. Keys, IME
          compositions and pastes forward to the remote field (useRemoteKeyboard). */}
      <textarea
        ref={kbd.inputRef}
        className="browser-frame-keys"
        aria-hidden="true"
        tabIndex={-1}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onInput={kbd.onInput}
        onKeyDown={kbd.onKeyDown}
        onCompositionStart={kbd.onCompositionStart}
        onCompositionUpdate={kbd.onCompositionUpdate}
        onCompositionEnd={kbd.onCompositionEnd}
        onPaste={kbd.onPaste}
        onCopy={kbd.onCopy}
        onCut={kbd.onCut}
        onBlur={kbd.onBlur}
        style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0, border: 0, padding: 0, pointerEvents: 'none' }}
      />
      {!desktopInput && kbd.open && interactive && (
        <RemoteKeyBar
          composition={kbd.composition}
          typed={kbd.typed}
          mode={fieldMode}
          note={note}
          onPaste={pasteIntoPage}
          onCopy={copyFromPage}
          onSelectAll={() => stream.send(keyMsg('a', 'KeyA', CTRL))}
          onHide={kbd.close}
        />
      )}
      {copyOffer !== null && !banded && (
        <button
          type="button"
          className="browser-frame-copychip"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={takeCopyOffer}
        >
          Copied on the page · tap to copy here
        </button>
      )}
      {note !== null && !kbd.open && !banded && <span className="browser-frame-note" role="status">{note}</span>}
      {/* The live dot keeps the corner to itself now that the controls sit in
          the dock — nothing left up here to make room for. */}
      {frameReady && !computerCard && <span className="browser-frame-live" aria-hidden="true" />}
      <UseOverlay
        card={browserId}
        box={fit.width > 0 ? fit : null}
        status={stream.deviceStatus}
        reconnecting={stream.reconnecting}
        live={stream.live}
        hasPicture={hasPicture}
        lastFrameAt={boxRef.current?.dataset.lastFrameAt ? Number(boxRef.current.dataset.lastFrameAt) : null}
        zoomed={frameZoom.k > 1}
        onFit={() => setFrameZoom(NO_ZOOM)}
        onEnd={endSession}
        band={banded ? layout.band : null}
        barExtras={banded ? frameButtons : null}
        barNotice={barNotice}
        onBarHeight={setBarHeight}
      />
      {/* The live view: drawn by the painter, frame by frame, outside React. */}
      <canvas
        ref={canvasRef}
        className={`browser-frame-img browser-frame-canvas${canvasShown && !showPlaceholder ? ' ready' : ''}`}
        aria-hidden="true"
        style={
          canvasShown && fit.width > 0
            ? { width: fit.width, height: fit.height, left: fit.left, top: fit.top }
            : { width: 0, height: 0 }
        }
      />
      {imgSrc && (
        <img
          className={`browser-frame-img${showPlaceholder ? '' : ' ready'}`}
          src={imgSrc}
          alt=""
          draggable={false}
          style={
            fit.width > 0
              ? { width: fit.width, height: fit.height, left: fit.left, top: fit.top }
              : undefined
          }
          onLoad={(e) => {
            // The poster's / thumb's pixel size is the letterbox basis until a
            // live frame is painted (then the canvas's size is).
            const img = e.currentTarget
            if (img.naturalWidth > 0 && (img.naturalWidth !== natural.w || img.naturalHeight !== natural.h)) {
              setNatural({ w: img.naturalWidth, h: img.naturalHeight })
            }
            setLoaded(true)
          }}
          onError={() => undefined}
        />
      )}
    </div>
  )
}

const STREAM_STATUS_TEXT: Record<StreamSurfaceState, string> = {
  idle: 'browser stream idle',
  loading: 'loading live browser view',
  live: 'live browser view',
  stalled: 'live browser view stalled',
  fallback: 'browser preview',
  unavailable: 'live browser view unavailable'
}

function streamStatusText(
  surfaceState: StreamSurfaceState,
  stream: ReturnType<typeof useBrowserStream>
): string {
  if (surfaceState !== 'live' || !stream.controlAvailable) return STREAM_STATUS_TEXT[surfaceState]
  if (stream.agentHeld) return 'live browser view, agent driving; viewport fit held'
  if (stream.transitioning) return 'live browser view, viewport fit changing'
  if (stream.isOwner) return 'live browser view, fitted to this view'
  if (stream.owner === 'other') return 'live browser view, fitted to another view'
  return 'live browser view, viewport fit available'
}
