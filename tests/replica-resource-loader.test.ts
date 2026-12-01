// THE PHONE ASKS FOR EACH REF AND SAYS WHEN IT CAME; NOTHING WAITS ON IT (renderer/replica/replica-resources.ts).
import { describe, expect, it, vi } from 'vitest'
import { blobOf, createResourceLoader, REPLICA_RESOURCE_CAP_MS } from '../src/renderer/src/replica/replica-resources'
import { REPLICA_RESOURCE_MAX } from '../src/shared/replica-resources'

const REF = (n: number): string => n.toString(16).padStart(8, '0')

/** Object URLs as a list: made in order, revoked by name. */
function urls() {
  let n = 0
  const made: string[] = []
  const revoked: string[] = []
  return {
    made,
    revoked,
    createObjectURL: vi.fn(() => {
      const url = `blob:phone/${(n += 1)}`
      made.push(url)
      return url
    }),
    revokeObjectURL: vi.fn((url: string) => void revoked.push(url))
  }
}

/** A fetch the test settles by hand, per ref. */
function manualFetch() {
  const waiting = new Map<string, { resolve: (blob: Blob | null) => void; signal: AbortSignal }>()
  let inFlight = 0
  let most = 0
  const fetch = vi.fn((gen: number, ref: string, signal: AbortSignal) => {
    inFlight += 1
    most = Math.max(most, inFlight)
    return new Promise<Blob | null>((resolve) => {
      waiting.set(`${gen}:${ref}`, {
        resolve: (blob) => {
          inFlight -= 1
          resolve(blob)
        },
        signal
      })
    })
  })
  const give = (gen: number, ref: string, blob: Blob | null = new Blob(['x'], { type: 'image/png' })): void => {
    const one = waiting.get(`${gen}:${ref}`)
    waiting.delete(`${gen}:${ref}`)
    one?.resolve(blob)
  }
  return { fetch, waiting, most: () => most, give }
}

