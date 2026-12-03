/**
 * A CARD'S LAYOUT STREAM, WHILE THE CARD IS OPEN ON THE PHONE/CONSOLE.
 *
 * The same rules as the page replica's line (replica/use-replica-stream.ts):
 * opened on the card's own viewer transport (rtc-plane.ts · openWebSocket),
 * never over the relay in the clear (replica-line.ts: an unsealed relay is the
 * picture without dialing), dialled again a few times after a line that drew
 * a page drops (replica-redial.ts), and never blank to wait: the run bounds
 * every wait and any failure is the picture.
 *
 * The run (WebGL, text, video) is a chunk of its own, fetched here by a
 * dynamic import: nothing of it is on the console's first load, nor in the
 * browser layer's own chunk.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { apiPath } from '../api-base'
import { openWebSocket } from '../rtc-plane'
import { useDataPlaneRoute } from '../use-data-plane'
import { currentClient } from '../useBrowserStream'
import type { ReplicaView } from '../replica/replica-face'
import { replicaLineAllowed, replicaLineFacts } from '../replica/replica-line'
import { redialWait, viewWhileDialing } from '../replica/replica-redial'
import type { ReplicaSocket } from '../replica/replica-run'
import type { LayoutRun } from './layout-run'

export interface LayoutStream {
  readonly view: ReplicaView
  /** Text received on the line since this card opened, for the badge. */
  readonly bytes: number
  /** The Mac refused the finger just now (an agent holds the card); null when there is nothing to say. */
  readonly hint: 'readonly' | null
}

/** How long the read-only hint stays (as the page replica's REPLICA_HINT_MS). */
const HINT_MS = 2500

/** The run's module, loaded once per page. */
const loadRun = (): Promise<typeof import('./layout-run')> => import('./layout-run')

export function useLayoutStream(browserId: string, open: boolean, stage: RefObject<HTMLElement | null>): LayoutStream {
  const [view, setView] = useState<ReplicaView>({ kind: 'off' })
  const [bytes, setBytes] = useState(0)
  const [hint, setHint] = useState<'readonly' | null>(null)
  const [dial, setDial] = useState(0)
  const redials = useRef(0)
  const planeRoute = useDataPlaneRoute()

  useEffect(() => {
    if (!open) redials.current = 0
    setBytes(0)
    const container = stage.current
    if (!open || currentClient() !== 'remote' || container === null) {
      setView({ kind: 'off' })
      return
    }
    if (!replicaLineAllowed(replicaLineFacts(browserId))) {
      setView({ kind: 'picture', reason: 'unsealed' })
      return
    }
    setView(viewWhileDialing)
    let cancelled = false
    let run: LayoutRun | null = null
    let redial: ReturnType<typeof setTimeout> | null = null
    let hintTimer: ReturnType<typeof setTimeout> | null = null
    loadRun()
      .then((module) => {
        if (cancelled) return
        run = module.startLayoutRun({
          browserId,
          container,
          openSocket: (path) => openWebSocket(apiPath(path)) as unknown as ReplicaSocket,
          onPhase: (phase) => {
            if (phase.kind === 'native') redials.current = 0
            setView(phase)
          },
          onBytes: setBytes,
          onHint: (next) => {
            setHint(next)
            if (hintTimer) clearTimeout(hintTimer)
            hintTimer = setTimeout(() => setHint(null), HINT_MS)
          },
          onLineClosed: (afterMount) => {
            const wait = redialWait(redials.current, afterMount)
            if (wait === null) return
            redials.current += 1
            redial = setTimeout(() => setDial((n) => n + 1), wait)
          }
        })
      })
      .catch((error: unknown) => {
        console.error('The layout stream could not load; the card is the picture:', error)
        if (!cancelled) setView({ kind: 'picture', reason: 'broken' })
      })
    return () => {
      cancelled = true
      if (redial) clearTimeout(redial)
      if (hintTimer) clearTimeout(hintTimer)
      setHint(null)
      run?.stop()
    }
  }, [browserId, open, stage, planeRoute, dial])

  return { view, bytes, hint }
}
