/**
 * The phone's whole replica run on a real page (replica-tiles-real-chrome.integration.test.ts):
 * the host document, rrweb's Replayer, the capture, the tile painter and the
 * tile touch, exactly as the console runs them (replica-run.ts). The line is a
 * stand-in the test feeds with what the Mac's real socket said, and reads what
 * the phone sent back. Served under the console's own policy.
 */
import type { ReplicaPhase } from '../../src/renderer/src/replica/replica-apply'
import { startReplicaRun, type ReplicaSocket } from '../../src/renderer/src/replica/replica-run'
import { loadReplayer } from '../../src/renderer/src/replica/rrweb-replayer'

const sent: string[] = []
let line: ReplicaSocket | null = null
let phase: ReplicaPhase = { kind: 'loading' }

const stage = document.getElementById('stage') as HTMLElement

startReplicaRun({
  browserId: 'card-1',
  container: stage,
  openSocket: () => {
    const socket: ReplicaSocket = { readyState: 1, onmessage: null, onclose: null, onerror: null, send: (text) => void sent.push(text), close: () => undefined }
    line = socket
    return socket
  },
  loadReplayer,
  onPhase: (next) => (phase = next),
  onLineClosed: () => undefined
})

/** The copy's document: the host frame's, then rrweb's frame inside it. */
const copy = (): { doc: Document; offsets: { x: number; y: number } } | null => {
  const host = stage.querySelector('iframe')
  const hostDoc = host?.contentDocument
  const frame = hostDoc?.querySelector('iframe')
  const doc = frame?.contentDocument
  if (!host || !frame || !doc) return null
  const a = host.getBoundingClientRect()
  const b = frame.getBoundingClientRect()
  return { doc, offsets: { x: a.left + b.left, y: a.top + b.top } }
}

Object.assign(window, {
  tiles: {
    ready: () => line !== null,
    take: (text: string) => line?.onmessage?.({ data: text }),
    sent: () => sent.map((text) => JSON.parse(text) as unknown),
    phase: () => phase,
    /** How the copied element looks, and its box in this page's own coordinates. */
    look: (selector: string) => {
      const found = copy()
      const el = found?.doc.querySelector(selector) as HTMLElement | null | undefined
      if (!found || !el) return null
      const style = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        tag: el.localName,
        image: style.backgroundImage,
        size: style.backgroundSize,
        origin: style.backgroundOrigin,
        pointer: style.pointerEvents,
        box: { x: found.offsets.x + r.left, y: found.offsets.y + r.top, width: r.width, height: r.height }
      }
    }
  }
})
