// A REF'S BYTES, FROM THE CARD CHROME'S OWN NETWORK AND NOTHING ELSE (main/replica/replica-fetch.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startReplicaFetcher, REPLICA_FETCH_DEADLINE_MS } from '../src/main/replica/replica-fetch'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'
import { REPLICA_RESOURCE_MAX } from '../src/shared/replica-resources'

const PAGE = 'https://site.example/feed'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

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
  return { cdp, calls, emit, methods, listeners }
}

/** A loaded response the page already has, as the Network domain tells of it. */
function loaded(emit: (method: string, params: Record<string, unknown>) => void, requestId: string, url: string, mimeType: string): void {
  emit('Network.responseReceived', { requestId, type: 'Image', response: { url, mimeType, status: 200 } })
  emit('Network.loadingFinished', { requestId })
}

/** loadNetworkResource answering with a stream that IO.read hands out in pieces. */
function streamed(body: Buffer, headers: Record<string, string> = { 'Content-Type': 'image/png' }, piece = 3): Answers {
  let at = 0
  return {
    'Network.loadNetworkResource': () => ({ resource: { success: true, httpStatusCode: 200, stream: 'h1', headers } }),
    'IO.read': () => {
      const part = body.subarray(at, at + piece)
      at += part.length
      return { data: part.toString('base64'), base64Encoded: true, eof: at >= body.length }
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a ref’s bytes', () => {
  it('watches the page’s network while it runs, and stops watching when stopped', async () => {
    const { cdp, methods, listeners } = fakeCdp()
    const fetcher = await startReplicaFetcher(cdp)
    expect(methods()).toContain('Network.enable')
    expect(listeners.get('Network.responseReceived')?.size).toBe(1)
    await fetcher.stop()
    expect(methods()).toContain('Network.disable')
    expect(listeners.get('Network.responseReceived')?.size ?? 0).toBe(0)
  })

  it('a resource the page already loaded is read back with getResponseBody: no new request at all', async () => {
    const { cdp, emit, methods, calls } = fakeCdp({
      'Network.getResponseBody': () => ({ body: PNG.toString('base64'), base64Encoded: true })
    })
    const nodeFetch = vi.spyOn(globalThis, 'fetch')
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r7', 'https://cdn.example/hero.png', 'image/png')
    const got = await fetcher.fetch('https://cdn.example/hero.png')
    expect(got).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
    expect(calls.find((call) => call.method === 'Network.getResponseBody')?.params).toEqual({ requestId: 'r7' })
    expect(methods()).not.toContain('Network.loadNetworkResource')
    expect(nodeFetch).not.toHaveBeenCalled()
  })

  it('anything else is loaded by the card page’s own loader (its cookies, its cache), read in pieces, and the stream closed', async () => {
    const { cdp, calls, methods } = fakeCdp(streamed(PNG))
    const nodeFetch = vi.spyOn(globalThis, 'fetch')
    const fetcher = await startReplicaFetcher(cdp)
    const got = await fetcher.fetch('/static/hero.png')
    expect(got).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
    const load = calls.find((call) => call.method === 'Network.loadNetworkResource')?.params
    // A root-relative URL is the page's: resolved against the top document, never sent anywhere as it is.
    expect(load).toEqual({ frameId: 'top', url: 'https://site.example/static/hero.png', options: { disableCache: false, includeCredentials: true } })
    expect(methods().filter((method) => method === 'IO.read').length).toBeGreaterThan(1)
    expect(calls.find((call) => call.method === 'IO.close')?.params).toEqual({ handle: 'h1' })
    expect(nodeFetch).not.toHaveBeenCalled()
  })

  it('a response the page saw that can no longer be read back is loaded again instead', async () => {
    const { cdp, emit, methods } = fakeCdp({
      'Network.getResponseBody': () => {
        throw new Error('No resource with given identifier found')
      },
      ...streamed(PNG)
    })
    const fetcher = await startReplicaFetcher(cdp)
    loaded(emit, 'r1', 'https://cdn.example/a.png', 'image/png')
    expect((await fetcher.fetch('https://cdn.example/a.png')).kind).toBe('ok')
    expect(methods()).toContain('Network.loadNetworkResource')
  })

  it('a resource bigger than REPLICA_RESOURCE_MAX is refused: by its length before reading, or as it streams', async () => {
    const declared = fakeCdp(streamed(PNG, { 'content-type': 'image/png', 'content-length': String(REPLICA_RESOURCE_MAX + 1) }))
    const one = await startReplicaFetcher(declared.cdp)
    expect(await one.fetch('https://cdn.example/big.png')).toEqual({ kind: 'too-big' })
    expect(declared.methods()).not.toContain('IO.read')
    expect(declared.methods()).toContain('IO.close')

    const big = Buffer.alloc(REPLICA_RESOURCE_MAX + 10, 1)
    const streaming = fakeCdp(streamed(big, { 'content-type': 'image/png' }, 1024 * 1024))
    const two = await startReplicaFetcher(streaming.cdp)
    expect(await two.fetch('https://cdn.example/big.png')).toEqual({ kind: 'too-big' })
    expect(streaming.methods()).toContain('IO.close')

    const known = fakeCdp({ 'Network.getResponseBody': () => ({ body: big.toString('base64'), base64Encoded: true }) })
    const three = await startReplicaFetcher(known.cdp)
    loaded(known.emit, 'r2', 'https://cdn.example/big.png', 'image/png')
    expect(await three.fetch('https://cdn.example/big.png')).toEqual({ kind: 'too-big' })
  })

  it('a failed load, an error status, a page or a script, and a non-web URL give nothing', async () => {
    const failed = fakeCdp({ 'Network.loadNetworkResource': () => ({ resource: { success: false, netError: -105 } }) })
    expect(await (await startReplicaFetcher(failed.cdp)).fetch('https://gone.example/a.png')).toEqual({ kind: 'none' })

    const status = fakeCdp({ 'Network.loadNetworkResource': () => ({ resource: { success: true, httpStatusCode: 404, stream: 'h2', headers: {} } }) })
    expect(await (await startReplicaFetcher(status.cdp)).fetch('https://site.example/a.png')).toEqual({ kind: 'none' })
    expect(status.methods()).toContain('IO.close')

    const html = fakeCdp(streamed(Buffer.from('<html>'), { 'content-type': 'text/html' }))
    expect(await (await startReplicaFetcher(html.cdp)).fetch('https://site.example/page')).toEqual({ kind: 'none' })

    const odd = fakeCdp()
    const fetcher = await startReplicaFetcher(odd.cdp)
    expect(await fetcher.fetch('file:///etc/passwd')).toEqual({ kind: 'none' })
    expect(odd.methods()).not.toContain('Network.loadNetworkResource')
  })

  it('a load that never answers gives nothing after the deadline instead of holding the ask', async () => {
    vi.useFakeTimers()
    try {
      const { cdp } = fakeCdp({ 'Network.loadNetworkResource': () => new Promise(() => undefined) })
      const fetcher = await startReplicaFetcher(cdp)
      const pending = fetcher.fetch('https://slow.example/a.png')
      await vi.advanceTimersByTimeAsync(REPLICA_FETCH_DEADLINE_MS + 1)
      expect(await pending).toEqual({ kind: 'none' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stopped fetcher fetches nothing', async () => {
    const { cdp, methods } = fakeCdp(streamed(PNG))
    const fetcher = await startReplicaFetcher(cdp)
    await fetcher.stop()
    expect(await fetcher.fetch('https://cdn.example/a.png')).toEqual({ kind: 'none' })
    expect(methods()).not.toContain('Network.loadNetworkResource')
  })
})
