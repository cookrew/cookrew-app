import { REPLICA_RESOURCE_MAX, servableType } from '../../shared/replica-resources'
import type { ReplicaCdp } from './replica-tap'

/**
 * A REF'S BYTES, FROM THE CARD CHROME ITSELF (design section 3: the resource tunnel).
 *
 * The phone never talks to the site, and neither does Node: a picture or a font
 * a replica needs is read through the card page's own CDP session, so it comes
 * with that page's cookies, its cache, its proxy and its certificate checks, and
 * the site sees one Chrome as it always does.
 *
 *   ALREADY LOADED   the page fetched it while this fetcher was watching
 *                    (Network.responseReceived): Network.getResponseBody hands
 *                    back what Chrome kept. No request at all.
 *   OTHERWISE        Network.loadNetworkResource, with the top frame's loader
 *                    (credentials and the HTTP cache on), read by IO.read in
 *                    pieces and always closed. This is the path for anything
 *                    loaded before the phone came, or not loaded yet.
 *
 * At most REPLICA_RESOURCE_MAX bytes (by the declared length before reading,
 * and again as it streams), only a type servableType passes (never a page or a
 * script), only http(s), and nothing after REPLICA_FETCH_DEADLINE_MS: an ask
 * that hangs gives nothing rather than holding the phone's request.
 */

export const REPLICA_FETCH_DEADLINE_MS = 15_000
/** Responses remembered for getResponseBody; the oldest is forgotten first. */
const KNOWN_MAX = 2000
/** Chrome keeps this much of the page's response bodies while a replica watches. */
const BUFFER_TOTAL = 64 * 1024 * 1024
const READ_PIECE = 256 * 1024

export type Fetched =
  | { readonly kind: 'ok'; readonly body: Buffer; readonly type: string }
  | { readonly kind: 'too-big' }
  | { readonly kind: 'none' }

export interface ReplicaFetcher {
  /** The bytes at `url` (absolute, or relative to the page on screen), as the card page would load them. */
  fetch(url: string): Promise<Fetched>
  stop(): Promise<void>
}

const NONE: Fetched = { kind: 'none' }
const TOO_BIG: Fetched = { kind: 'too-big' }

interface Known {
  readonly requestId: string
  readonly mimeType: string
  readonly done: boolean
}

interface LoadAnswer {
  readonly resource?: {
    readonly success?: boolean
    readonly httpStatusCode?: number
    readonly stream?: string
    readonly headers?: Record<string, unknown>
  }
}

interface ReadAnswer {
  readonly data?: string
  readonly base64Encoded?: boolean
  readonly eof?: boolean
}

const decoded = (data: unknown, base64: unknown): Buffer =>
  typeof data !== 'string' ? Buffer.alloc(0) : Buffer.from(data, base64 === true ? 'base64' : 'utf8')

const header = (headers: Record<string, unknown> | undefined, name: string): string | null => {
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name && typeof value === 'string') return value
  return null
}

/** What the bytes may be served as, or the refusal. */
const answer = (body: Buffer, contentType: string | null): Fetched => {
  if (body.length > REPLICA_RESOURCE_MAX) return TOO_BIG
  const type = servableType(contentType)
  return type === null ? NONE : { kind: 'ok', body, type }
}

const withDeadline = (work: Promise<Fetched>, ms: number): Promise<Fetched> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(NONE), ms)
    timer.unref?.()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(NONE)
      }
    )
  })

