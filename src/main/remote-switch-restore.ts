/**
 * THE SWITCH COMES BACK ONCE ITS KEY IS HERE.
 *
 * The mark that keeps remote control on across a restart is sealed under the
 * app's key (remote-switch-memory.ts). Under the native app that key is handed
 * to this process after launch, so the one read at boot found no key, took the
 * mark for "off", and every restart left the Mac closed until someone pressed
 * the switch at it again.
 *
 * So the read is repeated while a mark is kept and its key is still on the way:
 * often at first, then at the pace the key itself is asked for again. It ends
 * when the key came (the mark then says on, or is not ours and says off), or
 * when the mark is gone (off was pressed, or wrong passwords closed the door).
 * Nothing here turns the switch on: only a mark the app's key opens does.
 */

export const RESTORE_FAST_MS = 500
export const RESTORE_FAST_FOR_MS = 60_000
export const RESTORE_SLOW_MS = 30_000

export interface SwitchRestoreDeps {
  /** remoteDesk.restoreSwitch: on only when the kept mark opens. */
  restore(): void
  /** SwitchMemory.waiting: a mark is kept and its key is not here yet. */
  waiting(): boolean
  now?(): number
  /** setTimeout by default, not holding the process open. */
  later?(run: () => void, ms: number): void
}

export function restoreSwitchWhenKeyed(deps: SwitchRestoreDeps): void {
  const now = deps.now ?? Date.now
  const later =
    deps.later ??
    ((run: () => void, ms: number): void => {
      setTimeout(run, ms).unref()
    })
  const started = now()
  const look = (): void => {
    // Asked first: a key that arrives between the two is seen by the restore below.
    const waiting = deps.waiting()
    deps.restore()
    if (waiting) later(look, now() - started < RESTORE_FAST_FOR_MS ? RESTORE_FAST_MS : RESTORE_SLOW_MS)
  }
  look()
}
