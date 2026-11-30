/**
 * rrweb's Replayer, loaded only when a phone starts a page replica.
 *
 * The vendored module (rrweb.vendor.ts, rrweb 2.2.2, MIT) is half a megabyte of
 * code the picture view never needs, so nothing imports it statically: the
 * console's build makes it a chunk of its own, fetched the first time a card
 * opens with the replica on. A failed fetch is the picture again, not a broken
 * card (use-replica-stream.ts).
 */
import type { ReplayerMaker } from './replica-surface'

let loading: Promise<ReplayerMaker> | null = null

export function loadReplayer(): Promise<ReplayerMaker> {
  loading ??= import('./rrweb.vendor').then((rrweb) => {
    const Replayer = (rrweb as { Replayer?: unknown }).Replayer
    if (typeof Replayer !== 'function') throw new Error('the vendored rrweb has no Replayer')
    const Made = Replayer as new (events: [], config: Record<string, unknown>) => ReturnType<ReplayerMaker>
    return (events, config) => new Made(events, config)
  })
  // A failed load is tried again by the next replica, not remembered.
  loading.catch(() => {
    loading = null
  })
  return loading
}
