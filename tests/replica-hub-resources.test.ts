// A CARD'S REFS, SERVED FROM ITS OWN CHROME FOR THE GEN THAT NAMED THEM (main/replica/replica-hub.ts + replica-resources.ts).
import { describe, expect, it, vi } from 'vitest'
import type { Fetched, ReplicaFetcher } from '../src/main/replica/replica-fetch'
import { ReplicaHub } from '../src/main/replica/replica-hub'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'
import { joinSnapshot, type ReplicaSnapshot } from '../src/shared/replica-wire'

const HELLO = JSON.stringify({ k: 'hello', title: 'Feed', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' })
const snapshotWith = (src: string): string =>
  JSON.stringify({
    k: 'ev',
    e: { type: 2, timestamp: 2, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'img', attributes: { src }, childNodes: [] }] } } }
  })
const BYTES = Buffer.from('png-bytes')

function setup(answer: (url: string) => Fetched = () => ({ kind: 'ok', body: BYTES, type: 'image/png' }), cacheBytes?: number) {
  const cdp: ReplicaCdp = { send: vi.fn(async () => ({})), on: vi.fn(), off: vi.fn() }
  let emit: (payload: string) => void = () => undefined
  const tap: ReplicaTap = {
    scroll: vi.fn(async () => undefined),
    checkpoint: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    control: vi.fn(async () => null),
    input: vi.fn(async () => undefined),
    capture: vi.fn(async () => null)
  }
  const fetcher: ReplicaFetcher & { fetch: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } = {
    fetch: vi.fn(async (url: string) => answer(url)),
    stop: vi.fn(async () => undefined)
  }
  const startFetcher = vi.fn(async () => fetcher)
  const hub = new ReplicaHub(
    { replicaTarget: () => cdp },
    {
      startTap: async (_cdp, onPayload) => {
        emit = onPayload
        return tap
      },
      startFetcher,
      ...(cacheBytes === undefined ? {} : { resourceCacheBytes: cacheBytes })
    }
  )
  const refOf = (gen: number): string => {
    const chunks = hub.session.replay().filter((m): m is ReplicaSnapshot => m.t === 'rsnap')
    return /cookrewref:([0-9a-f]{8})/.exec(joinSnapshot(chunks, gen) ?? '')?.[1] ?? ''
  }
  return { hub, cdp, fetcher, startFetcher, tap, emit: (payload: string) => emit(payload), refOf }
}

describe('a ref’s bytes', () => {
  it('start with the recorder on the same page, and come from that page: once, then from the cache', async () => {
    const { hub, cdp, fetcher, startFetcher, emit, refOf } = setup()
    await hub.enter()
    expect(startFetcher).toHaveBeenCalledWith(cdp)
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    const ref = refOf(1)
    expect(await hub.resource(1, ref)).toEqual({ kind: 'ok', body: BYTES, type: 'image/png' })
    expect(await hub.resource(1, ref)).toEqual({ kind: 'ok', body: BYTES, type: 'image/png' })
    expect(fetcher.fetch).toHaveBeenCalledTimes(1)
    expect(fetcher.fetch).toHaveBeenCalledWith('https://cdn.example/hero.png')
  })

  it('two asks at once share one fetch', async () => {
    const { hub, fetcher, emit, refOf } = setup()
    await hub.enter()
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    const [a, b] = await Promise.all([hub.resource(1, refOf(1)), hub.resource(1, refOf(1))])
    expect(a).toEqual(b)
    expect(fetcher.fetch).toHaveBeenCalledTimes(1)
  })

  it('another gen’s ref, or one this gen never named, is nothing, and the page is not asked', async () => {
    const { hub, fetcher, emit, refOf } = setup()
    await hub.enter()
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    const ref = refOf(1)
    expect(await hub.resource(1, 'deadbeef')).toEqual({ kind: 'none' })
    emit(HELLO)
    expect(await hub.resource(1, ref)).toEqual({ kind: 'none' })
    expect(await hub.resource(2, ref)).toEqual({ kind: 'none' })
    expect(fetcher.fetch).not.toHaveBeenCalled()
  })

  it('a new gen starts an empty cache: the same picture is fetched again for it', async () => {
    const { hub, fetcher, emit, refOf } = setup()
    await hub.enter()
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    await hub.resource(1, refOf(1))
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    await hub.resource(2, refOf(2))
    expect(fetcher.fetch).toHaveBeenCalledTimes(2)
  })

  it('a failed fetch is asked again next time; a resource too big stays refused; past the cache’s bytes nothing more is kept', async () => {
    let fail = true
    const answers = setup(() => (fail ? { kind: 'none' } : { kind: 'ok', body: BYTES, type: 'image/png' }))
    await answers.hub.enter()
    answers.emit(HELLO)
    answers.emit(snapshotWith('https://cdn.example/hero.png'))
    expect(await answers.hub.resource(1, answers.refOf(1))).toEqual({ kind: 'none' })
    fail = false
    expect((await answers.hub.resource(1, answers.refOf(1))).kind).toBe('ok')
    expect(answers.fetcher.fetch).toHaveBeenCalledTimes(2)

    const big = setup(() => ({ kind: 'too-big' }))
    await big.hub.enter()
    big.emit(HELLO)
    big.emit(snapshotWith('https://cdn.example/huge.png'))
    expect(await big.hub.resource(1, big.refOf(1))).toEqual({ kind: 'too-big' })
    expect(await big.hub.resource(1, big.refOf(1))).toEqual({ kind: 'too-big' })
    expect(big.fetcher.fetch).toHaveBeenCalledTimes(1)

    const small = setup(undefined, BYTES.length - 1)
    await small.hub.enter()
    small.emit(HELLO)
    small.emit(snapshotWith('https://cdn.example/hero.png'))
    await small.hub.resource(1, small.refOf(1))
    await small.hub.resource(1, small.refOf(1))
    expect(small.fetcher.fetch).toHaveBeenCalledTimes(2)
  })

  it('with the recorder out, nothing is fetched; the fetcher goes out with it', async () => {
    const { hub, fetcher, emit, refOf } = setup()
    await hub.enter()
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    const ref = refOf(1)
    await hub.close()
    expect(fetcher.stop).toHaveBeenCalledTimes(1)
    expect(await hub.resource(1, ref)).toEqual({ kind: 'none' })
    expect(fetcher.fetch).not.toHaveBeenCalled()
  })

  it('a fetcher that cannot start leaves the replica running, with no bytes to give', async () => {
    const cdp: ReplicaCdp = { send: vi.fn(async () => ({})), on: vi.fn(), off: vi.fn() }
    let emit: (payload: string) => void = () => undefined
    const hub = new ReplicaHub(
      { replicaTarget: () => cdp },
      {
        startTap: async (_cdp, onPayload) => {
          emit = onPayload
          return { scroll: vi.fn(), checkpoint: vi.fn(), stop: vi.fn(async () => undefined), control: vi.fn(), input: vi.fn() } as unknown as ReplicaTap
        },
        startFetcher: async () => {
          throw new Error('no network domain')
        }
      }
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await hub.enter()).toBe(true)
    emit(HELLO)
    emit(snapshotWith('https://cdn.example/hero.png'))
    const chunks = hub.session.replay().filter((m): m is ReplicaSnapshot => m.t === 'rsnap')
    const ref = /cookrewref:([0-9a-f]{8})/.exec(joinSnapshot(chunks, 1) ?? '')?.[1] ?? ''
    expect(await hub.resource(1, ref)).toEqual({ kind: 'none' })
    error.mockRestore()
  })
})
