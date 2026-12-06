/**
 * ONE RUN OF A CARD'S LAYOUT STREAM ON THE PHONE (shared/layout-wire.ts).
 *
 * The line is the card's layout socket (`/api/browser/:id/layout`), opened like
 * every socket of this page (rtc-plane.ts · openWebSocket). The run:
 *
 *   - says the stage's size and the phone's ratio (`lhi`) on open and after a
 *     resize, so the Mac lays the page out for this phone;
 *   - puts `lupd` parts together in order (layout-sequence.ts), opens gzip,
 *     reads the list or delta strictly and draws it in ONE WebGL view for the
 *     whole run (layout-view.ts); a gap asks for the list again (`lresync`);
 *   - draws images as their bytes come (`limg`) and ROI video as it decodes
 *     (`rvideo`, layout-video.ts);
 *   - hands the finger and the keyboard to layout-input.ts, and settles their
 *     marks and predictions with each echo.
 *
 * It falls back to the picture, and says why (onPhase), on: no WebGL 2 or no
 * canvas text tools here; the Mac saying `lpicture`; a first message that is
 * not the layout stream's (an older Mac, or one whose switch is off); a line
 * that closes or fails; an order that keeps breaking; any error thrown while
 * drawing; or no list drawn within LAYOUT_MOUNT_MS of silence. Nothing here
 * touches the picture's own line.
 */
import { readLayoutDelta, readLayoutList } from '../../../shared/layout-list-read'
import { LAYOUT_LIST_MAX, layoutSocketPath, readLayoutDown, type LayoutDown, type LayoutPictureReason, type LayoutUp, type LayoutUpdate, type LayoutVideo } from '../../../shared/layout-wire'
import type { LayoutPhase, LayoutReason } from './layout-phase'
import { canInflate, fromBase64, inflateText } from './layout-inflate'
import { createTrafficMeter } from './layout-traffic'
import { createLayoutImages } from './layout-images'
import { attachLayoutInput, type LayoutInput } from './layout-input'
import { createLayoutMarks, type LayoutMarks } from './layout-marks'
import { createLayoutSequence, deltaAppliesOn, type WholeUpdate } from './layout-sequence'
import { createLayoutVideos, type RoiFrame } from './layout-video'
import { createLayoutView, type LayoutView } from './layout-view'

/** How long a card may wait with nothing arriving before its first list. */
export const LAYOUT_MOUNT_MS = 8000
/** A resize is said to the Mac this long after the stage stops changing. */
const RESIZE_MS = 200
const OPEN = 1
/** Let two maximum-size lists fit, but bound both payload size and small-message overhead. */
const PENDING_CHARS_MAX = 2 * LAYOUT_LIST_MAX
const PENDING_JOBS_MAX = 256
/** A new document can have only a few live encoder slots. Keep at most this many early keys. */
const PENDING_ROI_MAX = 16

interface LayoutJob {
  readonly chars: number
  readonly run: () => void | Promise<void>
}

export interface LayoutRunOptions {
  readonly browserId: string
  /** The stage the canvas goes in; its CSS size is the phone's view. */
  readonly container: HTMLElement
  readonly openSocket: (path: string) => LayoutSocket
  readonly onPhase: (phase: LayoutPhase) => void
  /** The line closed under the run (not a fallback); `afterMount`: a list had been drawn. */
  readonly onLineClosed: (afterMount: boolean) => void
  readonly onBytes?: (total: number) => void
  /** The Mac did not do what the finger asked (an agent holds the card). */
  readonly onHint?: (hint: 'readonly') => void
  readonly mountMs?: number
  /**
   * The line this run was dialled on: the direct link, or anything else (the relay, or a page the Mac serves
   * itself). A close BEFORE the first copy is a refusal on anything but the direct link (the Mac's switch is
   * off), but on the direct link it is the line dying under the card: the relay is still there, so the badge says
   * "Connection closed" and the hook redials, never "Couldn't connect" for a line the phone walked off.
   */
  readonly line?: 'rtc' | 'relay'
}

export interface LayoutRun {
  stop(): void
  readonly marks: LayoutMarks
  view(): LayoutView | null
  /** The input on the canvas (tests drive it as a finger would). */
  input(): LayoutInput | null
}

