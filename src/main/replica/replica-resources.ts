import type { Fetched, ReplicaFetcher } from './replica-fetch'

/**
 * WHAT A REF'S BYTES ARE, FOR THE GEN THAT NAMED IT (design section 3).
 *
 * The session knows which URL a ref of the gen on screen stands for
 * (replica-session.ts · urlFor); the card page's fetcher reads it
 * (replica-fetch.ts). This keeps what was read for the life of the gen, so a
 * second phone, a phone that asks again after a resync, or two asks at once
 * cost the page one load. A new gen starts empty.
 *
 * Bounded: at most REPLICA_RESOURCE_CACHE_BYTES are kept; past that a ref is
 * read again when asked. A failed read is not kept (the next ask tries again);
 * a resource too big is, as a refusal.
 */

export const REPLICA_RESOURCE_CACHE_BYTES = 48 * 1024 * 1024

const NONE: Fetched = { kind: 'none' }

export interface ReplicaResourceOptions {
  readonly urlFor: (gen: number, ref: string) => string | null
  /** The fetcher of the page recorded now; null with the recorder out. */
  readonly fetcher: () => ReplicaFetcher | null
  readonly cacheBytes?: number
}

export class ReplicaResources {
  private gen = -1
  private cache = new Map<string, Promise<Fetched>>()
  private bytes = 0

  constructor(private readonly options: ReplicaResourceOptions) {}

  /** The bytes of `ref` in `gen`; `none` for a ref that gen did not name, or bytes the page would not give. */
  get(gen: number, ref: string): Promise<Fetched> {
    const url = this.options.urlFor(gen, ref)
    if (url === null) return Promise.resolve(NONE)
    if (gen !== this.gen) this.clear(gen)
    const kept = this.cache.get(ref)
    if (kept) return kept
    const fetcher = this.options.fetcher()
    if (fetcher === null) return Promise.resolve(NONE)
    const pending = fetcher.fetch(url).catch((): Fetched => NONE)
    this.cache.set(ref, pending)
    void pending.then((got) => this.settle(gen, ref, pending, got))
    return pending
  }

  /** Forget every gen's bytes (the recorder went out, or the card closed). */
  clear(gen = -1): void {
    this.gen = gen
    this.cache = new Map()
    this.bytes = 0
  }

  private settle(gen: number, ref: string, pending: Promise<Fetched>, got: Fetched): void {
    if (gen !== this.gen || this.cache.get(ref) !== pending) return
    if (got.kind === 'none') return void this.cache.delete(ref)
    if (got.kind !== 'ok') return
    const limit = this.options.cacheBytes ?? REPLICA_RESOURCE_CACHE_BYTES
    if (this.bytes + got.body.length > limit) return void this.cache.delete(ref)
    this.bytes += got.body.length
  }
}
