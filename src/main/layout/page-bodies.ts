/**
 * ONE STRICT FETCHER PER CARD PAGE, SHARED AND COUNTED (replica/replica-fetch.ts does the reading).
 *
 * Measured in real Chrome (2026-12-04, layout-images-real-chrome.integration.test.ts and its probe): a body
 * Chrome buffered while the Network domain was on stays readable later on the same connection; a second
 * `Network.enable` keeps it; `Network.disable` drops EVERY buffered body; reading one never makes a request.
 *
 * So the card keeps one fetcher from the moment its page is attached, while the Mac's switch is on
 * (headless-chrome.ts · keepPageBodies): an image the page loaded before any phone came is still there when one
 * does. Every user of the page's bodies (each phone's layout stream) takes a reference here instead of starting
 * its own, and the domain is disabled only when the last reference goes. Before this, two phones on one card
 * each enabled the domain and the first to leave disabled it under the other.
 *
 * What it costs: Chrome keeps up to the fetcher's own buffer bound (64 MB total, 4 MB per body) of the page's
 * responses in memory for as long as the page lives; older bodies are evicted first, and an evicted body is a
 * gap (the image is drawn from the card's screen instead, layout-roi.ts), never a request.
 */
import { startReplicaFetcher, type ReplicaFetcher } from '../replica/replica-fetch'
import type { ReplicaCdp } from '../replica/replica-tap'

interface Shared {
  readonly fetcher: Promise<ReplicaFetcher>
  refs: number
}

const shared = new WeakMap<ReplicaCdp, Shared>()
/** A last reference let go and its Network.disable still on the way: a new fetcher starts after it, or it would be disabled. */
const stopping = new WeakMap<ReplicaCdp, Promise<void>>()

export type FetcherStarter = (cdp: ReplicaCdp, options?: { readonly totalBytes?: number }) => Promise<ReplicaFetcher>

/**
 * What a card page keeps while it is watched: 32 MB of responses in all, 4 MB per body (the strict fetcher's own
 * per-body bound). Chrome evicts the oldest first; an evicted body is a gap the screen fills (layout-roi.ts).
 */
export const PAGE_BODIES_TOTAL_BYTES = 32 * 1024 * 1024

/**
 * A reference to the page's fetcher: its fetch, and a stop that only lets go of this reference (the
 * fetcher stops, and the domain is disabled, when the last one does).
 */
export async function acquirePageBodies(
  cdp: ReplicaCdp,
  start: FetcherStarter = startReplicaFetcher,
  options: { readonly totalBytes?: number } = {}
): Promise<ReplicaFetcher> {
  let entry = shared.get(cdp)
  if (!entry) {
    const fetcher = (stopping.get(cdp) ?? Promise.resolve()).then(() => start(cdp, options))
    entry = { fetcher, refs: 0 }
    shared.set(cdp, entry)
    fetcher.catch(() => {
      if (shared.get(cdp) === entry) shared.delete(cdp)
    })
  }
  const held = entry
  held.refs += 1
  let fetcher: ReplicaFetcher
  try {
    fetcher = await held.fetcher
  } catch (error) {
    held.refs -= 1
    throw error
  }
  let released = false
  return {
    fetch: (url) => (released ? Promise.resolve({ kind: 'none' }) : fetcher.fetch(url)),
    stop: async () => {
      if (released) return
      released = true
      held.refs -= 1
      if (held.refs > 0) return
      if (shared.get(cdp) === held) shared.delete(cdp)
      const done = fetcher.stop().catch(() => undefined)
      stopping.set(cdp, done)
      await done
      if (stopping.get(cdp) === done) stopping.delete(cdp)
    }
  }
}

/** How many references the page's fetcher has now (tests). */
export function pageBodiesRefs(cdp: ReplicaCdp): number {
  return shared.get(cdp)?.refs ?? 0
}
