/**
 * A REPLICA'S PICTURES AND FONTS ON THE PHONE (design section 3: the resource tunnel).
 *
 * The Mac sends no site URL: every picture, font and stylesheet a recorded page
 * names arrives as `cookrewref:<8 hex>` (shared/replica-resources.ts), and the
 * copy is drawn under a policy that loads only `blob:` and `data:`
 * (replica-host-doc.ts). So each ref a drawn step names is fetched from the
 * card's own route on the Mac (`…/replica/res?gen&ref`, over the same sealed
 * or direct line as the replica) and made a `blob:` URL. The phone never asks
 * the site for anything.
 *
 * NEVER IN THE WAY OF THE COPY (QA 2026-12-01: a phone showed an empty card for
 * up to 5 s while a page's pictures came). Nothing waits on a ref: the copy is
 * drawn at once with a placeholder where a ref is not held yet
 * (replica-placeholder.ts), and each ref is said through `listen` as it
 * settles, so the applier can put it in (replica-patch.ts).
 *   - a fetch that fails, bytes the Mac would not give, or no answer within
 *     REPLICA_RESOURCE_CAP_MS (then aborted) settle as null: the placeholder
 *     stays;
 *   - six fetches at a time, at most REPLICA_RESOURCES_MAX asked for one gen,
 *     and a ref that failed is not asked again in that gen.
 *
 * A ref is the same picture across gens of one card (a checkpoint is a new gen
 * of the same page), so a blob the phone holds is used again, not fetched
 * again. Once a gen is mounted, every blob no gen since has named is revoked;
 * closing revokes them all and stops what is in flight.
 */
import { REPLICA_RESOURCE_MAX, REPLICA_RESOURCES_MAX, servableType } from '../../../shared/replica-resources'

export const REPLICA_RESOURCE_CONCURRENCY = 6
/** A fetch not answered by then is given up: that picture stays a placeholder. */
export const REPLICA_RESOURCE_CAP_MS = 10_000

