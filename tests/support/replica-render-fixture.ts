/**
 * The phone's replica pieces on a real page, without the card around them:
 * the host document, the applier and rrweb's Replayer (replica-render.integration.test.ts).
 * The page is served with the console's own policy, so rrweb runs as the
 * console runs it: script-src 'self', no eval.
 */
import type { ReplicaUp } from '../../src/shared/replica-wire'
import { createReplicaApply, type ReplicaApply, type ReplicaPhase } from '../../src/renderer/src/replica/replica-apply'
import { createReplicaHost, type ReplicaHost } from '../../src/renderer/src/replica/replica-host-doc'
import { createRrwebSurface } from '../../src/renderer/src/replica/replica-surface'
import { loadReplayer } from '../../src/renderer/src/replica/rrweb-replayer'

const sent: ReplicaUp[] = []
let apply: ReplicaApply | null = null
let host: ReplicaHost | null = null
let hostDoc: Document | null = null
let frame: HTMLIFrameElement | null = null
let phase: ReplicaPhase = { kind: 'loading' }

const inner = (): Document | null => frame?.contentDocument ?? null

Object.assign(window, {
  replica: {
    sent,
    async start(): Promise<boolean> {
      host = createReplicaHost(document.getElementById('stage')!)
      const [doc, make] = await Promise.all([host.ready, loadReplayer()])
      hostDoc = doc
      const surface = createRrwebSurface({ root: () => doc.body, make, onMounted: (made) => (frame = made) })
      apply = createReplicaApply({ surface, send: (msg) => sent.push(msg), onPhase: (next) => (phase = next) })
      return true
    },
    take: (msg: unknown) => apply?.take(msg),
    phase: () => phase,
    walls: () => ({
      hostSandbox: host?.frame.getAttribute('sandbox') ?? null,
      hostPolicy: hostDoc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null,
      hostScripts: hostDoc?.querySelectorAll('script').length ?? -1,
      innerSandbox: frame?.getAttribute('sandbox') ?? null
    }),
    text: (selector: string) => inner()?.querySelector(selector)?.textContent ?? null,
    scrollY: () => inner()?.scrollingElement?.scrollTop ?? null,
    /** What a page script would try: a script and an inline handler, put straight into the copy. */
    plant(probe: string): void {
      const doc = inner()
      if (!doc) return
      const script = doc.createElement('script')
      script.textContent = 'parent.parent.__replicaRan = "script"'
      doc.body.appendChild(script)
      const img = doc.createElement('img')
      img.setAttribute('src', `${probe}/planted.png`)
      img.setAttribute('onerror', 'parent.parent.__replicaRan = "handler"')
      doc.body.appendChild(img)
    },
    /** Fonts loaded and two frames painted. */
    async settled(): Promise<boolean> {
      const doc = inner()
      if (!doc) return false
      await doc.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      return true
    }
  }
})
