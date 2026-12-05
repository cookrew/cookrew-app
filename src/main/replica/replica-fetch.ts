import { REPLICA_RESOURCE_MAX, servableType } from '../../shared/replica-resources'
import type { ReplicaCdp } from './replica-tap'

/**
 * A REF'S BYTES, ONLY FROM A RESPONSE THE CARD PAGE ITSELF LOADED (design section 3: the resource tunnel).
 *
 * This module NEVER causes a request. A ref is made from any URL the recorded
 * DOM names (a `data-src`, a picture the page's Content-Security-Policy
 * blocked, a link), so the bytes it may answer with are only those of a
 * response Chrome watched the card page load while a phone was there:
 *
 *   Network.requestWillBeSent → responseReceived (a 2xx or 304, for a
 *   picture, a font, a stylesheet or another subresource, never data the
 *   page fetched, its document or a script) → loadingFinished, then
 *   Network.getResponseBody hands back what Chrome kept. A response still
 *   loading is waited for (within the deadline); one that failed, was
 *   blocked or was never made answers `none`.
 *
 * There is NO fallback, by design (audit 2026-12-02, reproduced in real
 * Chrome). The old one, Network.loadNetworkResource, loaded any URL with the
 * owner's cookies and without the page's policy: a phone's ask made the card
 * GET a private picture or an address with side effects the page had never
 * touched. Page.getResourceContent is not a way back either: Chrome's
 * inspector re-GETs the document's stylesheets the first time it is called
 * (measured: a stylesheet without cache headers was requested again). So a
 * resource the page loaded BEFORE the phone came is a gap in the copy; the
 * copy is still drawn, and the picture path (replica-tiles.ts, the live view)
 * is untouched.
 *
 * At most REPLICA_RESOURCE_MAX bytes (by what was received, before reading,
 * and by the body itself), only a type servableType passes (never a page, a
 * script or JSON), only http(s), and nothing after REPLICA_FETCH_DEADLINE_MS.
 */

export const REPLICA_FETCH_DEADLINE_MS = 15_000
/** Addresses and requests remembered; the oldest is forgotten first. */
const KNOWN_MAX = 2000
/** Chrome keeps this much of the page's response bodies while a replica watches. */
const BUFFER_TOTAL = 64 * 1024 * 1024
/** What the page loads to draw itself. Not XHR/Fetch (data), Document, Script, Media, Ping, … */
const DRAWN_TYPES = new Set(['Image', 'Font', 'Stylesheet', 'Other'])

export type Fetched =
  | { readonly kind: 'ok'; readonly body: Buffer; readonly type: string }
  | { readonly kind: 'too-big' }
  | { readonly kind: 'none' }

export interface ReplicaFetcher {
  /** The bytes at `url` (absolute, or relative to the page on screen), if the card page itself loaded them while watched. */
  fetch(url: string): Promise<Fetched>
  stop(): Promise<void>
}

/** The fetcher this module makes: also says how many asks wait on a load still running (diagnostics, tests). */
export interface WatchingFetcher extends ReplicaFetcher {
  waiting(): number
}

const NONE: Fetched = { kind: 'none' }
const TOO_BIG: Fetched = { kind: 'too-big' }

/** One request the page made, by its requestId. */
interface Watched {
  /** Every address it went by: the one the page named first, and each redirect's. */
  readonly keys: readonly string[]
  readonly type: string
  readonly received: number
  /** Set once a usable response came: its type as Chrome read it. */
  readonly mimeType: string | null
  readonly state: 'loading' | 'done'
}

const decoded = (data: unknown, base64: unknown): Buffer =>
  typeof data !== 'string' ? Buffer.alloc(0) : Buffer.from(data, base64 === true ? 'base64' : 'utf8')

/** What the bytes may be served as, or the refusal. */
const answer = (body: Buffer, contentType: string | null): Fetched => {
  if (body.length > REPLICA_RESOURCE_MAX) return TOO_BIG
  const type = servableType(contentType)
  return type === null ? NONE : { kind: 'ok', body, type }
}