const settle = async (): Promise<void> => {
  for (let n = 0; n < 3; n += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function listened(loader: ReturnType<typeof createResourceLoader>): [string, string | null][] {
  const heard: [string, string | null][] = []
  loader.listen((ref, url) => void heard.push([ref, url]))
  return heard
}

describe('asking for refs', () => {
  it('returns at once with the refs on their way, and says each one’s blob: URL when it comes', async () => {
    const pending = manualFetch()
    const loader = createResourceLoader({ fetch: pending.fetch, urls: urls() })
    const heard = listened(loader)
    const coming = loader.want(1, [REF(1), REF(2), REF(1)])
    expect([...coming]).toEqual([REF(1), REF(2)])
    expect(loader.urlOf(REF(1))).toBeNull()
    await settle()
    expect(pending.fetch.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      [1, REF(1)],
      [1, REF(2)]
    ])
    pending.give(1, REF(2))
    await settle()
    expect(heard).toEqual([[REF(2), 'blob:phone/1']])
    expect(loader.urlOf(REF(2))).toBe('blob:phone/1')
    // Held: asked again, it is not on its way, and nothing is fetched.
    expect([...loader.want(1, [REF(2)])]).toEqual([])
    // On its way: asked again, it is still coming, and fetched once.
    expect([...loader.want(1, [REF(1)])]).toEqual([REF(1)])
    expect(pending.fetch).toHaveBeenCalledTimes(2)
  })

  it('a failed or refused fetch is said as null, and is not asked again in that gen', async () => {
    const fetch = vi.fn(async (_gen: number, ref: string) => {
      if (ref === REF(1)) throw new Error('offline')
      return ref === REF(2) ? null : new Blob(['ok'], { type: 'image/png' })
    })
    const loader = createResourceLoader({ fetch, urls: urls() })
    const heard = listened(loader)
    loader.want(1, [REF(1), REF(2), REF(3)])
    await settle()
    expect([...heard].sort()).toEqual([
      [REF(1), null],
      [REF(2), null],
      [REF(3), 'blob:phone/1']
    ])
    expect([...loader.want(1, [REF(1)])]).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('a fetch that never answers is given up after REPLICA_RESOURCE_CAP_MS (10 s): aborted, said as null', async () => {
    vi.useFakeTimers()
    try {
      expect(REPLICA_RESOURCE_CAP_MS).toBe(10_000)
      const pending = manualFetch()
      const loader = createResourceLoader({ fetch: pending.fetch, urls: urls() })
      const heard = listened(loader)
      loader.want(1, [REF(1)])
      await vi.advanceTimersByTimeAsync(REPLICA_RESOURCE_CAP_MS - 1)
      expect(heard).toEqual([])
      const signal = pending.waiting.get(`1:${REF(1)}`)?.signal
      await vi.advanceTimersByTimeAsync(2)
      expect(heard).toEqual([[REF(1), null]])
      expect(signal?.aborted).toBe(true)
      // Bytes that come after the cap make nothing.
      pending.give(1, REF(1))
      await vi.advanceTimersByTimeAsync(1)
      expect(loader.urlOf(REF(1))).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('at most six at a time, and at most `max` asked for one gen', async () => {
    const pending = manualFetch()
    const loader = createResourceLoader({ fetch: pending.fetch, urls: urls(), max: 10 })
    const refs = Array.from({ length: 14 }, (_, i) => REF(i + 1))
    expect(loader.want(1, refs).size).toBe(10)
    await settle()
    expect(pending.fetch).toHaveBeenCalledTimes(6)
    for (let round = 0; round < 4; round += 1) {
      for (const ref of refs) pending.give(1, ref)
      await settle()
    }
    expect(pending.most()).toBe(6)
    expect(pending.fetch).toHaveBeenCalledTimes(10)
  })

  it('a ref the phone already holds is used again by a later gen; blobs no gen on screen names are let go', async () => {
    const objectUrls = urls()
    const fetch = vi.fn(async () => new Blob(['ok'], { type: 'image/png' }))
    const loader = createResourceLoader({ fetch, urls: objectUrls })
    loader.want(1, [REF(1), REF(2)])
    await settle()
    loader.mounted(1)
    expect([...loader.want(2, [REF(2), REF(3)])]).toEqual([REF(3)])
    await settle()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(objectUrls.revoked).toEqual([])
    loader.mounted(2)
    expect(objectUrls.revoked).toEqual(['blob:phone/1'])
    loader.close()
    expect([...objectUrls.revoked].sort()).toEqual(['blob:phone/1', 'blob:phone/2', 'blob:phone/3'])
  })

  it('closing aborts what is in flight, makes nothing and says nothing afterwards', async () => {
    const objectUrls = urls()
    const pending = manualFetch()
    const loader = createResourceLoader({ fetch: pending.fetch, urls: objectUrls })
    const heard = listened(loader)
    loader.want(1, [REF(1)])
    await settle()
    const signal = pending.waiting.get(`1:${REF(1)}`)?.signal
    loader.close()
    expect(signal?.aborted).toBe(true)
    pending.give(1, REF(1))
    await settle()
    expect(objectUrls.createObjectURL).not.toHaveBeenCalled()
    expect(heard).toEqual([])
    expect([...loader.want(2, [REF(2)])]).toEqual([])
  })
})

describe('a response as a blob', () => {
  it('keeps a picture, a font or a stylesheet, typed; refuses an error, a page, and anything too big', async () => {
    const png = await blobOf(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }))
    expect(png?.type).toBe('image/png')
    expect(png?.size).toBe(3)
    expect((await blobOf(new Response('a{}', { headers: { 'content-type': 'text/css; charset=utf-8' } })))?.type).toBe('text/css')
    expect(await blobOf(new Response('no', { status: 404, headers: { 'content-type': 'image/png' } }))).toBeNull()
    expect(await blobOf(new Response('<html>', { headers: { 'content-type': 'text/html' } }))).toBeNull()
    expect(await blobOf(new Response('x', { headers: { 'content-type': 'image/png', 'content-length': String(REPLICA_RESOURCE_MAX + 1) } }))).toBeNull()
    expect(await blobOf(new Response(new Uint8Array(REPLICA_RESOURCE_MAX + 1), { headers: { 'content-type': 'image/png' } }))).toBeNull()
  })
})