export interface ObjectUrls {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export interface ResourceLoaderOptions {
  /** One ref of one gen as a blob, or null when there is none to have. */
  readonly fetch: (gen: number, ref: string, signal: AbortSignal) => Promise<Blob | null>
  readonly urls?: ObjectUrls
  readonly concurrency?: number
  /** Refs one gen may ask for. */
  readonly max?: number
  /** REPLICA_RESOURCE_CAP_MS unless a test brings its own. */
  readonly capMs?: number
}

/** A ref settled: its blob: URL, or null when it will not come (failed, refused, past the cap). */
export type RefListener = (ref: string, url: string | null) => void

export interface ReplicaResourceLoader {
  /** The blob: URL the phone holds for this ref, or null. */
  urlOf(ref: string): string | null
  /**
   * `gen` names these refs: each one the phone does not hold is asked for, and
   * nothing waits on it. The refs on their way are returned; each of them is
   * said once, through `listen`, when it settles.
   */
  want(gen: number, refs: Iterable<string>): ReadonlySet<string>
  listen(listener: RefListener): () => void
  /** `gen` is on screen: blobs only older gens named go. */
  mounted(gen: number): void
  /** Every blob goes, nothing more is fetched, nothing more is said. */
  close(): void
}

interface Held {
  readonly url: string | null
  /** The newest gen that named it. */
  readonly gen: number
  readonly failedIn: number | null
  /** The fetch on its way for it (each has its own number), or null. */
  readonly ticket: number | null
}

/** A fetched response as a typed blob, or null for an error, a type the copy must not load, or bytes over the cap. */
export async function blobOf(response: Response): Promise<Blob | null> {
  const type = response.ok ? servableType(response.headers.get('content-type')) : null
  const length = Number(response.headers.get('content-length') ?? Number.NaN)
  if (type === null || (Number.isFinite(length) && length > REPLICA_RESOURCE_MAX)) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const body = await response.arrayBuffer()
  return body.byteLength > REPLICA_RESOURCE_MAX ? null : new Blob([body], { type })
}

export function createResourceLoader(options: ResourceLoaderOptions): ReplicaResourceLoader {
  const urls = options.urls ?? URL
  const max = options.max ?? REPLICA_RESOURCES_MAX
  const concurrency = options.concurrency ?? REPLICA_RESOURCE_CONCURRENCY
  const capMs = options.capMs ?? REPLICA_RESOURCE_CAP_MS
  const abort = new AbortController()
  const held = new Map<string, Held>()
  const asked = new Map<number, number>()
  let listeners: readonly RefListener[] = []
  let waiting: (() => void)[] = []
  let active = 0
  let tickets = 0
  let closed = false

  const tell = (ref: string, url: string | null): void => {
    for (const listener of listeners) {
      try {
        listener(ref, url)
      } catch {
        // One listener's failure is not the loader's.
      }
    }
  }

  /** Run `work` when one of the `concurrency` slots is free. */
  const inSlot = (work: () => Promise<void>): void => {
    const go = (): void => {
      active += 1
      void work().finally(() => {
        active -= 1
        const [next, ...rest] = waiting
        waiting = rest
        next?.()
      })
    }
    if (active < concurrency) go()
    else waiting = [...waiting, go]
  }

  /** The bytes, or null: failed, refused, closed, or not answered within the cap (then aborted). */
  const fetchCapped = (gen: number, ref: string): Promise<Blob | null> => {
    const own = new AbortController()
    const stop = (): void => own.abort()
    abort.signal.addEventListener('abort', stop)
    let timer: ReturnType<typeof setTimeout> | undefined
    const cap = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        own.abort()
        resolve(null)
      }, capMs)
    })
    const bytes = options.fetch(gen, ref, own.signal).catch((): Blob | null => null)
    return Promise.race([bytes, cap]).finally(() => {
      clearTimeout(timer)
      abort.signal.removeEventListener('abort', stop)
    })
  }

  const fetchOne = (gen: number, ref: string, ticket: number): void =>
    inSlot(async () => {
      const mine = (): Held | null => {
        const now = held.get(ref)
        return !closed && now !== undefined && now.ticket === ticket ? now : null
      }
      if (mine() === null) return
      const blob = await fetchCapped(gen, ref)
      // Closed, or let go (or asked anew) while it was on its way: nothing is made for it.
      const now = mine()
      if (now === null) return
      const url = blob === null ? null : urls.createObjectURL(blob)
      held.set(ref, { ...now, url, failedIn: url === null ? gen : now.failedIn, ticket: null })
      tell(ref, url)
    })

  /** Start what `gen` needs for `ref`; whether it is on its way. */
  const ask = (gen: number, ref: string): boolean => {
    const known = held.get(ref)
    const entry: Held = known ? { ...known, gen: Math.max(known.gen, gen) } : { url: null, gen, failedIn: null, ticket: null }
    held.set(ref, entry)
    if (entry.url !== null) return false
    if (entry.ticket !== null) return true
    const count = asked.get(gen) ?? 0
    if (entry.failedIn === gen || count >= max) return false
    asked.set(gen, count + 1)
    tickets += 1
    held.set(ref, { ...entry, ticket: tickets })
    fetchOne(gen, ref, tickets)
    return true
  }

  return {
    urlOf: (ref) => held.get(ref)?.url ?? null,
    want: (gen, refs) => {
      const coming = new Set<string>()
      if (closed) return coming
      for (const ref of refs) if (ask(gen, ref)) coming.add(ref)
      return coming
    },
    listen: (listener) => {
      listeners = [...listeners, listener]
      return () => {
        listeners = listeners.filter((one) => one !== listener)
      }
    },
    mounted: (gen) => {
      for (const [ref, entry] of [...held]) {
        if (entry.gen >= gen) continue
        if (entry.url !== null) urls.revokeObjectURL(entry.url)
        held.delete(ref)
      }
      for (const old of [...asked.keys()]) if (old < gen) asked.delete(old)
    },
    close: () => {
      if (closed) return
      closed = true
      abort.abort()
      waiting = []
      listeners = []
      for (const entry of held.values()) if (entry.url !== null) urls.revokeObjectURL(entry.url)
      held.clear()
      asked.clear()
    }
  }
}