/** One address as the map keys it: absolute http(s), without its fragment (a request never carries one). */
const keyOf = (url: string, base?: string): string | null => {
  try {
    const parsed = new URL(url, base)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    parsed.hash = ''
    return parsed.href
  } catch {
    return null
  }
}

const okStatus = (status: unknown): boolean => typeof status === 'number' && ((status >= 200 && status < 300) || status === 304)

/** `work` or NONE at the deadline; the deadline also aborts `abort`, so nothing the work left waiting stays behind. */
const withDeadline = (work: Promise<Fetched>, ms: number, abort: AbortController): Promise<Fetched> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      abort.abort()
      resolve(NONE)
    }, ms)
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

export async function startReplicaFetcher(cdp: ReplicaCdp, options: { readonly totalBytes?: number } = {}): Promise<WatchingFetcher> {
  let stopped = false
  const requests = new Map<string, Watched>()
  /** The newest request for each address. */
  const byKey = new Map<string, string>()
  /** Asks waiting on a request still loading; each hears once, when it ends either way. */
  const waiting = new Map<string, (() => void)[]>()

  const wake = (requestId: string): void => {
    const callbacks = waiting.get(requestId) ?? []
    waiting.delete(requestId)
    for (const callback of callbacks) callback()
  }
  const drop = (requestId: string): void => {
    const gone = requests.get(requestId)
    requests.delete(requestId)
    for (const key of gone?.keys ?? []) if (byKey.get(key) === requestId) byKey.delete(key)
    wake(requestId)
  }
  const bound = (): void => {
    while (requests.size > KNOWN_MAX) drop(requests.keys().next().value as string)
  }

  const onRequest = (params: Record<string, unknown>): void => {
    const request = params.request as { url?: unknown } | undefined
    const requestId = params.requestId
    if (typeof requestId !== 'string' || typeof request?.url !== 'string') return
    const key = keyOf(request.url)
    if (key === null) return
    const before = requests.get(requestId)
    // A redirect is the same requestId again: the address the page first named stays the one its DOM names.
    const keys = before ? [...new Set([...before.keys, key])] : [key]
    requests.delete(requestId)
    requests.set(requestId, { keys, type: typeof params.type === 'string' ? params.type : (before?.type ?? ''), received: 0, mimeType: null, state: 'loading' })
    for (const one of keys) byKey.set(one, requestId)
    bound()
  }
  const onResponse = (params: Record<string, unknown>): void => {
    const response = params.response as { url?: unknown; mimeType?: unknown; status?: unknown } | undefined
    const requestId = params.requestId
    if (typeof requestId !== 'string' || typeof response?.url !== 'string') return
    const watched = requests.get(requestId)
    const key = keyOf(response.url)
    const type = typeof params.type === 'string' ? params.type : (watched?.type ?? '')
    // Only what the page loads to draw itself, and only an answer that is the thing itself.
    if (watched === undefined || key === null || !DRAWN_TYPES.has(type) || !okStatus(response.status)) return drop(requestId)
    const keys = [...new Set([...watched.keys, key])]
    requests.set(requestId, { ...watched, keys, type, mimeType: typeof response.mimeType === 'string' ? response.mimeType : '' })
    for (const one of keys) byKey.set(one, requestId)
  }
  const onData = (params: Record<string, unknown>): void => {
    const requestId = params.requestId
    const watched = typeof requestId === 'string' ? requests.get(requestId) : undefined
    if (watched === undefined || typeof params.dataLength !== 'number') return
    requests.set(requestId as string, { ...watched, received: watched.received + params.dataLength })
  }
  const onFinished = (params: Record<string, unknown>): void => {
    const requestId = params.requestId
    const watched = typeof requestId === 'string' ? requests.get(requestId) : undefined
    if (watched === undefined) return
    // Finished without a usable response heard: nothing to read.
    if (watched.mimeType === null) return drop(requestId as string)
    requests.set(requestId as string, { ...watched, state: 'done' })
    wake(requestId as string)
  }
  const onFailed = (params: Record<string, unknown>): void => {
    if (typeof params.requestId === 'string') drop(params.requestId)
  }
  const listeners: [string, (params: Record<string, unknown>) => void][] = [
    ['Network.requestWillBeSent', onRequest],
    ['Network.responseReceived', onResponse],
    ['Network.dataReceived', onData],
    ['Network.loadingFinished', onFinished],
    ['Network.loadingFailed', onFailed]
  ]
  for (const [event, listener] of listeners) cdp.on(event, listener)
  try {
    await cdp.send('Network.enable', { maxTotalBufferSize: options.totalBytes ?? BUFFER_TOTAL, maxResourceBufferSize: REPLICA_RESOURCE_MAX })
  } catch (error) {
    // Without the domain nothing is known, so every ask answers none: never a load of our own.
    console.error('The page replica could not watch the card page’s network:', error)
  }

  /** Wait for request `id` to end, or for `signal` (the ask's deadline): either way this waiter is gone after. */
  const waitFor = (id: string, signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        signal.removeEventListener('abort', gaveUp)
        resolve()
      }
      const gaveUp = (): void => {
        const rest = (waiting.get(id) ?? []).filter((one) => one !== done)
        if (rest.length > 0) waiting.set(id, rest)
        else waiting.delete(id)
        resolve()
      }
      waiting.set(id, [...(waiting.get(id) ?? []), done])
      signal.addEventListener('abort', gaveUp, { once: true })
    })

  /** The request for `key` once it is no longer loading; null when there is none, it failed, or the ask gave up. */
  const settled = async (key: string, signal: AbortSignal): Promise<{ readonly id: string; readonly watched: Watched } | null> => {
    for (;;) {
      const id = byKey.get(key)
      const watched = id === undefined ? undefined : requests.get(id)
      if (id === undefined || watched === undefined || stopped || signal.aborted) return null
      if (watched.state === 'done') return { id, watched }
      await waitFor(id, signal)
    }
  }

  const fetchOne = async (url: string, signal: AbortSignal): Promise<Fetched> => {
    const frames = (await cdp.send('Page.getFrameTree')) as { frameTree?: { frame?: { url?: unknown } } }
    const base = frames?.frameTree?.frame?.url
    const key = keyOf(url, typeof base === 'string' ? base : undefined)
    if (key === null || stopped) return NONE
    const found = await settled(key, signal)
    if (found === null || stopped || signal.aborted) return NONE
    if (found.watched.received > REPLICA_RESOURCE_MAX) return TOO_BIG
    try {
      const got = (await cdp.send('Network.getResponseBody', { requestId: found.id })) as { body?: unknown; base64Encoded?: unknown }
      return answer(decoded(got?.body, got?.base64Encoded), found.watched.mimeType)
    } catch {
      // Evicted, or from a document since replaced: a gap, never a load of our own.
      return NONE
    }
  }

  return {
    fetch: (url) => {
      if (stopped) return Promise.resolve(NONE)
      const abort = new AbortController()
      return withDeadline(fetchOne(url, abort.signal), REPLICA_FETCH_DEADLINE_MS, abort)
    },
    waiting: () => [...waiting.values()].reduce((sum, list) => sum + list.length, 0),
    stop: async () => {
      if (stopped) return
      stopped = true
      for (const [event, listener] of listeners) cdp.off(event, listener)
      requests.clear()
      byKey.clear()
      for (const id of [...waiting.keys()]) wake(id)
      // A page that went away mid-stop must not make stopping fail.
      await Promise.resolve()
        .then(() => cdp.send('Network.disable'))
        .catch(() => undefined)
    }
  }
}
