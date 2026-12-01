/**
 * A CARD'S PAGE REPLICA, WHILE THE CARD IS OPEN ON THE PHONE/CONSOLE.
 *
 * Off unless the flag is on (path/replica-flag.ts) and this page is the
 * phone/console. On, the replica opens on the card's own viewer transport,
 * beside the picture's line and never instead of it: the same opener as the
 * live view (rtc-plane.ts · openWebSocket), so the same plane, the same
 * pairing credential, and on the relay the same sealed session, without which
 * it does not open at all (replica-line.ts). A plane move dials again, as the
 * picture's line does: a socket cannot move.
 *
 * A copy whose line drops is dialled again a few times, further apart each time;
 * a copy that fell back for any other reason (a first line that never drew one
 * included) stays the picture until the card is opened again. A card showing
 * the picture keeps it while a line is dialled: it is never blank to wait
 * (replica-redial.ts), and the run bounds every wait (REPLICA_MOUNT_MS).
 *
 * Beside the view, the hint over the copy (replica-acting.ts): the Mac did not
 * do what the finger asked (read-only), or a value was too long to send.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { apiPath } from '../api-base'
import { authHeaders } from '../auth-gate'
import { planeFetch } from '../plane-fetch'
import { replicaDataLow } from '../path/replica-data-flag'
import { replicaEnabled } from '../path/replica-flag'
import { openWebSocket } from '../rtc-plane'
import { useDataPlaneRoute } from '../use-data-plane'
import { currentClient } from '../useBrowserStream'
import { replicaLineAllowed, replicaLineFacts } from './replica-line'
import type { ReplicaHint } from './replica-acting'
import type { ReplicaView } from './replica-face'
import { redialWait, viewWhileDialing } from './replica-redial'
import { startReplicaRun, type ReplicaSocket } from './replica-run'
import { loadReplayer } from './rrweb-replayer'

export interface ReplicaStream {
  readonly view: ReplicaView
  readonly hint: ReplicaHint | null
  /** Text received on the replica socket since this card opened (replica-traffic.ts), for the badge. */
  readonly bytes: number
  /** Did this phone ask for the low-data plan (path/replica-data-flag.ts)? */
  readonly lowData: boolean
}

export function useReplicaStream(browserId: string, open: boolean, stage: RefObject<HTMLElement | null>): ReplicaStream {
  const [view, setView] = useState<ReplicaView>({ kind: 'off' })
  const [hint, setHint] = useState<ReplicaHint | null>(null)
  const [bytes, setBytes] = useState(0)
  const [lowData, setLowData] = useState(false)
  const [dial, setDial] = useState(0)
  const redials = useRef(0)
  const planeRoute = useDataPlaneRoute()

  useEffect(() => {
    if (!open) redials.current = 0
    setHint(null)
    // A card open starts its cost at zero (a redial starts a new run too).
    setBytes(0)
    const dataLow = replicaDataLow()
    setLowData(open && dataLow)
    const container = stage.current
    if (!open || !replicaEnabled() || currentClient() !== 'remote' || container === null) {
      setView({ kind: 'off' })
      return
    }
    if (!replicaLineAllowed(replicaLineFacts(browserId))) {
      setView({ kind: 'picture', reason: 'unsealed' })
      return
    }
    setView(viewWhileDialing)
    let redial: ReturnType<typeof setTimeout> | null = null
    const run = startReplicaRun({
      browserId,
      container,
      openSocket: (path) => openWebSocket(apiPath(path)) as unknown as ReplicaSocket,
      // A ref's bytes ride the plane the socket does: the direct link, the Mac's own address, or the sealed relay.
      fetchResource: (path, signal) => planeFetch(apiPath(path), { headers: authHeaders(), signal }),
      loadReplayer,
      onPhase: (phase) => {
        if (phase.kind === 'native') redials.current = 0
        setView(phase)
      },
      onHint: setHint,
      onBytes: setBytes,
      dataLow,
      onLineClosed: (afterMount) => {
        const wait = redialWait(redials.current, afterMount)
        if (wait === null) return
        redials.current += 1
        redial = setTimeout(() => setDial((n) => n + 1), wait)
      }
    })
    return () => {
      if (redial) clearTimeout(redial)
      run.stop()
      setHint(null)
    }
  }, [browserId, open, stage, planeRoute, dial])

  return { view, hint, bytes, lowData }
}