/** Can this browser draw the layout stream at all? */
export function layoutSupported(): boolean {
  if (typeof OffscreenCanvas === 'undefined' || typeof Intl === 'undefined' || typeof Intl.Segmenter === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    return probe.getContext('webgl2') !== null
  } catch {
    return false
  }
}

/**
 * The socket as a layout run uses it: a WebSocket, a bridged one, or one on the data channel.
 */
export interface LayoutSocket {
  readonly readyState: number
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(text: string): void
  close(): void
}

const PICTURE_REASON: Record<LayoutPictureReason, LayoutReason> = {
  off: 'refused',
  payment: 'page',
  overflow: 'overflow',
  broken: 'broken',
  page: 'page'
}

async function openUpdate(update: WholeUpdate): Promise<unknown> {
  const text = update.enc === 'gzip' ? await inflateText([fromBase64(update.parts.join('')) ?? new Uint8Array()], LAYOUT_LIST_MAX) : update.parts.join('')
  if (text === null || text.length > LAYOUT_LIST_MAX) return null
  return JSON.parse(text)
}

export function startLayoutRun(options: LayoutRunOptions): LayoutRun {
  const marks = createLayoutMarks()
  const sequence = createLayoutSequence()
  const images = createLayoutImages()
  const traffic = createTrafficMeter({ report: (bytes) => options.onBytes?.(bytes) })
  let view: LayoutView | null = null
  let input: LayoutInput | null = null
  let socket: LayoutSocket | null = null
  let ended = false
  let mounted = false
  let heard = false
  let seq = 0
  const pendingJobs: LayoutJob[] = []
  let pendingChars = 0
  let draining = false
  const pendingKeys = new Map<number, { readonly key: LayoutVideo | null; readonly newest: number; readonly dirty: boolean }>()
  let pendingKeyGen: number | null = null
  let mountTimer: ReturnType<typeof setTimeout> | null = null
  let resizeTimer: ReturnType<typeof setTimeout> | null = null
  let observer: ResizeObserver | null = null
  const canvas = document.createElement('canvas')

  /** When each finger seq went out (performance.now()): how old a Mac-confirmed drag position is when drawn. */
  const sentAt = new Map<number, number>()
  const noteSent = (message: LayoutUp): void => {
    const at = performance.now()
    if (message.t === 'lmove') for (const point of message.pts) sentAt.set(point.seq, at)
    else if (message.t === 'ldown' || message.t === 'lup' || message.t === 'lcancel') sentAt.set(message.seq, at)
    while (sentAt.size > 512) sentAt.delete(sentAt.keys().next().value as number)
  }
  /** A finger message carries the document it is for: the Mac drops one meant for another. */
  const FINGER = new Set(['ldown', 'lmove', 'lup', 'lcancel', 'lscroll', 'ltext', 'lkey'])
  const send = (message: LayoutUp): void => {
    if (ended || !socket || socket.readyState !== OPEN) return
    const gen = sequence.gen()
    const out = (gen !== null && FINGER.has(message.t) ? { ...message, gen } : message) as LayoutUp
    noteSent(out)
    socket.send(JSON.stringify(out))
  }
  const stageSize = (): { width: number; height: number; dpr: number } => ({
    width: Math.max(1, options.container.clientWidth),
    height: Math.max(1, options.container.clientHeight),
    dpr: Math.min(4, Math.max(1, globalThis.devicePixelRatio || 1))
  })
  let viewSaid = false
  const sayView = (): void => {
    viewSaid = true
    const size = stageSize()
    send({ t: 'lhi', vw: size.width, vh: size.height, dpr: size.dpr })
  }

  const end = (reason: LayoutReason): void => {
    if (ended) return
    ended = true
    cleanup()
    options.onPhase({ kind: 'picture', reason })
  }
  const fail = (error: unknown): void => {
    console.error('The layout stream could not draw this card; it is the picture:', error)
    end('broken')
  }
  const restartMountWait = (): void => {
    if (mounted || ended) return
    if (mountTimer) clearTimeout(mountTimer)
    mountTimer = setTimeout(() => end('timeout'), options.mountMs ?? LAYOUT_MOUNT_MS)
  }

  const videos = createLayoutVideos({
    onFrame: () => view?.tick(),
    askKey: (id) => send({ t: 'lkeyframe', id })
  })

  const takeVideo = (chunk: LayoutVideo): void => {
    if (chunk.gen === sequence.gen()) return videos.take(chunk)
    if (chunk.gen !== sequence.acceptedGen()) return
    if (pendingKeyGen !== chunk.gen) {
      pendingKeys.clear()
      pendingKeyGen = chunk.gen
    }
    const previous = pendingKeys.get(chunk.id)
    if (previous && previous.newest >= chunk.seq) return
    if (!previous && pendingKeys.size >= PENDING_ROI_MAX) return
    pendingKeys.set(chunk.id, chunk.key
      ? { key: chunk, newest: chunk.seq, dirty: false }
      : { key: previous?.key ?? null, newest: chunk.seq, dirty: true })
  }

  const mountVideo = (gen: number): void => {
    if (pendingKeyGen === null || pendingKeyGen > gen) return
    if (pendingKeyGen === gen) for (const [id, pending] of pendingKeys) {
      if (pending.key) videos.take(pending.key)
      if (pending.dirty) send({ t: 'lkeyframe', id })
    }
    pendingKeys.clear()
    pendingKeyGen = null
  }

  const settle = (echo: number): void => {
    marks.settle(echo)
    const confirmed = sentAt.get(echo)
    if (input?.gestures.dragging() && confirmed !== undefined) marks.next('dragConfirmed', confirmed)
    input?.gestures.settle(echo)
  }

  const drawUpdate = async (update: WholeUpdate): Promise<void> => {
    if (ended) return
    const raw = await openUpdate(update)
    if (ended) return
    const t0 = performance.now()
    if (update.kind === 'list') {
      const list = readLayoutList(raw)
      if (list === null) return step(sequence.failed(update))
      const newDocument = sequence.gen() !== update.gen
      if (newDocument) {
        images.reset(update.gen)
        videos.reset(update.gen)
      }
      view?.setList(list, newDocument)
      sequence.mounted(update.gen, update.seq)
      if (newDocument) mountVideo(update.gen)
      marks.stats.lists += 1
      if (!mounted) {
        mounted = true
        if (mountTimer) clearTimeout(mountTimer)
        options.onPhase({ kind: 'native', gen: update.gen, vw: list.vw, vh: list.vh, title: '' })
      }
    } else {
      const delta = readLayoutDelta(raw)
      // A delta is numbered after the list on screen; if that list did not open (a corrupt copy, a failed
      // draw), applying it to the list before it would draw the wrong page. Ask for the whole list instead.
      const base = sequence.drawn()
      const applied = delta && view && deltaAppliesOn(base, update) ? view.applyDelta(delta) : null
      if (applied === null) return step(sequence.failed(update))
      sequence.applied(update.seq)
      marks.stats.deltas += 1
    }
    marks.push(marks.stats.applyMs, performance.now() - t0)
    settle(update.echo)
    const list = view?.list
    if (list) void images.sync(list).then((more) => more && !ended && view?.redraw(true))
  }

  const drain = async (): Promise<void> => {
    draining = true
    try {
      while (!ended) {
        const job = pendingJobs.shift()
        if (!job) return
        await job.run()
        pendingChars -= job.chars
      }
    } catch (error) {
      fail(error)
    } finally {
      draining = false
    }
  }

  const enqueue = (chars: number, run: LayoutJob['run']): void => {
    if (ended) return
    if (pendingChars + chars > PENDING_CHARS_MAX || pendingJobs.length + Number(draining) >= PENDING_JOBS_MAX) {
      // Dropping one delta and continuing would make the rest relative to a list we no longer have.
      end('overflow')
      return
    }
    pendingJobs.push({ chars, run })
    pendingChars += chars
    if (!draining) void drain()
  }

  const step = (next: ReturnType<typeof sequence.take>): void => {
    if (next.kind === 'resync') {
      marks.stats.resyncs += 1
      send({ t: 'lresync', gen: next.gen })
    } else if (next.kind === 'unsteady') end('unsteady')
    else if (next.kind === 'draw') {
      const chars = next.update.parts.reduce((sum, part) => sum + part.length, 0)
      enqueue(chars, () => drawUpdate(next.update))
    }
  }

  const take = (message: LayoutDown): void => {
    switch (message.t) {
      case 'lhello':
        // A line whose open was not heard (a bridged or data-channel socket): the view is said now.
        if (!viewSaid) sayView()
        return
      case 'lupd':
        return step(sequence.take(message as LayoutUpdate))
      case 'lecho':
        return enqueue(0, () => {
          settle(message.echo)
          view?.redraw()
        })
      case 'limg':
        return enqueue(message.data.length, () => {
          void images.take(message, view?.list ?? null).then((ok) => ok && !ended && view?.redraw(true))
        })
      case 'rvideo':
        return takeVideo(message)
      case 'lfocus':
        return input?.focus(message.editable)
      case 'lhint':
        return options.onHint?.(message.hint)
      case 'lpicture':
        return end(PICTURE_REASON[message.reason])
    }
  }

  const onText = (text: string): void => {
    traffic.add(text.length)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    const message = readLayoutDown(parsed)
    // The first word must be the layout stream's: anything else (an older Mac, a stranger) is the picture.
    if (!heard && (message === null || (message.t !== 'lhello' && message.t !== 'lpicture'))) return end('refused')
    if (message === null) return
    heard = true
    const kind = message.t === 'lupd' ? message.kind : message.t === 'limg' ? 'img' : message.t === 'rvideo' ? 'video' : 'other'
    marks.stats.bytes[kind] += text.length
    restartMountWait()
    try {
      take(message)
    } catch (error) {
      fail(error)
    }
  }

  function cleanup(): void {
    pendingJobs.length = 0
    pendingKeys.clear()
    if (mountTimer) clearTimeout(mountTimer)
    if (resizeTimer) clearTimeout(resizeTimer)
    observer?.disconnect()
    traffic.dispose()
    input?.dispose()
    input = null
    videos.close()
    view?.dispose()
    view = null
    canvas.remove()
    const open = socket
    socket = null
    if (open) {
      open.onmessage = null
      open.onclose = null
      open.onerror = null
      try {
        open.close()
      } catch {
        // Already gone.
      }
    }
  }

  if (!layoutSupported()) {
    queueMicrotask(() => end('page'))
    return { stop: () => void (ended = true), marks, view: () => null, input: () => null }
  }

  try {
    canvas.className = 'layout-canvas'
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
    options.container.appendChild(canvas)
    view = createLayoutView(canvas, stageSize(), {
      resources: images,
      videoFrames: () => {
        const frames: Map<number, RoiFrame> = videos.drain()
        const now = performance.now()
        for (const one of frames.values()) {
          marks.push(marks.stats.roiDecode, one.decodedAt - one.arrivedAt)
          marks.push(marks.stats.roiDraw, now - one.arrivedAt)
        }
        return frames
      },
      onDrawn: (at) => marks.drawn(at)
    })
    input = attachLayoutInput({ canvas, host: options.container, view: () => view, send, nextSeq: () => (seq += 1), marks })
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        view?.resize(stageSize())
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(sayView, RESIZE_MS)
      })
      observer.observe(options.container)
    }
    socket = options.openSocket(layoutSocketPath(options.browserId, canInflate()))
  } catch (error) {
    queueMicrotask(() => fail(error))
    return { stop: () => void (ended = true), marks, view: () => null, input: () => null }
  }

  socket.onmessage = (event) => {
    if (!ended) onText(typeof event.data === 'string' ? event.data : String(event.data))
  }
  socket.onclose = () => {
    if (ended) return
    const after = mounted
    // A direct line that died before drawing is a closed line, not the Mac refusing it (layout-line-rule.ts).
    end(heard || options.line === 'rtc' ? 'closed' : 'refused')
    options.onLineClosed(after)
  }
  socket.onerror = () => socket?.onclose?.()
  if (socket.readyState === OPEN) sayView()
  else {
    const opened = socket as LayoutSocket & { onopen?: (() => void) | null }
    opened.onopen = () => sayView()
  }
  options.onPhase({ kind: 'loading' })
  restartMountWait()

  return {
    stop: () => {
      if (ended) return
      ended = true
      cleanup()
    },
    marks,
    view: () => view,
    input: () => input
  }
}
