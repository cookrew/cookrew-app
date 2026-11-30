// THE PHONE TURNS EACH REF INTO A blob: URL BEFORE rrweb SEES IT (renderer/replica/replica-resources.ts).
import { describe, expect, it, vi } from 'vitest'
import { blobOf, createResourceLoader, REPLICA_RESOURCE_WAIT_MS } from '../src/renderer/src/replica/replica-resources'
import { REPLICA_RESOURCE_MAX } from '../src/shared/replica-resources'

const REF = (n: number): string => n.toString(16).padStart(8, '0')
const named = (...refs: string[]): string => JSON.stringify([{ type: 2, data: { node: { childNodes: refs.map((ref) => ({ attributes: { src: `cookrewref:${ref}` } })) } } }])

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
  const waiting = new Map<string, { resolve: (blob: Blob | null) => void; reject: (error: unknown) => void; signal: AbortSignal }>()
  let inFlight = 0
  let most = 0
  const fetch = vi.fn((gen: number, ref: string, signal: AbortSignal) => {
    inFlight += 1
    most = Math.max(most, inFlight)
    return new Promise<Blob | null>((resolve, reject) => {
      const done = (): void => void (inFlight -= 1)
      waiting.set(`${gen}:${ref}`, {
        resolve: (blob) => {
          done()
          resolve(blob)
        },
        reject: (error) => {
          done()
          reject(error)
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

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('refs to blob: URLs', () => {
  it('every ref a snapshot names is fetched and replaced by its blob: URL; a JSON with none is handed back at once', async () => {
    const objectUrls = urls()
    const fetch = vi.fn(async (_gen: number, _ref: string, _signal: AbortSignal) => new Blob(['png'], { type: 'image/png' }))
    const loader = createResourceLoader({ fetch, urls: objectUrls })
    expect(loader.resolve(1, '[{"type":2}]')).toBe('[{"type":2}]')
    const text = await loader.resolve(1, named(REF(1), REF(2), REF(1)))
    expect(text).not.toContain('cookrewref:')
    expect(text).toContain('blob:phone/1')
    expect(text).toContain('blob:phone/2')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      [1, REF(1)],
      [1, REF(2)]
    ])
  })

  it('a failed or refused fetch leaves that ref where it was (it draws nothing) and does not hold the rest', async () => {
    const fetch = vi.fn(async (_gen: number, ref: string) => {
      if (ref === REF(1)) throw new Error('offline')
      return ref === REF(2) ? null : new Blob(['ok'], { type: 'image/png' })
    })
    const loader = createResourceLoader({ fetch, urls: urls() })
    const text = await loader.resolve(1, named(REF(1), REF(2), REF(3)))
    expect(text).toContain(`cookrewref:${REF(1)}`)
    expect(text).toContain(`cookrewref:${REF(2)}`)
    expect(text).not.toContain(`cookrewref:${REF(3)}`)
    // Failed once in this gen: a later batch of the same gen does not ask again.
    await loader.resolve(1, named(REF(1)))
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('a fetch that never answers holds the mount REPLICA_RESOURCE_WAIT_MS at most', async () => {
    vi.useFakeTimers()
    try {
      const pending = manualFetch()
      const loader = createResourceLoader({ fetch: pending.fetch, urls: urls() })
      let done: string | null = null
      void (loader.resolve(1, named(REF(1))) as Promise<string>).then((text) => (done = text))
      await vi.advanceTimersByTimeAsync(REPLICA_RESOURCE_WAIT_MS - 1)
      expect(done).toBeNull()
      await vi.advanceTimersByTimeAsync(2)
      expect(done).toContain(`cookrewref:${REF(1)}`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('at most six at a time, and at most REPLICA_RESOURCES_MAX for one gen', async () => {
    const pending = manualFetch()
    const loader = createResourceLoader({ fetch: pending.fetch, urls: urls(), max: 10 })
    const refs = Array.from({ length: 14 }, (_, i) => REF(i + 1))
    const text = loader.resolve(1, named(...refs)) as Promise<string>
    await settle()
    expect(pending.fetch).toHaveBeenCalledTimes(6)
    for (let round = 0; round < 4; round += 1) {
      for (const ref of refs) pending.give(1, ref)
      await settle()
    }
    const out = await text
    expect(pending.most()).toBe(6)
    expect(pending.fetch).toHaveBeenCalledTimes(10)
    expect(out.match(/cookrewref:/g)?.length).toBe(4)
  })

  it('a ref the phone already holds is not fetched again; another gen keeps it and lets the rest go once it is on screen', async () => {
    const objectUrls = urls()
    const fetch = vi.fn(async () => new Blob(['ok'], { type: 'image/png' }))
    const loader = createResourceLoader({ fetch, urls: objectUrls })
    await loader.resolve(1, named(REF(1), REF(2)))
    loader.mounted(1)
    await loader.resolve(1, named(REF(2)))
    expect(fetch).toHaveBeenCalledTimes(2)
    const second = await loader.resolve(2, named(REF(2), REF(3)))
    expect(second).toContain('blob:phone/2')
    expect(fetch).toHaveBeenCalledTimes(3)
    // Gen 1 still on screen until gen 2 mounts: nothing it shows is revoked yet.
    expect(objectUrls.revoked).toEqual([])
    loader.mounted(2)
    expect(objectUrls.revoked).toEqual(['blob:phone/1'])
    loader.close()
    expect([...objectUrls.revoked].sort()).toEqual(['blob:phone/1', 'blob:phone/2', 'blob:phone/3'])
  })

  it('closing aborts what is in flight and makes nothing afterwards', async () => {
    const objectUrls = urls()
    const pending = manualFetch()
    const loader = createResourceLoader({ fetch: pending.fetch, urls: objectUrls })
    const text = loader.resolve(1, named(REF(1))) as Promise<string>
    await settle()
    const signal = pending.waiting.get(`1:${REF(1)}`)?.signal
    loader.close()
    expect(signal?.aborted).toBe(true)
    pending.give(1, REF(1))
    await text
    expect(objectUrls.createObjectURL).not.toHaveBeenCalled()
    expect(loader.resolve(2, named(REF(2)))).toBe(named(REF(2)))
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
