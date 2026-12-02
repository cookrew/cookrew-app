/**
 * RRWEB'S CHUNK, FETCHED WHILE THE CONSOLE IS IDLE (QA 2026-12-01, load time).
 *
 * The page replica draws a card with rrweb's Replayer, a chunk of its own of
 * about half a megabyte of source (replica/rrweb-replayer.ts), and the first
 * card opened on a phone used to wait for it. The console's boot asks for it
 * here instead, once the page has loaded, drawn a frame and gone idle, so a
 * card opened later finds it in hand: rrweb-replayer.ts keeps the one promise,
 * so a card opened while it is still coming waits for that same fetch.
 *
 * Guarded three ways: only with the replica on (path/replica-flag.ts, read again
 * when the moment comes), never during the first paint, and a fetch that fails
 * says nothing (the card asks again when it opens; rrweb-replayer.ts forgets a
 * failed load). The replica's modules are reached through a dynamic import only,
 * so none of them rides the console's first load (console-first-load.test.ts).
 */
import { replicaEnabled } from '../path/replica-flag'

/** The longest an idle callback may be put off on a page that is never idle. */
export const WARM_IDLE_TIMEOUT_MS = 5000
/** Without requestIdleCallback (Safari): how long after the first frame to ask. */
export const WARM_FALLBACK_MS = 1500

export interface WarmDeps {
  readonly enabled: () => boolean
  readonly prefetch: () => Promise<unknown>
  /** Runs its callback at the moment to fetch (afterFirstPaintIdle); may run it more than once. */
  readonly schedule: (run: () => void) => void
}

/** The parts of a window the idle moment is found with. */
export interface IdleWindow {
  readonly document: { readonly readyState: string }
  addEventListener(type: 'load', listener: () => void, options?: { once?: boolean }): void
  requestAnimationFrame(run: () => void): unknown
  setTimeout(run: () => void, ms: number): unknown
  requestIdleCallback?: (run: () => void, options?: { timeout?: number }) => unknown
}

const safely = (read: () => boolean): boolean => {
  try {
    return read()
  } catch {
    return false
  }
}

/** Ask for the chunk once, at the scheduled moment, with the replica on; any failure is nobody's business. */
export function warmWhenIdle(deps: WarmDeps): void {
  if (!safely(deps.enabled)) return
  let asked = false
  deps.schedule(() => {
    if (asked || !safely(deps.enabled)) return
    asked = true
    try {
      void deps.prefetch().catch(() => undefined)
    } catch {
      // No import() here: the card loads it when it opens.
    }
  })
}

/**
 * After the page has loaded and a frame has been drawn, when the browser is idle
 * (or, without requestIdleCallback, a while after that frame): never in the
 * middle of the first paint.
 */
export const afterFirstPaintIdle =
  (win: IdleWindow) =>
  (run: () => void): void => {
    const idle = (): void => {
      if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(run, { timeout: WARM_IDLE_TIMEOUT_MS })
      else win.setTimeout(run, WARM_FALLBACK_MS)
    }
    const painted = (): void => void win.requestAnimationFrame(idle)
    if (win.document.readyState === 'complete') painted()
    else win.addEventListener('load', painted, { once: true })
  }

const loadReplayerChunk = (): Promise<unknown> => import('../replica/rrweb-replayer').then((module) => module.loadReplayer())

/** The console's boot: rrweb's chunk fetched once the page is idle, with the replica on. */
export function warmReplicaChunk(win: IdleWindow, prefetch: () => Promise<unknown> = loadReplayerChunk): void {
  warmWhenIdle({ enabled: () => replicaEnabled(), prefetch, schedule: afterFirstPaintIdle(win) })
}
