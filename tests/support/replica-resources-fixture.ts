/**
 * The phone's whole replica run on a real page (replica-resources-real-chrome.integration.test.ts):
 * the real socket to the Mac's route, the real resource fetch on `…/replica/res`,
 * the sandboxed host, rrweb. What the copy drew is read back through the frames.
 */
import { startReplicaRun, type ReplicaSocket } from '../../src/renderer/src/replica/replica-run'
import { loadReplayer } from '../../src/renderer/src/replica/rrweb-replayer'
import type { ReplicaPhase } from '../../src/renderer/src/replica/replica-apply'

let phase: ReplicaPhase = { kind: 'loading' }
/** Every phase the run went through, with when (Date.now): a test reads the order back. */
const phaseLog: { kind: string; gen?: number; reason?: string; at: number }[] = []
/** Wall-clock (Date.now) of the run starting and of the copy first being native. */
let startedAt: number | null = null
let nativeAt: number | null = null

/** The copy rrweb built: the host frame's document, then rrweb's own frame inside it. */
const copy = (): Document | null => {
  const host = document.querySelector<HTMLIFrameElement>('#stage iframe')?.contentDocument ?? null
  return host?.querySelector('iframe')?.contentDocument ?? null
}

Object.assign(window, {
  replica: {
    start(browserId: string, token: string): void {
      const wsBase = location.origin.replace(/^http/, 'ws')
      startedAt = Date.now()
      startReplicaRun({
        browserId,
        container: document.getElementById('stage') as HTMLElement,
        // The path may carry its own query (`?enc=gzip`): the token joins it, as auth-gate.ts · tokenParam does.
        openSocket: (path) => new WebSocket(`${wsBase}${path}${path.includes('?') ? '&' : '?'}token=${token}`) as unknown as ReplicaSocket,
        fetchResource: (path, signal) => fetch(`${path}&token=${token}`, { signal }),
        loadReplayer,
        onPhase: (next) => {
          phase = next
          phaseLog.push({
            kind: next.kind,
            ...(next.kind === 'native' ? { gen: next.gen } : {}),
            ...(next.kind === 'picture' ? { reason: next.reason } : {}),
            at: Date.now()
          })
          if (next.kind === 'native' && nativeAt === null) nativeAt = Date.now()
        },
        onLineClosed: () => undefined
      })
    },
    phase: () => phase,
    phases: () => phaseLog,
    /** A field of the copy: its value as the copy holds it, or null when no copy is drawn. */
    field: (selector: string) => {
      const input = copy()?.querySelector<HTMLInputElement>(selector)
      return input ? { value: input.value, type: input.type } : null
    },
    timing: () => ({ startedAt, nativeAt }),
    /** The computed background-image of a node of the copy. */
    bg: (selector: string) => {
      const doc = copy()
      const box = doc?.querySelector(selector)
      return box && doc?.defaultView ? doc.defaultView.getComputedStyle(box).backgroundImage : null
    },
    image: () => {
      const img = copy()?.querySelector<HTMLImageElement>('#pic')
      return img ? { src: img.getAttribute('src'), complete: img.complete, naturalWidth: img.naturalWidth } : null
    },
    background: () => {
      const doc = copy()
      const box = doc?.querySelector('.b')
      return box && doc?.defaultView ? doc.defaultView.getComputedStyle(box).backgroundImage : null
    },
    link: () => copy()?.querySelector('#out')?.getAttribute('href') ?? null
  }
})
