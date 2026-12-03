/**
 * THE IMAGES A LAYOUT LIST DRAWS, BY OPAQUE ID (layout-convert.ts asks,
 * layout-session.ts sends).
 *
 * The bytes come ONLY from the page replica's strict fetcher
 * (replica/replica-fetch.ts): a body Chrome watched the card page load while
 * the fetcher ran, never a new request, never a page, script or JSON. An image
 * the page loaded before the phone came has no body there: it is not drawn
 * (an empty box), and nothing is fetched to fill it.
 *
 * An address never leaves the Mac: the list names an image by a small id that
 * counts per gen, and its bytes go once per gen (`limg`). At most
 * LAYOUT_GEN_IMAGES images and LAYOUT_GEN_IMAGE_BYTES bytes per gen, and
 * LAYOUT_IMAGE_FETCHES asks at once; past a bound an image is simply not drawn.
 */
import { LAYOUT_IMAGE_MAX } from '../../shared/layout-wire'
import type { Fetched, ReplicaFetcher } from '../replica/replica-fetch'

export const LAYOUT_GEN_IMAGES = 400
export const LAYOUT_GEN_IMAGE_BYTES = 48 * 1024 * 1024
export const LAYOUT_IMAGE_FETCHES = 6
const MIME = /^image\/[a-z0-9.+-]{1,40}$/

type Known =
  | { readonly state: 'waiting' }
  | { readonly state: 'ok'; readonly id: number; readonly body: Buffer; readonly mime: string }
  | { readonly state: 'none' }

export type ImageState = { readonly id: number; readonly bytes: number; readonly mime: string } | 'waiting' | 'none'

export interface ImageStoreOptions {
  readonly fetcher: () => ReplicaFetcher | null
  /** A body arrived: the next capture can draw it. */
  readonly onReady: () => void
}

export class LayoutImages {
  private known = new Map<string, Known>()
  private byId = new Map<number, Buffer>()
  private queue: string[] = []
  private running = 0
  private nextId = 1
  private bytes = 0
  private epoch = 0

  constructor(private readonly options: ImageStoreOptions) {}

  /** A new document: every id and every byte is forgotten. */
  reset(): void {
    this.epoch += 1
    this.known = new Map()
    this.byId = new Map()
    this.queue = []
    this.nextId = 1
    this.bytes = 0
  }

  /**
   * The image at `url` for the list: its id when its body is here; 'waiting' while it is asked for (once);
   * 'none' when there is no body to have (the page loaded it before anything watched and Chrome evicted it, a
   * failed load, past a bound, not an image): then it is drawn from the card's own pixels (layout-roi.ts).
   */
  resolve(url: string): ImageState {
    if (typeof url !== 'string' || url.length > 8192 || !/^https?:/i.test(url)) return 'none'
    const known = this.known.get(url)
    if (known?.state === 'ok') return { id: known.id, bytes: known.body.length, mime: known.mime }
    if (known) return known.state
    if (this.known.size >= LAYOUT_GEN_IMAGES * 2) return 'none'
    this.known.set(url, { state: 'waiting' })
    this.queue.push(url)
    this.pump()
    return 'waiting'
  }

  /** The bytes of image `id` in this gen, or null. */
  body(id: number): Buffer | null {
    return this.byId.get(id) ?? null
  }

  private pump(): void {
    while (this.running < LAYOUT_IMAGE_FETCHES && this.queue.length > 0) {
      const url = this.queue.shift() as string
      const fetcher = this.options.fetcher()
      if (!fetcher) {
        this.known.set(url, { state: 'none' })
        continue
      }
      this.running += 1
      const epoch = this.epoch
      void fetcher
        .fetch(url)
        .catch((): Fetched => ({ kind: 'none' }))
        .then((got) => {
          this.running -= 1
          if (epoch === this.epoch) this.take(url, got)
          this.pump()
        })
    }
  }

  private take(url: string, got: Fetched): void {
    const mime = got.kind === 'ok' ? got.type.toLowerCase() : ''
    const fits =
      got.kind === 'ok' &&
      MIME.test(mime) &&
      got.body.length > 0 &&
      got.body.length <= LAYOUT_IMAGE_MAX &&
      this.byId.size < LAYOUT_GEN_IMAGES &&
      this.bytes + got.body.length <= LAYOUT_GEN_IMAGE_BYTES
    if (!fits || got.kind !== 'ok') {
      this.known.set(url, { state: 'none' })
      return
    }
    const id = this.nextId
    this.nextId += 1
    this.bytes += got.body.length
    this.byId.set(id, got.body)
    this.known.set(url, { state: 'ok', id, body: got.body, mime })
    this.options.onReady()
  }
}
