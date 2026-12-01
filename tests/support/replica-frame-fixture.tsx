/**
 * The console's browser card with the replica on (?off leaves the flag off):
 * ReplicaFrame over the untouched picture, every socket a test socket that
 * says which path it was opened on (replica-render.integration.test.ts).
 */
import { createRoot } from 'react-dom/client'
import { ReplicaFrame } from '../../src/renderer/src/replica/ReplicaFrame'
import { REPLICA_FLAG } from '../../src/renderer/src/path/replica-flag'

const sockets: TestSocket[] = []

class TestSocket {
  static readonly OPEN = 1
  readyState = 0
  readonly sent: Record<string, unknown>[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null

  constructor(readonly url: string) {
    sockets.push(this)
  }
  open(): void {
    this.readyState = TestSocket.OPEN
    this.onopen?.()
  }
  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
  /** The line fails, as a refused or broken socket does: an error, then the close. */
  fail(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onerror?.()
    this.onclose?.()
  }
  send(json: string): void {
    this.sent.push(JSON.parse(json))
  }
  receive(message: object): void {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

// Default on now: the fixture keeps an explicit choice either way.
localStorage.setItem(REPLICA_FLAG, location.search.includes('off') ? '0' : '1')

Object.assign(window, { COOKREW_MOBILE: 1, WebSocket: TestSocket })

/** The newest socket on that path: a line dialled again is the one that counts. */
const byPath = (part: string): TestSocket | undefined => [...sockets].reverse().find((socket) => socket.url.includes(part))
const stage = (): HTMLElement | null => document.querySelector('.replica-stage')
const innerDoc = (): Document | null => {
  const host = stage()?.querySelector('iframe')?.contentDocument
  return host?.querySelector('iframe')?.contentDocument ?? null
}

Object.assign(window, {
  card: {
    sockets,
    replica: () => byPath('/replica'),
    stream: () => byPath('/stream'),
    face: () => document.querySelector<HTMLElement>('.replica-face')?.dataset.replica ?? null,
    badge: () => document.querySelector('.replica-badge')?.textContent ?? null,
    stageShown: () => {
      const element = stage()
      return element !== null && getComputedStyle(element).visibility === 'visible'
    },
    hint: () => document.querySelector('.replica-hint')?.textContent ?? null,
    /** Where a finger lands on a node of the copy, in this page's coordinates: two frames deep, through the stage's scale. */
    point: (selector: string) => {
      const host = stage()?.querySelector('iframe')
      const inner = host?.contentDocument?.querySelector('iframe')
      const node = inner?.contentDocument?.querySelector(selector)
      if (!host || !inner || !node) return null
      const h = host.getBoundingClientRect()
      const scale = h.width / host.offsetWidth
      const i = inner.getBoundingClientRect()
      const n = node.getBoundingClientRect()
      return { x: h.left + (i.left + n.left + n.width / 2) * scale, y: h.top + (i.top + n.top + n.height / 2) * scale }
    },
    value: (selector: string) => innerDoc()?.querySelector<HTMLInputElement>(selector)?.value ?? null,
    scrollTo: (y: number) => innerDoc()?.scrollingElement?.scrollTo(0, y),
    scrollY: () => innerDoc()?.scrollingElement?.scrollTop ?? null,
    replicaLines: () => sockets.filter((socket) => socket.url.includes('/replica')).length,
    /** Every position the copy's document scrolled through, from now on. */
    trace: [] as number[],
    watchScroll: () => {
      const doc = innerDoc()
      doc?.addEventListener('scroll', () => (window as unknown as { card: { trace: number[] } }).card.trace.push(Math.round(doc.scrollingElement?.scrollTop ?? -1)), { passive: true })
    },
    /**
     * A Mac that does what the finger asks and echoes it: every rscroll comes
     * back `ms` later as a recorded scroll change of the document (id 1), the
     * change batches numbered on from `after`.
     */
    echoMac: (ms: number, after: number) => {
      let seq = after
      let seen = 0
      setInterval(() => {
        const line = byPath('/replica')
        if (!line) return
        const scrolls = line.sent.filter((message) => message.t === 'rscroll')
        for (const message of scrolls.slice(seen)) {
          setTimeout(() => {
            seq += 1
            line.receive({ t: 'rmut', gen: 1, seq, ops: JSON.stringify([{ type: 3, timestamp: Date.now(), data: { source: 3, id: 1, x: 0, y: message.y } }]) })
          }, ms)
        }
        seen = scrolls.length
      }, 10)
    },
    text: (selector: string) => innerDoc()?.querySelector(selector)?.textContent ?? null
  }
})

createRoot(document.getElementById('root')!).render(
  <ReplicaFrame browserId="r1" open streamEnabled desktopStreamToken={null} fallback="loading" />
)
