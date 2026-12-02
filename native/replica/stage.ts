/**
 * THE REPLICA'S STAGE IN THE CONSOLE (prototype, P2 2026-12-02).
 *
 * The console is Go compiled to WebAssembly, and MyGo's browsers have no web
 * views (docs/ui/web-view.md: "Browsers (GOOS=js) have no web views"), so the
 * page's copy cannot live inside the canvas. This puts it where a DOM can go:
 * a frame the page draws at the card's box, over the canvas, holding the
 * renderer's own replica code — the same snapshot/incremental apply, the same
 * sandboxed host document, the same rrweb replayer the phone uses
 * (replica-apply.ts, replica-host-doc.ts, replica-surface.ts).
 *
 * Go owns the box (it knows where the card is, and every frame it moves the
 * element), the line (core/source's socket bridge) and the flag; this file owns
 * only the drawing, and says back what it drew (`phase`).
 *
 * Built by native/replica/build.mjs into stage.js, which the Go side embeds.
 */
import { createReplicaApply, type ReplicaApply, type ReplicaPhase } from '@repo/src/renderer/src/replica/replica-apply'
import { createReplicaHost, type ReplicaHost } from '@repo/src/renderer/src/replica/replica-host-doc'
import { createRrwebSurface } from '@repo/src/renderer/src/replica/replica-surface'
import { loadReplayer } from '@repo/src/renderer/src/replica/rrweb-replayer'

export interface P2StageHooks {
  /** What the copy asks its Mac for (a resync, "native drawn"), as JSON. */
  readonly send: (json: string) => void
  /** The copy's phase, as JSON: {kind:'loading'} | {kind:'native',…} | {kind:'picture',reason}. */
  readonly phase: (json: string) => void
  /** Something went wrong here rather than in the copy (no host, no replayer). */
  readonly failed: (why: string) => void
}

let host: ReplicaHost | null = null
let apply: ReplicaApply | null = null
let ready: Promise<boolean> | null = null
/** Messages that came before the copy was ready (the line opens with the card). */
const waiting: string[] = []

/** Mounts the copy into el: a host frame, rrweb's replayer, the wire's apply. */
export function p2Mount(el: HTMLElement, hooks: P2StageHooks): Promise<boolean> {
  p2Unmount()
  ready = (async () => {
    try {
      host = createReplicaHost(el)
      const doc = await host.ready
      const make = await loadReplayer()
      if (host === null) return false
      const surface = createRrwebSurface({ root: () => doc.body, make })
      apply = createReplicaApply({
        surface,
        send: (msg) => hooks.send(JSON.stringify(msg)),
        onPhase: (phase: ReplicaPhase) => hooks.phase(JSON.stringify(phase))
      })
      // What arrived while the host frame and rrweb were loading, in the order it came.
      for (const json of waiting.splice(0)) apply.take(JSON.parse(json))
      return true
    } catch (error) {
      hooks.failed(error instanceof Error ? error.message : String(error))
      return false
    }
  })()
  return ready
}

/** One message off the line, as JSON; anything that is not a replica message is ignored. */
export function p2Take(json: string): void {
  if (apply === null) {
    waiting.push(json)
    if (waiting.length > 64) waiting.shift()
    return
  }
  apply.take(JSON.parse(json))
}

/** The line or the card closed: the copy goes. */
export function p2End(reason: string): void {
  apply?.end(reason as never)
}

export function p2Unmount(): void {
  waiting.length = 0
  apply?.end('closed' as never)
  apply = null
  host?.dispose()
  host = null
  ready = null
}

/** For the prototype's probe: what the stage has done so far. */
export function p2Debug(): string {
  return JSON.stringify({ mounted: apply !== null, waiting: waiting.length, phase: apply ? apply.phase() : null })
}

;(globalThis as unknown as { p2Replica: unknown }).p2Replica = { mount: p2Mount, take: p2Take, end: p2End, unmount: p2Unmount, debug: p2Debug }
