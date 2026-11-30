/**
 * ONE RUN OF A CARD'S REPLICA: a host frame, rrweb, the line, the scroll.
 *
 * The host document loads and rrweb's chunk is fetched first; only then is the
 * line opened, so nothing the Mac says has to wait for either. Each message is
 * parsed and handed to the applier (replica-apply.ts). The copy's own scroll
 * goes back as rscroll intents for the gen on screen (replica-scroll.ts), and
 * what the finger does in it (a tap, a focus, typing, a choice, a key) as
 * rintent (replica-capture.ts), attached to each copy with that copy's mirror;
 * the pictures and fonts it names by ref are fetched on the card's own route
 * and drawn as blob: URLs (replica-resources.ts), and let go when the run ends;
 * a field being typed in has its own echo taken out of the Mac's changes before
 * rrweb draws them. Whether the Mac acts is said in a hint (replica-acting.ts).
 * What the copy cannot hold (a cross-origin frame, a canvas, a video) is
 * painted from the Mac's tiles inside its own element (replica-tiles.ts), and
 * the finger on one goes back as fractions of that box (replica-tile-touch.ts),
 * through the same capture so its action ids follow the others.
 *
 * The run ends three ways: the card closes (stop), the copy falls back to the
 * picture (the line is closed: the Mac stops recording for it), or the line
 * closes under it (onLineClosed, so the hook can dial again). Nothing here
 * touches the picture's own line (useBrowserStream.ts).
 */
import { replicaResourcePath } from '../../../shared/replica-resources'
import type { ReplicaUp } from '../../../shared/replica-wire'
import type { ReplicaHint } from './replica-acting'
import { createReplicaApply, type ReplicaApply, type ReplicaPhase, type ReplicaSurface, type RecordedEvent } from './replica-apply'
import { createIntentCapture, type IntentCapture } from './replica-capture'
import { createReplicaHost, type ReplicaHost } from './replica-host-doc'
import { replicaPath } from './replica-line'
import { blobOf, createResourceLoader, type ReplicaResourceLoader } from './replica-resources'
import { createScrollPump, documentScroll, type ScrollPump } from './replica-scroll'
import { createRrwebSurface, type ReplayerMaker } from './replica-surface'
import { createTileTouch, type TileTouch } from './replica-tile-touch'
import { createTilePainter, type TilePainter, type TileUrls } from './replica-tiles'

const OPEN = 1

/** The socket as this run uses it: a WebSocket, a bridged one, or one on the data channel. */
export interface ReplicaSocket {
  readonly readyState: number
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(text: string): void
  close(): void
}

export interface ReplicaRunOptions {
  readonly browserId: string
  /** The stage the host frame goes in. */
  readonly container: HTMLElement
  readonly openSocket: (path: string) => ReplicaSocket
  readonly loadReplayer: () => Promise<ReplayerMaker>
  readonly onPhase: (phase: ReplicaPhase) => void
  /** The line closed under a copy that had not fallen back for another reason. */
  readonly onLineClosed: () => void
  /** The hint over the copy (read-only, a value too long), or null to take it away. */
  readonly onHint?: (hint: ReplicaHint | null) => void
  /**
   * GET a Mac path on the replica's own line (the plane's fetch, with the
   * pairing): how a ref's bytes are asked for (replica-resources.ts). Absent,
   * refs are drawn as they came, which loads nothing.
   */
  readonly fetchResource?: (path: string, signal: AbortSignal) => Promise<Response>
  readonly createHost?: (container: HTMLElement) => ReplicaHost
  /** How a tile becomes a URL; the browser's blob: URLs unless a test brings its own. */
  readonly tileUrls?: TileUrls
  /** Clocks and frames; the browser's unless a test brings its own. */
  readonly timing?: RunTiming
}

export interface RunTiming {
  now(): number
  frame(run: () => void): unknown
  cancelFrame(handle: unknown): void
  later(run: () => void, ms: number): unknown
  cancelLater(handle: unknown): void
}

export interface ReplicaRun {
  stop(): void
}

