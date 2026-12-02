import { replicaFit } from '../../src/renderer/src/replica/replica-face'
import { startReplicaRun, type ReplicaRun, type ReplicaSocket } from '../../src/renderer/src/replica/replica-run'
import { loadReplayer } from '../../src/renderer/src/replica/rrweb-replayer'

interface P2StageHooks {
  open(path: string): void
  send(text: string): void
  close(): void
}

let run: ReplicaRun | undefined
let last = 'none'
const sent: string[] = []
/** Messages that came before the run attached its onmessage (it attaches just after openSocket returns). */
const pending: string[] = []
const flush = (): void => {
  while (pending.length > 0) {
    const data = pending.shift() as string
    socket?.onmessage?.({ data })
  }
}
let socket: ReplicaSocket | undefined
let openedPath = ''

function unmount(): void {
  run?.stop()
  run = undefined
  socket = undefined
}

function mount(container: HTMLElement, browserId: string, hooks: P2StageHooks): void {
  unmount()
  const stage = document.createElement('div')
  Object.assign(stage.style, { position: 'absolute', transformOrigin: '0 0', overflow: 'hidden', background: '#fff', borderRadius: '10px' })
  container.replaceChildren(stage)
  run = startReplicaRun({
    browserId,
    container: stage,
    loadReplayer,
    openSocket(path) {
      openedPath = path
      socket = { readyState: 1, onmessage: null, onclose: null, onerror: null, send: (t) => { sent.push(t.slice(0, 90)); hooks.send(t) }, close: hooks.close }
      hooks.open(path)
      return socket
    },
    onPhase(phase) {
      last = JSON.stringify(phase)
      container.dataset.phase = phase.kind
      container.style.visibility = phase.kind === 'native' ? 'visible' : 'hidden'
      if (phase.kind !== 'native') return
      const fit = replicaFit({ w: container.clientWidth, h: container.clientHeight }, phase.vw, phase.vh)
      Object.assign(stage.style, { left: `${fit.left}px`, top: `${fit.top}px`, width: `${fit.width}px`, height: `${fit.height}px`, transform: `scale(${fit.scale})` })
    },
    onLineClosed() {}
  })
}

Object.assign(globalThis, { p2Replica: {
  mount,
  unmount,
  take: (data: string) => { pending.push(data); setTimeout(flush, 0) },
  debug: () => JSON.stringify({ phase: last, socket: !!socket, opened: openedPath, sent: sent.slice(-3) }),
  closed: () => socket?.onclose?.()
} })
