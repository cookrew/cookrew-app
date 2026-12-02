/**
 * ONE RUN OF A CARD'S REPLICA: a host frame, rrweb, the line, the scroll.
 *
 * The line is opened at once, while the host document loads and rrweb's chunk
 * is fetched (QA 2026-12-01, load time: the two were serial, and the first card
 * opened on a phone paid for both). What the Mac says before they are ready is
 * read by the wire's reader and held, bounded by the biggest gen a phone takes
 * (replica-early-buffer.ts), and drawn in the order it came once they are; a
 * hold that overflowed is never drawn, and the gen is asked for again, once
 * (drain). Each message is parsed and handed to the applier (replica-apply.ts).
 * The copy's own scroll
 * goes back as rscroll intents for the gen on screen (replica-scroll.ts), and
 * what the finger does in it (a tap, a focus, typing, a choice, a key) as
 * rintent (replica-capture.ts), attached to each copy with that copy's mirror;
 * the pictures and fonts it names by ref are fetched on the card's own route
 * and put into the drawn copy as blob: URLs as they come (replica-resources.ts,
 * replica-patch.ts; the copy never waits for them), and let go when the run ends;
 * a field being typed in has its own echo taken out of the Mac's changes before
 * rrweb draws them. Whether the Mac acts is said in a hint (replica-acting.ts).
 * What the copy cannot hold (a cross-origin frame, a canvas, a video) is
 * painted from the Mac's tiles inside its own element (replica-tiles.ts), and
 * the finger on one goes back as fractions of that box (replica-tile-touch.ts),
 * through the same capture so its action ids follow the others.
 *
 * The Mac's document scrolls are taken out of its batches (replica-scroll-echo.ts):
 * the finger's own echoes are dropped, and any other is put on the copy at once
 * by the run, not smoothly by rrweb.
 *
 * The line asks for the snapshot and the batches compressed when this browser
 * can open gzip (replica-inflate.ts); an old Mac answers plain all the same.
 * It also says it will tell the Mac when each copy is drawn, and does
 * (`rnative`): the Mac's tiles wait for that, so a slow line spends itself on
 * the snapshot first (QA 2026-12-01).
 *
 * When this phone asked for low data (`?data=low`, path/replica-data-flag.ts),
 * the socket says `data=low` too, and the Mac runs the stricter tile plan
 * (main/replica/replica-tiles.ts). The text received on the socket is counted
 * for the badge (replica-traffic.ts), at most twice a second.
 *
 * The run ends four ways: the card closes (stop), the copy falls back to the
 * picture (the line is closed: the Mac stops recording for it), the line
 * closes under it (onLineClosed, so the hook can dial again), or no copy is
 * drawn within REPLICA_MOUNT_MS of the run starting (the picture, 'timeout':
 * a card is never left empty, owner 2026-12-01). Nothing here touches the
 * picture's own line (useBrowserStream.ts).
 */
import { replicaResourcePath } from '../../../shared/replica-resources'
import { readReplicaDown, type ReplicaUp } from '../../../shared/replica-wire'
import type { ReplicaHint } from './replica-acting'
import { createReplicaApply, type ReplicaApply, type ReplicaPhase, type ReplicaSurface } from './replica-apply'
import { createIntentCapture, type IntentCapture } from './replica-capture'
import { createEarlyBuffer, type EarlyLimits } from './replica-early-buffer'
import { createReplicaHost, type ReplicaHost } from './replica-host-doc'
import { canInflate } from './replica-inflate'
import { replicaPath } from './replica-line'
import { blobOf, createResourceLoader, type ReplicaResourceLoader } from './replica-resources'
import { createScrollPump, documentScroll, scrollCopyTo, type ScrollPoint, type ScrollPump } from './replica-scroll'
import { ECHO_MS, initialOffsetOf, splitDocumentScroll } from './replica-scroll-echo'
import { createRrwebSurface, type ReplayerMaker } from './replica-surface'
import { createTileTouch, type TileTouch } from './replica-tile-touch'
import { createTilePainter, type TilePainter, type TileUrls } from './replica-tiles'
import { createTrafficMeter, type TrafficMeter } from './replica-traffic'

const OPEN = 1
const FULL_SNAPSHOT = 2

/**
 * How long a card may wait with NOTHING ARRIVING (owner 2026-12-01: 原生载入超时
 * on a phone). The Mac answering anything — a hello, a snapshot chunk, a change
 * — is progress and restarts it: a heavy first snapshot on a slow line is not a
 * failure, a silent line is. Past it the card is the picture.
 */
export const REPLICA_MOUNT_MS = 8000
/**
 * How long the run may wait for its own pieces (the host frame, rrweb's chunk)
 * before a copy can even be drawn. Separate and longer, since that is code
 * loading, not the Mac. The line is open meanwhile: one that says nothing is
 * still the picture at REPLICA_MOUNT_MS from its dial; once it has said
 * anything, what it says is held and the wait is this bound's.
 */
