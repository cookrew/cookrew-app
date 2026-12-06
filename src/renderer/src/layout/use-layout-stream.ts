/**
 * A CARD'S LAYOUT STREAM, WHILE THE CARD IS OPEN ON THE PHONE/CONSOLE.
 *
 * The same rules as the live view's line:
 * opened on the card's own viewer transport (rtc-plane.ts · openWebSocket),
 * never over the relay in the clear (layout-line.ts: an unsealed relay is the
 * picture without dialing), dialled again a few times after a line that drew
 * a page drops (layout-redial.ts), and never blank to wait: the run bounds
 * every wait and any failure is the picture.
 *
 * THE LINE IS THE LIVE VIEW'S (0.7.13, 2026-12-06). The facts read the OPEN direct link, not the plane's word,
 * so a direct line that has just died is the relay — where the live view already is. A direct line that dies
 * before drawing is redialled a bounded number of times so the relay takes over; the relay is dialled only
 * sealed, and an unanswered sealed question is waited for (bounded) rather than read as "not sealed".
 *
 * The run (WebGL, text, video) is a chunk of its own, fetched here by a
 * dynamic import: nothing of it is on the console's first load, nor in the
 * browser layer's own chunk.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { apiPath, clientBase } from '../api-base'
import { openWebSocket, rtcLink } from '../rtc-plane'
import { onSealPinned, probeSettled } from '../path/seal-plane'
import { SEAL_DECIDE_MS } from '../path/rtc-offer'
import { useDataPlaneRoute } from '../use-data-plane'
import { currentClient } from '../useBrowserStream'
import type { LayoutView } from './layout-face'
import { decideLayoutLine, layoutLineAllowed, layoutLineFacts, layoutSealUrl } from './layout-line'
import { directRecoveryWait, redialWait, viewWhileDialing } from './layout-redial'

import type { LayoutRun, LayoutSocket } from './layout-run'

export interface LayoutStream {
  readonly view: LayoutView
  /** Text received on the line since this card opened, for the badge. */
  readonly bytes: number
  /** The Mac refused the finger just now (an agent holds the card); null when there is nothing to say. */
  readonly hint: 'readonly' | null
}

/** How long the read-only hint stays. */
const HINT_MS = 2500
/** WebSocket.CLOSED: a socket that never opens, so a line gone between the facts and the dial is a close. */
const CLOSED = 3

/** The run's module, loaded once per page. */
const loadRun = (): Promise<typeof import('./layout-run')> => import('./layout-run')

/**
 * A layout socket that is already closed. The direct link went between the facts that allowed it and the dial;
 * the run sees a close and the hook redials, rather than `openWebSocket` falling to the relay's plain bridge —
 * the one line a layout list may not take.
 */
const closedSocket = (): LayoutSocket => {
  const socket: LayoutSocket = {
    readyState: CLOSED,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: () => undefined,
    close: () => undefined
  }
  queueMicrotask(() => socket.onclose?.())
  return socket
}

export function useLayoutStream(browserId: string, open: boolean, stage: RefObject<HTMLElement | null>): LayoutStream {
  const [view, setView] = useState<LayoutView>({ kind: 'off' })
  const [bytes, setBytes] = useState(0)
  const [hint, setHint] = useState<'readonly' | null>(null)
  const [dial, setDial] = useState(0)
  const redials = useRef(0)
  const directRecoveries = useRef(0)
  const sealWaits = useRef(0)
  const planeRoute = useDataPlaneRoute()

  // The machine was found to speak sealed while this card is open: ask again now, sealed, rather than leave the
  // card on the picture because the first dial found the question unanswered (path/seal-plane.ts · onSealPinned).
  useEffect(() => {
    if (!open) return undefined
    return onSealPinned((base) => {
      if (base !== clientBase()) return
      sealWaits.current = 0
      setDial((n) => n + 1)
    })
  }, [open])

  useEffect(() => {
    if (!open) {
      redials.current = 0
      directRecoveries.current = 0
      sealWaits.current = 0
    }
    setBytes(0)
    const container = stage.current
    if (!open || currentClient() !== 'remote' || container === null) {
      setView({ kind: 'off' })
      return
    }
    const facts = layoutLineFacts(browserId)
    const decision = decideLayoutLine(facts)
    // The sealed question has not been answered: wait for the try (bounded), never call the machine unsealed
    // because its session is momentarily missing. One wait per card open; then the answer stands.
    if (decision === 'wait-seal' && sealWaits.current < 1) {
      sealWaits.current += 1
      setView({ kind: 'loading' })
      let cancelled = false
      const askAgain = (): void => {
        if (!cancelled) setDial((n) => n + 1)
      }
      const timer = setTimeout(askAgain, SEAL_DECIDE_MS)
      void probeSettled(layoutSealUrl(browserId)).then(askAgain, askAgain)
      return () => {
        cancelled = true
        clearTimeout(timer)
      }
    }
    if (!layoutLineAllowed(facts)) {
      setView({ kind: 'picture', reason: 'unsealed' })
      return
    }
    setView(viewWhileDialing)
    const line: 'rtc' | 'relay' = decision === 'rtc' ? 'rtc' : 'relay'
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
          line,
          openSocket: (path) => {
            // The direct link went since the facts were read: a close and a redial, never the plain relay bridge.
            if (line === 'rtc' && rtcLink() === null) return closedSocket()
            return openWebSocket(apiPath(path)) as unknown as LayoutSocket
          },
          onPhase: (phase) => {
            if (phase.kind === 'native') {
              redials.current = 0
              directRecoveries.current = 0
              sealWaits.current = 0
            }
            setView(phase)
          },
          onBytes: setBytes,
          onHint: (next) => {
            setHint(next)
            if (hintTimer) clearTimeout(hintTimer)
            hintTimer = setTimeout(() => setHint(null), HINT_MS)
          },
          onLineClosed: (afterMount) => {
            // A line that drew is redialled. A first line that never drew is not on the relay (the Mac refused
            // it), but on the direct link it is: the link died, and the relay underneath it takes the next dial.
            const wait = afterMount
              ? redialWait(redials.current, true)
              : line === 'rtc'
                ? directRecoveryWait(directRecoveries.current)
                : null
            if (wait === null) return
            if (afterMount) redials.current += 1
            else directRecoveries.current += 1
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
