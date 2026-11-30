/**
 * ONE RUN OF A CARD'S REPLICA: a host frame, rrweb, the line, the scroll.
 *
 * The host document loads and rrweb's chunk is fetched first; only then is the
 * line opened, so nothing the Mac says has to wait for either. Each message is
 * parsed and handed to the applier (replica-apply.ts). The copy's own scroll
 * goes back as rscroll intents for the gen on screen (replica-scroll.ts).
 *
 * The run ends three ways: the card closes (stop), the copy falls back to the
 * picture (the line is closed: the Mac stops recording for it), or the line
 * closes under it (onLineClosed, so the hook can dial again). Nothing here
 * touches the picture's own line (useBrowserStream.ts).
 */
import type { ReplicaUp } from '../../../shared/replica-wire'
import { createReplicaApply, type ReplicaApply, type ReplicaPhase, type ReplicaSurface } from './replica-apply'
import { createReplicaHost, type ReplicaHost } from './replica-host-doc'
import { replicaPath } from './replica-line'
import { createScrollPump, documentScroll, type ScrollPump } from './replica-scroll'
import { createRrwebSurface, type ReplayerMaker } from './replica-surface'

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
  readonly createHost?: (container: HTMLElement) => ReplicaHost
}

export interface ReplicaRun {
  stop(): void
}

const browserTiming = {
  now: () => performance.now(),
  frame: (run: () => void) => requestAnimationFrame(run),
  cancelFrame: (handle: unknown) => cancelAnimationFrame(handle as number),
  later: (run: () => void, ms: number) => setTimeout(run, ms),
  cancelLater: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export function startReplicaRun(options: ReplicaRunOptions): ReplicaRun {
  const host = (options.createHost ?? createReplicaHost)(options.container)
  let stopped = false
  let socket: ReplicaSocket | null = null
  let apply: ReplicaApply | null = null
  let surface: ReplicaSurface | null = null
  let pump: ScrollPump | null = null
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

  const begin = (doc: Document, make: ReplayerMaker): void => {
    let frameDoc: Document | null = null
    pump = createScrollPump({
      ...browserTiming,
      read: () => documentScroll(frameDoc),
      send: (x, y) => {
        const gen = apply?.mountedGen()
        if (gen !== null && gen !== undefined) send({ t: 'rscroll', gen, id: 0, x, y })
      }
    })
    surface = createRrwebSurface({
      root: () => doc.body,
      make,
      onMounted: (frame) => {
        frameDoc = frame.contentDocument
        watch(frame)
      },
      // Where the Mac's changes left the copy is the Mac's position, not the finger's.
      onApplied: (frame) => {
        const at = documentScroll(frame.contentDocument)
        if (at) pump?.noteRemote(at.x, at.y)
      }
    })
    apply = createReplicaApply({ surface, send, onPhase })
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
      host.dispose()
    }
  }
}
