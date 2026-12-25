// A LONG PASS OVER MANY THINGS THAT LETS GO OF THE THREAD ON THE WAY.
//
// One synchronous loop over every card holds the main thread for as long as
// the whole loop: nothing else of the daemon runs until the last card is done.
// Most passes are short. The first after a restart is not, because every
// card's files are opened for the first time (2 to 8 s for the idle-sleep
// sweep, measured 2026-12-25). So a pass counts how long it has held the
// thread and gives it up between two items once that is long enough: the same
// work, as many short holds.

import { performance } from 'node:perf_hooks'

/** How a long read or pass lets go of the thread. */
export type Pause = () => Promise<void>

export const turnOfTheLoop: Pause = () => new Promise((resolve) => setImmediate(resolve))

/** How long a pass holds the thread before it lets go between two items. */
const HOLD_MS = 8

export interface PaceOptions {
  readonly holdMs?: number
  readonly pause?: Pause
  readonly now?: () => number
}

/**
 * `fn` of every item, in order. Between two items the thread is let go once
 * it has been held for `holdMs`; what one item costs is held in one piece.
 */
export async function pacedMap<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => R,
  options: PaceOptions = {}
): Promise<R[]> {
  const holdMs = options.holdMs ?? HOLD_MS
  const pause = options.pause ?? turnOfTheLoop
  const now = options.now ?? (() => performance.now())
  const out: R[] = []
  let since = now()
  for (let index = 0; index < items.length; index += 1) {
    out.push(fn(items[index], index))
    if (index + 1 < items.length && now() - since >= holdMs) {
      await pause()
      since = now()
    }
  }
  return out
}
