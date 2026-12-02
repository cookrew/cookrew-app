// A REF'S BYTES, ONLY FROM A RESPONSE THE CARD PAGE ITSELF LOADED (main/replica/replica-fetch.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startReplicaFetcher, REPLICA_FETCH_DEADLINE_MS } from '../src/main/replica/replica-fetch'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'
import { REPLICA_RESOURCE_MAX } from '../src/shared/replica-resources'

const PAGE = 'https://site.example/feed'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
/**
 * Every way to get bytes that makes Chrome send a request of its own: the old
 * fallback (loadNetworkResource + IO.read), and Page.getResourceContent, whose
 * inspector loader re-GETs the document's stylesheets (measured in real Chrome).
 */
const LOADERS = ['Network.loadNetworkResource', 'IO.read', 'Page.getResourceContent', 'Fetch.enable', 'Runtime.evaluate']

interface Answers {
  readonly [method: string]: (params: Record<string, unknown>) => unknown
}

/** A page's CDP session: answers by method, and every call it was asked. */
function fakeCdp(answers: Answers = {}) {
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const cdp: ReplicaCdp = {
    send: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      const answer = answers[method]
      if (answer) return answer(params)
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top', url: PAGE } } }
      // The frame does list what it loaded before the phone came: the fetcher must not use it.
      if (method === 'Page.getResourceTree') return { frameTree: { frame: { id: 'top', url: PAGE }, resources: [{ url: 'https://site.example/before.png', type: 'Image', mimeType: 'image/png' }] } }
      if (method === 'Page.getResourceContent') return { content: PNG.toString('base64'), base64Encoded: true }
      return {}
    }),
    on: vi.fn((method: string, cb: (params: Record<string, unknown>) => void) => {
      const set = listeners.get(method) ?? new Set()
      set.add(cb)
      listeners.set(method, set)
    }),
    off: vi.fn((method: string, cb: (params: Record<string, unknown>) => void) => void listeners.get(method)?.delete(cb))
  }
  const emit = (method: string, params: Record<string, unknown>): void => {
    for (const cb of [...(listeners.get(method) ?? [])]) cb(params)
  }
  const methods = (): string[] => calls.map((call) => call.method)
  const loadedNothing = (): void => {
    for (const loader of LOADERS) expect(methods(), loader).not.toContain(loader)
  }
  return { cdp, calls, emit, methods, listeners, loadedNothing }
}

interface Seen {
  readonly type?: string
  readonly mimeType?: string
  readonly status?: number
  readonly requested?: string
  readonly size?: number
  readonly finished?: boolean
}

type Emit = (method: string, params: Record<string, unknown>) => void

/** A response the page loaded while the fetcher watched, as the Network domain tells of it. */
function loaded(emit: Emit, requestId: string, url: string, seen: Seen = {}): void {
  emit('Network.requestWillBeSent', { requestId, type: seen.type ?? 'Image', request: { url: seen.requested ?? url } })
  emit('Network.responseReceived', { requestId, type: seen.type ?? 'Image', response: { url, mimeType: seen.mimeType ?? 'image/png', status: seen.status ?? 200 } })
  if (seen.size !== undefined) emit('Network.dataReceived', { requestId, dataLength: seen.size })
  if (seen.finished !== false) emit('Network.loadingFinished', { requestId })
}