export async function startReplicaFetcher(cdp: ReplicaCdp): Promise<ReplicaFetcher> {
  let stopped = false
  const known = new Map<string, Known>()
  const byRequest = new Map<string, string>()

  const remember = (url: string, entry: Known): void => {
    known.delete(url)
    known.set(url, entry)
    byRequest.set(entry.requestId, url)
    if (known.size <= KNOWN_MAX) return
    const [oldest, gone] = known.entries().next().value as [string, Known]
    known.delete(oldest)
    byRequest.delete(gone.requestId)
  }
  const onResponse = (params: Record<string, unknown>): void => {
    const response = params.response as { url?: unknown; mimeType?: unknown } | undefined
    if (typeof params.requestId !== 'string' || typeof response?.url !== 'string') return
    remember(response.url, { requestId: params.requestId, mimeType: typeof response.mimeType === 'string' ? response.mimeType : '', done: false })
  }
  const onFinished = (params: Record<string, unknown>): void => {
    const url = typeof params.requestId === 'string' ? byRequest.get(params.requestId) : undefined
    const entry = url === undefined ? undefined : known.get(url)
    if (url !== undefined && entry) known.set(url, { ...entry, done: true })
  }
  const onFailed = (params: Record<string, unknown>): void => {
    const url = typeof params.requestId === 'string' ? byRequest.get(params.requestId) : undefined
    if (url === undefined) return
    known.delete(url)
    byRequest.delete(params.requestId as string)
  }
  cdp.on('Network.responseReceived', onResponse)
  cdp.on('Network.loadingFinished', onFinished)
  cdp.on('Network.loadingFailed', onFailed)
  try {
    await cdp.send('Network.enable', { maxTotalBufferSize: BUFFER_TOTAL, maxResourceBufferSize: REPLICA_RESOURCE_MAX })
  } catch (error) {
    // Without the domain nothing is "already loaded": every ask takes the loader.
    console.error('The page replica could not watch the card page’s network:', error)
  }

  const kept = async (entry: Known): Promise<Fetched | null> => {
    try {
      const got = (await cdp.send('Network.getResponseBody', { requestId: entry.requestId })) as { body?: unknown; base64Encoded?: unknown }
      return answer(decoded(got?.body, got?.base64Encoded), entry.mimeType)
    } catch {
      // Evicted, or from a document since replaced: load it instead.
      return null
    }
  }

  const readStream = async (handle: string): Promise<Fetched | Buffer> => {
    const pieces: Buffer[] = []
    let size = 0
    for (let reads = 0; reads <= Math.ceil(REPLICA_RESOURCE_MAX / READ_PIECE) * 4 + 1; reads += 1) {
      const got = (await cdp.send('IO.read', { handle, size: READ_PIECE })) as ReadAnswer
      const piece = decoded(got?.data, got?.base64Encoded)
      size += piece.length
      if (size > REPLICA_RESOURCE_MAX) return TOO_BIG
      pieces.push(piece)
      if (got?.eof === true) return Buffer.concat(pieces)
    }
    return NONE
  }

  const loaded = async (url: string, frameId: string): Promise<Fetched> => {
    const got = (await cdp.send('Network.loadNetworkResource', {
      frameId,
      url,
      options: { disableCache: false, includeCredentials: true }
    })) as LoadAnswer
    const resource = got?.resource
    const handle = typeof resource?.stream === 'string' ? resource.stream : null
    try {
      const status = resource?.httpStatusCode ?? 0
      if (resource?.success !== true || handle === null || status < 200 || status >= 300) return NONE
      const length = Number(header(resource.headers, 'content-length') ?? NaN)
      if (Number.isFinite(length) && length > REPLICA_RESOURCE_MAX) return TOO_BIG
      const body = await readStream(handle)
      return Buffer.isBuffer(body) ? answer(body, header(resource.headers, 'content-type')) : body
    } finally {
      if (handle !== null) {
        await Promise.resolve()
          .then(() => cdp.send('IO.close', { handle }))
          .catch(() => undefined)
      }
    }
  }

  const fetchOne = async (url: string): Promise<Fetched> => {
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree?: { frame?: { id?: unknown; url?: unknown } } }
    const frame = tree?.frameTree?.frame
    if (typeof frame?.id !== 'string') return NONE
    let target: URL
    try {
      target = new URL(url, typeof frame.url === 'string' ? frame.url : undefined)
    } catch {
      return NONE
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return NONE
    const entry = known.get(target.href)
    const fromPage = entry?.done === true ? await kept(entry) : null
    if (stopped) return NONE
    return fromPage ?? loaded(target.href, frame.id)
  }

  return {
    fetch: (url) => (stopped ? Promise.resolve(NONE) : withDeadline(fetchOne(url), REPLICA_FETCH_DEADLINE_MS)),
    stop: async () => {
      if (stopped) return
      stopped = true
      cdp.off('Network.responseReceived', onResponse)
      cdp.off('Network.loadingFinished', onFinished)
      cdp.off('Network.loadingFailed', onFailed)
      known.clear()
      byRequest.clear()
      // A page that went away mid-stop must not make stopping fail.
      await Promise.resolve()
        .then(() => cdp.send('Network.disable'))
        .catch(() => undefined)
    }
  }
}