const browserTiming: RunTiming = {
  now: () => performance.now(),
  frame: (run: () => void) => requestAnimationFrame(run),
  cancelFrame: (handle: unknown) => cancelAnimationFrame(handle as number),
  later: (run: () => void, ms: number) => setTimeout(run, ms),
  cancelLater: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export function startReplicaRun(options: ReplicaRunOptions): ReplicaRun {
  const host = (options.createHost ?? createReplicaHost)(options.container)
  const timing = options.timing ?? browserTiming
  let stopped = false
  let socket: ReplicaSocket | null = null
  let apply: ReplicaApply | null = null
  let surface: ReplicaSurface | null = null
  let pump: ScrollPump | null = null
  let capture: IntentCapture | null = null
  let resources: ReplicaResourceLoader | null = null
  let painter: TilePainter | null = null
  let touch: TileTouch | null = null
  let unwatch: (() => void) | null = null

  const send = (msg: ReplicaUp): void => {
    if (socket?.readyState === OPEN) socket.send(JSON.stringify(msg))
  }

  const closeLine = (): void => {
    const line = socket
    socket = null
    if (!line) return
    line.onmessage = null
    line.onclose = null
    line.onerror = null
    line.close()
  }

  const quiet = (): void => {
    unwatch?.()
    unwatch = null
    pump?.dispose()
    pump = null
    capture?.dispose()
    capture = null
    touch?.dispose()
    touch = null
    painter?.dispose()
    painter = null
  }

  /** Scroll events of the copy now on screen; the last copy's listener goes with it. */
  const watch = (frame: HTMLIFrameElement): void => {
    unwatch?.()
    const doc = frame.contentDocument
    const poke = (): void => pump?.poke()
    doc?.addEventListener('scroll', poke, { passive: true })
    unwatch = () => doc?.removeEventListener('scroll', poke)
  }

  const onPhase = (phase: ReplicaPhase): void => {
    if (stopped) return
    // Back to the picture: the Mac is told by the line closing, and nothing more is sent.
    if (phase.kind === 'picture') {
      closeLine()
      quiet()
    }
    options.onPhase(phase)
  }

/**
 * The Mac's echo of the finger's own scroll, dropped.
 *
 * The phone scrolls its copy natively and tells the Mac where it went; the Mac
 * scrolls the real page, and that scroll comes back as a change. Drawing it back
 * re-sets the copy's scrollTop a moment after the finger moved it — a jump under
 * the finger (owner, 2026-11-30). While this copy has just sent a scroll of its
 * own, incoming document scroll changes are its echo and are not drawn. An agent
 * scrolling the Mac while nobody touches the phone still arrives, since then the
 * copy has sent nothing recently.
 */
const ECHO_MS = 600
const ECHO_PX = 2
const scrollEcho = (pump: ScrollPump | null, events: readonly RecordedEvent[]): readonly RecordedEvent[] => {
  if (pump === null || !pump.ownRecently(ECHO_MS)) return events
  const sent = pump.last()
  if (sent === null) return events
  // Only the Mac's echo of THIS position is dropped. A scroll the Mac makes
  // somewhere else (an agent scrolling the card) still moves the copy.
  return events.filter((event) => {
    if (event.type !== 3) return true
    const data = event.data as { source?: number; x?: number; y?: number } | undefined
    if (data?.source !== 3) return true
    const x = Math.abs((data.x ?? 0) - sent.x)
    const y = Math.abs((data.y ?? 0) - sent.y)
    return !(x <= ECHO_PX && y <= ECHO_PX)
  })
}

  const begin = (doc: Document, make: ReplayerMaker): void => {
    let frameDoc: Document | null = null
    const gen = (): number | null => apply?.mountedGen() ?? null
    const onHint = (hint: ReplicaHint | null): void => {
      if (!stopped) options.onHint?.(hint)
    }
    capture = createIntentCapture({ gen, send, timing, onHint })
    const tiles = createTilePainter(options.tileUrls ? { urls: options.tileUrls } : {})
    painter = tiles
    touch = createTileTouch({ targets: () => tiles.targets(), send: (gesture) => void capture?.point(gesture) })
    pump = createScrollPump({
      ...timing,
      read: () => documentScroll(frameDoc),
      send: (x, y) => {
        const gen = apply?.mountedGen()
        if (gen !== null && gen !== undefined) send({ t: 'rscroll', gen, id: 0, x, y })
      }
    })
    const drawn = createRrwebSurface({
      root: () => doc.body,
      make,
      onMounted: (frame, mirror) => {
        frameDoc = frame.contentDocument
        watch(frame)
        if (frameDoc) capture?.attach(frameDoc, mirror)
        const mountedGen = apply?.mountedGen()
        if (frameDoc && mountedGen !== null && mountedGen !== undefined) painter?.attach(frameDoc, mirror, mountedGen)
        if (frame.contentWindow) touch?.attach(frame.contentWindow)
      },
      // Where the Mac's changes left the copy is the Mac's position, not the finger's.
      onApplied: (frame) => {
        const at = documentScroll(frame.contentDocument)
        if (at) pump?.noteRemote(at.x, at.y)
        painter?.repaint()
      }
    })
    surface = {
      mount: drawn.mount,
      apply: (events) => drawn.apply(capture ? capture.remote(scrollEcho(pump, events)) : scrollEcho(pump, events)),
      close: drawn.close
    }
    const fetchResource = options.fetchResource
    resources = fetchResource
      ? createResourceLoader({
          fetch: async (gen, ref, signal) => blobOf(await fetchResource(replicaResourcePath(options.browserId, gen, ref), signal))
        })
      : null
    apply = createReplicaApply({ surface, send, onPhase, onTile: (tile) => painter?.take(tile), ...(resources ? { resources } : {}) })
    const line = options.openSocket(replicaPath(options.browserId))
    socket = line
    line.onmessage = (event) => {
      if (stopped || typeof event.data !== 'string') return
      let raw: unknown
      try {
        raw = JSON.parse(event.data)
      } catch {
        return
      }
      apply?.take(raw)
    }
    const lost = (): void => {
      if (stopped || socket !== line) return
      const wasPicture = apply?.phase().kind === 'picture'
      apply?.end('closed')
      if (!wasPicture) options.onLineClosed()
    }
    line.onclose = lost
    line.onerror = lost
  }

  Promise.all([host.ready, options.loadReplayer()]).then(
    ([doc, make]) => {
      if (stopped) return
      try {
        begin(doc, make)
      } catch {
        onPhase({ kind: 'picture', reason: 'broken' })
      }
    },
    () => {
      if (!stopped) onPhase({ kind: 'picture', reason: 'broken' })
    }
  )

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      closeLine()
      quiet()
      surface?.close()
      resources?.close()
      host.dispose()
    }
  }
}
