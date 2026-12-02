/**
 * The phone's replica run, timed (replica-load-time-real-chrome.integration.test.ts): the
 * real run on the Mac's real /replica socket, rrweb loaded the way the console
 * loads it (rrweb-replayer.ts, a chunk of its own here too), and the console's
 * idle warm-up (console/replica-warm.ts). Each step is marked once, in
 * performance.now() milliseconds: the card opened (start), the line dialled and
 * open, its first message, the code in hand, the copy native.
 */
import { startReplicaRun, type ReplicaSocket } from '../../src/renderer/src/replica/replica-run'
import { loadReplayer } from '../../src/renderer/src/replica/rrweb-replayer'
import { warmReplicaChunk } from '../../src/renderer/src/console/replica-warm'
import { applyReplicaParam } from '../../src/renderer/src/path/replica-flag'
import type { ReplicaPhase } from '../../src/renderer/src/replica/replica-apply'

const marks: Record<string, number> = {}
const mark = (name: string): void => {
  marks[name] ??= performance.now()
}
let phase: ReplicaPhase = { kind: 'loading' }

Object.assign(window, {
  timing: {
    /** The console's boot: rrweb's chunk asked for once the page is idle. */
    // The replica on for this page, as ?replica=1 does: it is off by default pending the security audit (path/replica-flag.ts).
    warm: () => {
      applyReplicaParam('?replica=1', null)
      warmReplicaChunk(window)
    },
    start(browserId: string, token: string): void {
      const wsBase = location.origin.replace(/^http/, 'ws')
      mark('start')
      startReplicaRun({
        browserId,
        container: document.getElementById('stage') as HTMLElement,
        openSocket: (path) => {
          mark('dial')
          const socket = new WebSocket(`${wsBase}${path}${path.includes('?') ? '&' : '?'}token=${token}`)
          socket.addEventListener('open', () => mark('open'))
          socket.addEventListener('message', () => mark('message'))
          return socket as unknown as ReplicaSocket
        },
        loadReplayer: () =>
          loadReplayer().then((make) => {
            mark('code')
            return make
          }),
        onPhase: (next) => {
          phase = next
          if (next.kind === 'native') mark('native')
        },
        onLineClosed: () => undefined
      })
    },
    phase: () => phase,
    marks: () => marks
  }
})