export const REPLICA_LOAD_MS = 20_000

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
  /**
   * The line failed or closed under a copy that had not fallen back for another
   * reason; `afterMount`: a copy had been drawn on it.
   */
  readonly onLineClosed: (afterMount: boolean) => void
  /** REPLICA_MOUNT_MS unless a test brings its own. */
  readonly mountMs?: number
  /** The hold's bounds while the code loads (replica-early-buffer.ts); the wire's unless a test brings small ones. */
  readonly earlyLimits?: EarlyLimits
  /** The hint over the copy (read-only, a value too long), or null to take it away. */
  readonly onHint?: (hint: ReplicaHint | null) => void
  /**
   * The running total of text received on the replica socket, reported at most
   * every REPLICA_TRAFFIC_MS (replica-traffic.ts): what the badge shows.
   */
  readonly onBytes?: (total: number) => void
  /** This phone asked for the low-data tile plan (path/replica-flag.ts); the socket says `data=low`. */
  readonly dataLow?: boolean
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
  let traffic: TrafficMeter | null = null
  let unwatch: (() => void) | null = null
  /** What the line said before the surface was ready: drawn once it is (drain). */
  const early = createEarlyBuffer(options.earlyLimits)
  const mountMs = (): number => options.mountMs ?? REPLICA_MOUNT_MS
  /** The code's own bound (the host frame, rrweb's chunk), from the run's start. */
  const loadMs = options.mountMs ?? REPLICA_LOAD_MS
  const startedAt = timing.now()
  /** The line said something before the code was ready. */
  let heard = false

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
    traffic?.dispose()
    traffic = null
  }

  /** Scroll events of the copy now on screen; the last copy's listener goes with it. */
  const watch = (frame: HTMLIFrameElement): void => {
    unwatch?.()
    const doc = frame.contentDocument
    const poke = (): void => pump?.poke()
    doc?.addEventListener('scroll', poke, { passive: true })
    unwatch = () => doc?.removeEventListener('scroll', poke)
  }

  let deadline: unknown = null
  /** The run has fallen back to the picture: nothing more is opened or drawn. */
  let over = false

  const endDeadline = (): void => {
    if (deadline !== null) timing.cancelLater(deadline)
    deadline = null
  }

  const onPhase = (phase: ReplicaPhase): void => {
    if (stopped) return
    if (phase.kind !== 'loading') endDeadline()
    // The copy is drawn: the Mac may start its tiles for this gen.
    if (phase.kind === 'native') send({ t: 'rnative', gen: phase.gen })
    // Back to the picture: the Mac is told by the line closing, and nothing more is sent.
    if (phase.kind === 'picture') {
      over = true
      closeLine()
      early.clear()
      quiet()
    }
    options.onPhase(phase)
  }

  // NEVER BLANK, and never early: past the bound with nothing arriving, the card
  // is the picture. Every message or tile from the Mac restarts it.
  const arm = (ms: number): void => {
    endDeadline()
    deadline = timing.later(() => {
      deadline = null
      if (stopped || over) return
      if (apply === null) onPhase({ kind: 'picture', reason: 'timeout' })
      else if (apply.phase().kind === 'loading') apply.end('timeout')
    }, ms)
  }

  /**
   * One message for the applier, already parsed. Only what it accepted as the copy
   * on its way (a hello, a snapshot chunk, a change in the gen's order) restarts
   * the silence bound. A tile is a picture of something else, and anything ignored
   * (invalid, an older gen, a repeat, a change with no snapshot to count from) says
   * nothing about the mount: neither may mask one that is stuck.
   */
  const accept = (raw: unknown): void => {
    const progress = apply?.take(raw) === true
    if (progress && !over && apply?.phase().kind === 'loading') arm(mountMs())
  }

  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  /** The newest gen the Mac named before the code was ready: what an overflowed hold asks for again. */
  let newestGen: number | null = null

  /**
   * The surface is ready: what the line said meanwhile, in the order it came. A
   * hold that overflowed lost something the copy needs, and none of what it kept
   * is drawn (replica-early-buffer.ts). The Mac is asked for the gen again, once
   * (rresync: it starts its latest gen over from the hello, whatever gen is named,
   * main/replica/replica-viewer.ts · restart); whatever was already on its way is
   * no hazard, since the applier draws a gen only from its hello on. On a line no
   * longer open that cannot be asked: the picture at once, said why.
   */
  const drain = (): void => {
    const held = early.take()
    if (held.overflowed) {
      if (socket?.readyState === OPEN) send({ t: 'rresync', gen: newestGen ?? 0, have: 0 })
      else apply?.end('overflow')
      return
    }
    for (const message of held.messages) {
      if (stopped || over) return
      accept(message)
    }
  }

  /**
   * Before the code is ready: only what the wire's own reader takes, and not a tile
   * (no copy is drawn for it to paint on), is held or moves the deadline.
   */
  const hold = (text: string): void => {
    const message = readReplicaDown(parse(text))
    if (message === null || message.t === 'rtile') return
    newestGen = Math.max(newestGen ?? 0, message.gen)
    early.push(message)
    // The Mac is there: what is left is the code, held to its own bound from the run's start.
    if (!heard) {
      heard = true
      arm(Math.max(0, startedAt + loadMs - timing.now()))
    }
  }

  // Compressed when this browser can open it: a heavy first snapshot is a fraction of the wait (replica-wire.ts).
  const openLine = (): void => {
    // The low-data plan when this phone asked for it (path/replica-flag.ts); an old Mac ignores it.
    const line = options.openSocket(replicaPath(options.browserId, canInflate() ? 'gzip' : 'plain', true, options.dataLow ?? false))
    socket = line
    line.onmessage = (event) => {
      if (stopped || over || typeof event.data !== 'string') return
      // Counted before parsing: a message that does not parse still crossed the line.
      traffic?.add(event.data.length)
      if (apply === null) hold(event.data)
      else accept(parse(event.data))
    }
    // Before a copy is drawn the line never was the replica's ('refused'); after, it dropped ('closed').
    // A copy already back to the picture closed its own line: this is not called then. A line lost
    // while the code still loads is the same refusal, with nothing held drawn.
    const lost = (): void => {
      if (stopped || socket !== line) return
      const afterMount = apply?.phase().kind === 'native'
      if (apply) apply.end(afterMount ? 'closed' : 'refused')
      else onPhase({ kind: 'picture', reason: 'refused' })
      options.onLineClosed(afterMount)
    }
    line.onclose = lost
    line.onerror = lost
  }

  const begin = (doc: Document, make: ReplayerMaker): void => {
    let frameDoc: Document | null = null
    /** The copy's document's recorded id (its snapshot's root): what the Mac's document scrolls name. */
    let docId: number | null = null
    /** Where the Mac put the document: applied by the run once rrweb has drawn the batch. */
    let wanted: ScrollPoint | null = null
    const isDocument = (id: number): boolean => id === docId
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
      // The Mac's position, put on the copy at once and noted as the Mac's: its scroll event is not sent back.
      // Nothing else is noted: a batch without a scroll says nothing about where the finger is.
      onApplied: (frame) => {
        const to = wanted
        wanted = null
        if (to !== null) {
          scrollCopyTo(frame.contentDocument, to)
          const at = documentScroll(frame.contentDocument)
          if (at) pump?.noteRemote(at.x, at.y)
        }
        painter?.repaint()
      }
    })
    surface = {
      mount: (hello, events) => {
        const full = events.find((event) => event.type === FULL_SNAPSHOT)
        const root = (full?.data as { node?: { id?: unknown } } | undefined)?.node?.id
        docId = typeof root === 'number' ? root : null
        wanted = initialOffsetOf(events) ?? { x: 0, y: 0 }
        drawn.mount(hello, events)
      },
      apply: (events) => {
        const split = splitDocumentScroll(events, isDocument, pump?.recent(ECHO_MS) ?? [])
        if (split.scroll !== null) wanted = split.scroll
        drawn.apply(capture ? capture.remote(split.events) : split.events)
      },
      patch: (patch) => drawn.patch?.(patch),
      close: drawn.close
    }
    const fetchResource = options.fetchResource
    resources = fetchResource
      ? createResourceLoader({
          fetch: async (gen, ref, signal) => blobOf(await fetchResource(replicaResourcePath(options.browserId, gen, ref), signal))
        })
      : null
    apply = createReplicaApply({ surface, send, onPhase, onTile: (tile) => painter?.take(tile), ...(resources ? { resources } : {}) })
    // What this line costs, for the badge: counted by text length, reported at most twice a second.
    traffic = createTrafficMeter({
      report: (bytes) => {
        if (!stopped) options.onBytes?.(bytes)
      },
      now: timing.now,
      schedule: (run, ms) => {
        const handle = timing.later(run, ms)
        return () => timing.cancelLater(handle)
      }
    })
    drain()
    // The surface is ready: from here the bound is the Mac's silence, not code loading.
    if (!over && apply.phase().kind === 'loading') arm(mountMs())
  }

  // A LINE DIALLED NOW IS TIMED BY ITS SILENCE, whatever the code is doing: a Mac that says nothing
  // within the bound is the picture (never longer than the code's own bound). Once it has said
  // anything, the wait is the code's, to REPLICA_LOAD_MS from here (onmessage above); once the code is
  // ready, silence again, restarted only by what the applier accepts (take).
  arm(Math.min(mountMs(), loadMs))
  // The line first, the code beside it: the snapshot is on its way while rrweb loads.
  try {
    openLine()
  } catch {
    onPhase({ kind: 'picture', reason: 'broken' })
  }

  // A loader that throws as it is asked is a broken load like a rejected one: the picture, never a run that threw.
  let code: Promise<ReplayerMaker>
  try {
    code = options.loadReplayer()
  } catch (error) {
    code = Promise.reject(error)
  }

  Promise.all([host.ready, code]).then(
    ([doc, make]) => {
      if (stopped || over) return
      try {
        begin(doc, make)
      } catch {
        onPhase({ kind: 'picture', reason: 'broken' })
      }
    },
    () => {
      if (!stopped && !over) onPhase({ kind: 'picture', reason: 'broken' })
    }
  )

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      endDeadline()
      closeLine()
      early.clear()
      quiet()
      surface?.close()
      resources?.close()
      host.dispose()
    }
  }
}
