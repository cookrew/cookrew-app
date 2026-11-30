/**
 * A REPLICA'S PICTURES AND FONTS ON THE PHONE (design section 3: the resource tunnel).
 *
 * The Mac sends no site URL: every picture, font and stylesheet a recorded page
 * names arrives as `cookrewref:<8 hex>` (shared/replica-resources.ts), and the
 * copy is drawn under a policy that loads only `blob:` and `data:`
 * (replica-host-doc.ts). So before a snapshot is mounted, or a batch that names
 * new refs is applied, each ref is fetched from the card's own route on the
 * Mac (`…/replica/res?gen&ref`, over the same sealed or direct line as the
 * replica), made a `blob:` URL, and put in place of every `cookrewref:<ref>`
 * in the event JSON. The phone never asks the site for anything.
 *
 * Never in the way of the copy:
 *   - a fetch that fails, or bytes the Mac would not give, leave the ref where
 *     it was: the policy loads nothing from it, so that picture is a gap;
 *   - a mount or a batch waits REPLICA_RESOURCE_WAIT_MS at most for its refs;
 *   - six fetches at a time, at most REPLICA_RESOURCES_MAX asked for one gen,
 *     and a ref that failed is not asked again in that gen.
 *
 * A ref is the same picture across gens of one card (a checkpoint is a new gen
 * of the same page), so a blob the phone holds is used again, not fetched
 * again. Once a gen is mounted, every blob no gen since has named is revoked;
 * closing revokes them all and stops what is in flight.
 */
import { refsIn, REPLICA_RESOURCE_MAX, REPLICA_RESOURCES_MAX, servableType } from '../../../shared/replica-resources'

export const REPLICA_RESOURCE_CONCURRENCY = 6
/** The longest a mount or a batch waits for its refs before it is drawn without the rest. */
export const REPLICA_RESOURCE_WAIT_MS = 5000

const REF_IN_TEXT = /cookrewref:([0-9a-f]{8})/g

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
  readonly waitMs?: number
}

export interface ReplicaResourceLoader {
  /** The JSON with each ref it names that could be had as a blob: URL; the same string, at once, when nothing is to fetch. */
  resolve(gen: number, json: string): string | Promise<string>
  /** `gen` is on screen: blobs only older gens named go. */
  mounted(gen: number): void
  /** Every blob goes and nothing more is fetched. */
  close(): void
}

interface Held {
  readonly url: string | null
  /** The newest gen that named it. */
  readonly gen: number
  readonly failedIn: number | null
  readonly pending: Promise<void> | null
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
  const waitMs = options.waitMs ?? REPLICA_RESOURCE_WAIT_MS
  const abort = new AbortController()
  const held = new Map<string, Held>()
  const asked = new Map<number, number>()
  let waiting: (() => void)[] = []
  let active = 0
  let closed = false

  /** Run `work` when one of the `concurrency` slots is free. */
  const inSlot = (work: () => Promise<void>): Promise<void> =>
    new Promise((resolve) => {
      const go = (): void => {
        active += 1
        void work().finally(() => {
          active -= 1
          resolve()
          const [next, ...rest] = waiting
          waiting = rest
          next?.()
        })
      }
      if (active < concurrency) go()
      else waiting = [...waiting, go]
    })

  const fetchOne = (gen: number, ref: string): Promise<void> =>
    inSlot(async () => {
      if (closed || !held.has(ref)) return
      const blob = await options.fetch(gen, ref, abort.signal).catch((): Blob | null => null)
      const now = held.get(ref)
      // Closed, or let go while it was on its way: nothing is made for it.
      if (closed || now === undefined) return
      if (blob === null) return void held.set(ref, { ...now, failedIn: gen, pending: null })
      held.set(ref, { ...now, url: urls.createObjectURL(blob), pending: null })
    })

  /** Start what `gen` needs for `ref`; the wait, if any. */
  const want = (gen: number, ref: string): Promise<void> | null => {
    const known = held.get(ref)
    const entry: Held = known ? { ...known, gen: Math.max(known.gen, gen) } : { url: null, gen, failedIn: null, pending: null }
    held.set(ref, entry)
    if (entry.url !== null) return null
    if (entry.pending !== null) return entry.pending
    const count = asked.get(gen) ?? 0
    if (entry.failedIn === gen || count >= max) return null
    asked.set(gen, count + 1)
    const pending = fetchOne(gen, ref)
    held.set(ref, { ...entry, pending })
    return pending
  }

  const substitute = (json: string): string => json.replace(REF_IN_TEXT, (whole, ref: string) => held.get(ref)?.url ?? whole)

  return {
    resolve: (gen, json) => {
      if (closed || !json.includes('cookrewref:')) return json
      const waits = [...refsIn(json)].map((ref) => want(gen, ref)).filter((wait): wait is Promise<void> => wait !== null)
      if (waits.length === 0) return substitute(json)
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(substitute(json)), waitMs)
        void Promise.all(waits).then(() => {
          clearTimeout(timer)
          resolve(substitute(json))
        })
      })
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
      for (const entry of held.values()) if (entry.url !== null) urls.revokeObjectURL(entry.url)
      held.clear()
      asked.clear()
    }
  }
}
