/**
 * THE LEASH: cookrewd's stdin, which the app that launched it holds open (the
 * MyGo app, native/core/daemon · Daemon.Stop; the Electron shell,
 * shell/index.ts). When it ends — the app quit, or crashed — the daemon goes
 * too, so it is never left listening with nobody to stop it.
 *
 * It goes AS A QUIT. It used to be a bare process.exit, which skipped the
 * quit's drain (index.ts · before-quit): the one place each browser card's
 * Chrome is closed (browserManager.shutdown), and where the store, the events
 * and the panes are flushed. Every quit of the MyGo app, which stops the daemon
 * by this leash, left every card's Chrome running under launchd until the next
 * launch reaped it (orphan-chrome.ts); on 2026-12-03 the e2e runs alone had
 * left 30 of them, 210 processes and 2.46 GB. The drain gets LEASH_DRAIN_MS;
 * past it the process exits anyway, and headless-chrome.ts kills whatever
 * Chrome is still running on the way out.
 */

/**
 * How long a dropped leash waits for the quit's drain: what the app waits for
 * it (connect_desktop.go · quitsWithTheDaemon, shell/index.ts · DAEMON_DRAIN_MS).
 */
export const LEASH_DRAIN_MS = 15_000

export interface Leash {
  /** Main is loaded, and this quits it: a leash that has already dropped quits now. */
  quitWith(quit: () => void): void
}

/** Hold `stdin` as the leash; when it ends, quit (once main can), and exit after `drainMs` at most. */
export function holdLeash(
  stdin: NodeJS.ReadableStream,
  exit: (code: number) => void = (code) => process.exit(code),
  drainMs = LEASH_DRAIN_MS
): Leash {
  let quit: (() => void) | null = null
  let dropped = false
  const run = (fn: () => void): void => {
    try {
      fn()
    } catch (error) {
      // The bound below still ends the process.
      console.error('[cookrewd] the quit after the leash dropped failed:', error)
    }
  }
  const drop = (): void => {
    if (dropped) return
    dropped = true
    setTimeout(() => exit(0), drainMs)
    if (quit) run(quit)
  }
  stdin.on('end', drop)
  stdin.on('error', drop)
  stdin.resume()
  return {
    quitWith(fn) {
      quit = fn
      if (dropped) run(fn)
    }
  }
}
