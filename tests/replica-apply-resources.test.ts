// THE COPY IS DRAWN WITH blob: URLS, IN ORDER, AND NEVER WAITS ON A PICTURE FOR LONG (replica-apply.ts + replica-resources.ts).
import { describe, expect, it, vi } from 'vitest'
import { createReplicaApply, type RecordedEvent, type ReplicaPhase } from '../src/renderer/src/replica/replica-apply'
import { createResourceLoader, REPLICA_RESOURCE_WAIT_MS } from '../src/renderer/src/replica/replica-resources'
import { snapshotChunks, type ReplicaHello } from '../src/shared/replica-wire'

const hello = (gen: number): object => ({ t: 'rhello', v: 1, gen, title: 'Feed', vw: 390, vh: 844 })
const img = (ref: string): object => ({ type: 2, id: 5, tagName: 'img', attributes: { src: `cookrewref:${ref}` }, childNodes: [] })
const full = (...refs: string[]): object => ({ type: 2, timestamp: 2, data: { node: { type: 0, id: 1, childNodes: refs.map(img) } } })
const snapshot = (gen: number, ...refs: string[]): object[] => snapshotChunks(gen, JSON.stringify([full(...refs)]))
const added = (ref: string | null, n: number): RecordedEvent => ({
  type: 3,
  timestamp: 10 + n,
  data: { source: 0, adds: ref === null ? [] : [{ parentId: 1, nextId: null, node: img(ref) }], removes: [], texts: [{ id: 9, value: `n${n}` }], attributes: [] }
})
const mut = (gen: number, seq: number, ref: string | null): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify([added(ref, seq)]) })

/** Fetches the test answers by hand. */
function manual() {
  const waiting = new Map<string, (blob: Blob | null) => void>()
  const fetch = vi.fn((gen: number, ref: string) => new Promise<Blob | null>((resolve) => waiting.set(`${gen}:${ref}`, resolve)))
  const give = (gen: number, ref: string, blob: Blob | null = new Blob(['x'], { type: 'image/png' })): void => waiting.get(`${gen}:${ref}`)?.(blob)
  return { fetch, give }
}

function rig(fetch: (gen: number, ref: string, signal: AbortSignal) => Promise<Blob | null>) {
  let n = 0
  const revoked: string[] = []
  const urls = { createObjectURL: () => `blob:phone/${(n += 1)}`, revokeObjectURL: (url: string) => void revoked.push(url) }
  const resources = createResourceLoader({ fetch, urls })
  const log: string[] = []
  const phases: ReplicaPhase[] = []
  const surface = {
    mount: (hi: ReplicaHello, events: readonly RecordedEvent[]) => void log.push(`mount ${hi.gen} ${JSON.stringify(events)}`),
    apply: (events: readonly RecordedEvent[]) => void log.push(`apply ${JSON.stringify(events)}`),
    close: () => void log.push('close')
  }
  const apply = createReplicaApply({ surface, send: vi.fn(), onPhase: (phase) => phases.push(phase), resources })
  const take = (...messages: object[]): void => {
    for (const message of messages) apply.take(message)
  }
  return { apply, take, log, phases, revoked }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('a copy drawn with the Mac’s pictures', () => {
  it('the snapshot is mounted only once its refs are blob: URLs; the replayer never sees a ref it could have had', async () => {
    const { fetch, give } = manual()
    const { take, log, phases, apply } = rig(fetch)
    take(hello(1), ...snapshot(1, 'aaaaaaa1', 'aaaaaaa2'))
    expect(log).toEqual([])
    expect(phases).toEqual([])
    expect(apply.mountedGen()).toBeNull()
    give(1, 'aaaaaaa1')
    give(1, 'aaaaaaa2')
    await settle()
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('blob:phone/1')
    expect(log[0]).toContain('blob:phone/2')
    expect(log[0]).not.toContain('cookrewref:')
    expect(phases.at(-1)).toMatchObject({ kind: 'native', gen: 1 })
    expect(apply.mountedGen()).toBe(1)
  })

  it('a failed fetch does not keep the copy from being drawn: the ref stays, and draws nothing', async () => {
    const { log } = (() => {
      const made = rig(async (_gen, ref) => (ref === 'bbbbbbb1' ? null : new Blob(['x'], { type: 'image/png' })))
      made.take(hello(1), ...snapshot(1, 'bbbbbbb1', 'bbbbbbb2'))
      return made
    })()
    await settle()
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('cookrewref:bbbbbbb1')
    expect(log[0]).not.toContain('cookrewref:bbbbbbb2')
  })

  it('a fetch that never answers holds the mount REPLICA_RESOURCE_WAIT_MS, then the copy is drawn without it', async () => {
    vi.useFakeTimers()
    try {
      const { take, log } = rig(() => new Promise(() => undefined))
      take(hello(1), ...snapshot(1, 'ccccccc1'))
      await vi.advanceTimersByTimeAsync(REPLICA_RESOURCE_WAIT_MS + 1)
      expect(log).toHaveLength(1)
      expect(log[0]).toContain('cookrewref:ccccccc1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a batch that adds a picture waits for it, and a batch after it waits behind it: never reordered', async () => {
    const { fetch, give } = manual()
    const { take, log } = rig(fetch)
    take(hello(1), ...snapshot(1))
    expect(log).toHaveLength(1)
    take(mut(1, 1, 'ddddddd1'), mut(1, 2, null))
    expect(log).toHaveLength(1)
    give(1, 'ddddddd1')
    await settle()
    expect(log).toHaveLength(3)
    expect(log[1]).toContain('blob:phone/1')
    expect(log[1]).toContain('"n1"')
    expect(log[2]).toContain('"n2"')
  })

  it('a copy that falls back while a mount waits never draws it; its blobs go', async () => {
    const { fetch, give } = manual()
    const { take, log, phases, apply, revoked } = rig(fetch)
    take(hello(1), ...snapshot(1, 'eeeeeee1'))
    apply.end('closed')
    expect(phases).toEqual([{ kind: 'picture', reason: 'closed' }])
    give(1, 'eeeeeee1')
    await settle()
    expect(log).toEqual(['close'])
    expect(revoked).toEqual([])
  })

  it('a newer gen’s hello while an older mount waits: the old one is skipped, and its pictures go once the new one is on screen', async () => {
    const { fetch, give } = manual()
    const { take, log, revoked } = rig(fetch)
    take(hello(1), ...snapshot(1, 'fffffff1'))
    take(hello(2), ...snapshot(2, 'fffffff2'))
    give(1, 'fffffff1')
    await settle()
    expect(log).toEqual([])
    give(2, 'fffffff2')
    await settle()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatch(/^mount 2 /)
    expect(revoked).toEqual(['blob:phone/1'])
  })
})
