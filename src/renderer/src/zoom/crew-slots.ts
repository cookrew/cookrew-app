import { slotsOf as readSlots, swapped, withSlots, type Slots } from '../../../shared/crew-slots'

/**
 * WHERE AN AGENT STANDS IN THE CREW, BY HAND (shared/crew-slots.ts). Kept on the
 * machine since 2026-12-05 (owner: the desktop and the console showed two
 * arrangements; each used to keep its own in localStorage): the feed brings each
 * workspace's swaps (FleetWorkspace.slots, fromFeed), and a drop asks the machine
 * to swap (POST /api/workspaces/<id>/crew-swap). The swap shows at once here and
 * the machine's answer, through the feed, settles it.
 */

export { swapped, withSlots, type Slots }

const listeners = new Set<() => void>()
const tell = (): void => listeners.forEach((listener) => listener())

/** No swaps: one object, so a crew with none is never laid out again for it. */
const NONE: Slots = Object.freeze({})

/** Each workspace's swaps as the machine last said (or as a drop just made them). */
let kept: Record<string, Slots> = {}

export const slotsOf = (workspace: string): Slots => kept[workspace] ?? NONE

const same = (a: Slots, b: Slots): boolean => {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k])
}

/** The machine's swaps for a workspace, from its feed: a change only when they differ. */
export function fromFeed(workspace: string, raw: unknown): void {
  const next = readSlots(raw)
  if (same(next, slotsOf(workspace))) return
  kept = { ...kept, [workspace]: Object.keys(next).length > 0 ? Object.freeze(next) : NONE }
  tell()
}

/** How the machine is asked to swap; absent (a demo page), a swap holds on this page only. */
type Ask = (workspace: string, a: string, b: string) => Promise<unknown>
let ask: Ask | null = null
export const setSwapAsk = (fn: Ask | null): void => {
  ask = fn
}

/** Swaps where two agents stand: at once here, and on the machine. A refusal puts back what was. */
export function swapSlots(workspace: string, a: string, b: string): void {
  if (a === b) return
  const before = slotsOf(workspace)
  kept = { ...kept, [workspace]: Object.freeze(swapped(before, a, b)) }
  tell()
  if (!ask) return
  void ask(workspace, a, b).catch((error: unknown) => {
    console.error('The crew swap could not be kept on the machine:', error)
    kept = { ...kept, [workspace]: before }
    tell()
  })
}

export const subscribeSlots = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