const body = (bytes: Buffer): Answers => ({ 'Network.getResponseBody': () => ({ body: bytes.toString('base64'), base64Encoded: true }) })

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a ref’s bytes', () => {
  it('watches the page’s network while it runs, and stops watching when stopped', async () => {
    const { cdp, methods, listeners } = fakeCdp()
    const fetcher = await startReplicaFetcher(cdp)
    expect(methods()).toContain('Network.enable')
    expect(listeners.get('Network.responseReceived')?.size).toBe(1)
    await fetcher.stop()
    expect(methods()).toContain('Network.disable')
    for (const event of ['Network.requestWillBeSent', 'Network.responseReceived', 'Network.dataReceived', 'Network.loadingFinished', 'Network.loadingFailed']) {
      expect(listeners.get(event)?.size ?? 0, event).toBe(0)
    }
  })

  it('a resource the page loaded while watched is read back with getResponseBody: no request of its own', async () => {
    const { cdp, emit, calls, loadedNothing } = fakeCdp(body(PNG))
    const nodeFetch = vi.spyOn(globalThis, 'fetch')
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r7', 'https://site.example/static/hero.png')
    // A root-relative URL is the page's: resolved against the top document.
    expect(await fetcher.fetch('/static/hero.png')).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
    expect(calls.find((call) => call.method === 'Network.getResponseBody')?.params).toEqual({ requestId: 'r7' })
    loadedNothing()
    expect(nodeFetch).not.toHaveBeenCalled()
  })

  it('a stylesheet and a font the page loaded are read back with their types', async () => {
    const { cdp, emit } = fakeCdp({
      'Network.getResponseBody': (params) =>
        params.requestId === 'c1' ? { body: '.a{content:"é"}', base64Encoded: false } : { body: PNG.toString('base64'), base64Encoded: true }
    })
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'c1', 'https://site.example/a.css', { type: 'Stylesheet', mimeType: 'text/css' })
    loaded(emit, 'f1', 'https://fonts.example/a.woff2', { type: 'Font', mimeType: 'font/woff2' })
    expect(await fetcher.fetch('https://site.example/a.css')).toEqual({ kind: 'ok', body: Buffer.from('.a{content:"é"}', 'utf8'), type: 'text/css' })
    expect(await fetcher.fetch('https://fonts.example/a.woff2')).toEqual({ kind: 'ok', body: PNG, type: 'font/woff2' })
  })

  it('a resource the page loaded before the phone came is a gap: never re-read or re-loaded, even though the frame lists it', async () => {
    const { cdp, loadedNothing, methods } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    expect(await fetcher.fetch('https://site.example/before.png')).toEqual({ kind: 'none' })
    expect(methods()).not.toContain('Network.getResponseBody')
    loadedNothing()
  })

  it('a URL the page never loaded (a data-src, a link, a guess) gives nothing, and nothing is asked for', async () => {
    const { cdp, methods, loadedNothing } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    for (const url of ['/private/photo.png', 'https://site.example/account/delete?id=1', 'https://elsewhere.example/a.png']) {
      expect(await fetcher.fetch(url), url).toEqual({ kind: 'none' })
    }
    expect(methods()).not.toContain('Network.getResponseBody')
    loadedNothing()
  })

  it('a resource the page’s policy blocked, or whose load failed, gives nothing', async () => {
    const { cdp, emit, methods, loadedNothing } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    // Blocked: Chrome says loadingFailed (blockedReason csp) and never a response.
    emit('Network.requestWillBeSent', { requestId: 'b1', type: 'Image', request: { url: 'https://other.example/blocked.png' } })
    emit('Network.loadingFailed', { requestId: 'b1', blockedReason: 'csp', errorText: 'net::ERR_BLOCKED_BY_CLIENT' })
    expect(await fetcher.fetch('https://other.example/blocked.png')).toEqual({ kind: 'none' })
    // A response heard, then the load failed: forgotten.
    emit('Network.requestWillBeSent', { requestId: 'b2', type: 'Image', request: { url: 'https://site.example/cut.png' } })
    emit('Network.responseReceived', { requestId: 'b2', type: 'Image', response: { url: 'https://site.example/cut.png', mimeType: 'image/png', status: 200 } })
    emit('Network.loadingFailed', { requestId: 'b2', errorText: 'net::ERR_ABORTED' })
    expect(await fetcher.fetch('https://site.example/cut.png')).toEqual({ kind: 'none' })
    expect(methods()).not.toContain('Network.getResponseBody')
    loadedNothing()
  })

  it('a response still loading is waited for, and read once it finished', async () => {
    const { cdp, emit } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://cdn.example/slow.png', { finished: false })
    const pending = fetcher.fetch('https://cdn.example/slow.png')
    await new Promise((resolve) => setTimeout(resolve, 5))
    emit('Network.loadingFinished', { requestId: 'r1' })
    expect(await pending).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
  })

  it('a response still loading that then fails, or never ends, gives nothing', async () => {
    const { cdp, emit, methods } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://cdn.example/cut.png', { finished: false })
    const cut = fetcher.fetch('https://cdn.example/cut.png')
    await new Promise((resolve) => setTimeout(resolve, 5))
    emit('Network.loadingFailed', { requestId: 'r1', errorText: 'net::ERR_ABORTED' })
    expect(await cut).toEqual({ kind: 'none' })

    vi.useFakeTimers()
    loaded(emit, 'r2', 'https://cdn.example/forever.png', { finished: false })
    const forever = fetcher.fetch('https://cdn.example/forever.png')
    await vi.advanceTimersByTimeAsync(REPLICA_FETCH_DEADLINE_MS + 1)
    expect(await forever).toEqual({ kind: 'none' })
    expect(methods()).not.toContain('Network.getResponseBody')
  })

  it('an ask that gave up at the deadline leaves no waiter behind, however many came for a load that never ends', async () => {
    vi.useFakeTimers()
    const { cdp, emit, methods } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r9', 'https://cdn.example/hang.png', { finished: false })
    const asks = Array.from({ length: 25 }, () => fetcher.fetch('https://cdn.example/hang.png'))
    await vi.advanceTimersByTimeAsync(10)
    expect(fetcher.waiting()).toBe(25)
    await vi.advanceTimersByTimeAsync(REPLICA_FETCH_DEADLINE_MS + 1)
    for (const ask of asks) expect(await ask).toEqual({ kind: 'none' })
    expect(fetcher.waiting()).toBe(0)
    // The load finishing later wakes nobody and reads nothing.
    emit('Network.loadingFinished', { requestId: 'r9' })
    await vi.advanceTimersByTimeAsync(10)
    expect(fetcher.waiting()).toBe(0)
    expect(methods()).not.toContain('Network.getResponseBody')
  })

  it('what the page fetched as data, its document or its scripts is never served, whatever type it claims', async () => {
    const { cdp, emit, methods } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    for (const [id, type] of [
      ['x1', 'XHR'],
      ['x2', 'Fetch'],
      ['x3', 'Document'],
      ['x4', 'Script'],
      ['x5', 'Media'],
      ['x6', 'Ping']
    ] as const) {
      loaded(emit, id, `https://site.example/api/${type}`, { type })
      expect(await fetcher.fetch(`https://site.example/api/${type}`), type).toEqual({ kind: 'none' })
    }
    expect(methods()).not.toContain('Network.getResponseBody')
  })

  it('an error status, a page, JSON, and a non-web URL give nothing', async () => {
    const { cdp, emit, loadedNothing } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 's1', 'https://site.example/missing.png', { status: 404 })
    expect(await fetcher.fetch('https://site.example/missing.png')).toEqual({ kind: 'none' })
    loaded(emit, 's2', 'https://site.example/page.png', { mimeType: 'text/html' })
    expect(await fetcher.fetch('https://site.example/page.png')).toEqual({ kind: 'none' })
    loaded(emit, 's3', 'https://site.example/data.png', { mimeType: 'application/json' })
    expect(await fetcher.fetch('https://site.example/data.png')).toEqual({ kind: 'none' })
    loaded(emit, 's4', 'https://site.example/again.png', { status: 304 })
    expect((await fetcher.fetch('https://site.example/again.png')).kind).toBe('ok')
    expect(await fetcher.fetch('file:///etc/passwd')).toEqual({ kind: 'none' })
    expect(await fetcher.fetch('javascript:alert(1)')).toEqual({ kind: 'none' })
    loadedNothing()
  })

  it('the address the page asked for finds a picture that was redirected, and a fragment does not matter', async () => {
    const { cdp, emit } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    emit('Network.requestWillBeSent', { requestId: 'r3', type: 'Image', request: { url: 'https://site.example/short.png' } })
    emit('Network.requestWillBeSent', { requestId: 'r3', type: 'Image', request: { url: 'https://cdn.example/final.png' }, redirectResponse: { status: 302 } })
    emit('Network.responseReceived', { requestId: 'r3', type: 'Image', response: { url: 'https://cdn.example/final.png', mimeType: 'image/png', status: 200 } })
    emit('Network.loadingFinished', { requestId: 'r3' })
    expect((await fetcher.fetch('https://site.example/short.png')).kind).toBe('ok')
    expect((await fetcher.fetch('https://cdn.example/final.png')).kind).toBe('ok')
    loaded(emit, 'r4', 'https://site.example/sprite.svg', { mimeType: 'image/svg+xml' })
    expect(await fetcher.fetch('/sprite.svg#icon')).toEqual({ kind: 'ok', body: PNG, type: 'image/svg+xml' })
  })

  it('a body Chrome no longer keeps gives nothing (the intentional fallback: a gap in the copy), and nothing is loaded again', async () => {
    const { cdp, emit, loadedNothing } = fakeCdp({
      'Network.getResponseBody': () => {
        throw new Error('No resource with given identifier found')
      }
    })
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://cdn.example/a.png')
    expect(await fetcher.fetch('https://cdn.example/a.png')).toEqual({ kind: 'none' })
    loadedNothing()
  })

  it('a resource bigger than REPLICA_RESOURCE_MAX is refused: by what was received before reading, or by its body', async () => {
    const big = Buffer.alloc(REPLICA_RESOURCE_MAX + 10, 1)
    const received = fakeCdp(body(big))
    const one = await startReplicaFetcher(received.cdp)
    loaded(received.emit, 'r1', 'https://cdn.example/big.png', { size: REPLICA_RESOURCE_MAX + 1 })
    expect(await one.fetch('https://cdn.example/big.png')).toEqual({ kind: 'too-big' })
    expect(received.methods()).not.toContain('Network.getResponseBody')

    const kept = fakeCdp(body(big))
    const two = await startReplicaFetcher(kept.cdp)
    loaded(kept.emit, 'r2', 'https://cdn.example/big.png')
    expect(await two.fetch('https://cdn.example/big.png')).toEqual({ kind: 'too-big' })
  })

  it('without the network domain nothing is served, and nothing is loaded instead', async () => {
    const { cdp, loadedNothing } = fakeCdp({
      'Network.enable': () => {
        throw new Error('no network')
      }
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetcher = await startReplicaFetcher(cdp)
    expect(await fetcher.fetch('https://site.example/before.png')).toEqual({ kind: 'none' })
    loadedNothing()
  })

  it('a read that never answers gives nothing after the deadline instead of holding the ask', async () => {
    vi.useFakeTimers()
    const { cdp, emit } = fakeCdp({ 'Network.getResponseBody': () => new Promise(() => undefined) })
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://slow.example/a.png')
    const pending = fetcher.fetch('https://slow.example/a.png')
    await vi.advanceTimersByTimeAsync(REPLICA_FETCH_DEADLINE_MS + 1)
    expect(await pending).toEqual({ kind: 'none' })
  })

  it('a stopped fetcher reads nothing, and an ask waiting on a load ends', async () => {
    const { cdp, emit, methods } = fakeCdp(body(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://cdn.example/a.png', { finished: false })
    const waiting = fetcher.fetch('https://cdn.example/a.png')
    await new Promise((resolve) => setTimeout(resolve, 5))
    await fetcher.stop()
    expect(await waiting).toEqual({ kind: 'none' })
    expect(await fetcher.fetch('https://cdn.example/a.png')).toEqual({ kind: 'none' })
    expect(methods()).not.toContain('Network.getResponseBody')
  })
})
