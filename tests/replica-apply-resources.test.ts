// THE COPY IS DRAWN AT ONCE, WITH PLACEHOLDERS, AND EACH PICTURE IS PUT IN AS IT COMES (replica-apply.ts + replica-resources.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReplicaApply, type RecordedEvent, type ReplicaPhase } from '../src/renderer/src/replica/replica-apply'
import type { ReplicaPatch } from '../src/renderer/src/replica/replica-patch'
import { REPLICA_PLACEHOLDER_IMAGE } from '../src/renderer/src/replica/replica-placeholder'
import { createResourceLoader, REPLICA_RESOURCE_CAP_MS } from '../src/renderer/src/replica/replica-resources'
import { snapshotChunks, type ReplicaHello } from '../src/shared/replica-wire'

const hello = (gen: number): object => ({ t: 'rhello', v: 1, gen, title: 'Feed', vw: 390, vh: 844 })
const img = (ref: string, id = 5): object => ({ type: 2, id, tagName: 'img', attributes: { src: `cookrewref:${ref}` }, childNodes: [] })
const styleTag = (ref: string): object => ({
  type: 2,
  id: 6,
  tagName: 'style',
  attributes: {},
  childNodes: [{ type: 3, id: 7, textContent: `.b{background:url(cookrewref:${ref})}`, isStyle: true }]
})
const full = (...children: object[]): object => ({ type: 2, timestamp: 2, data: { node: { type: 0, id: 1, childNodes: children } } })
const snapshot = (gen: number, ...children: object[]): object[] => snapshotChunks(gen, JSON.stringify([full(...children)]))
const added = (node: object | null, n: number): RecordedEvent => ({
  type: 3,
  timestamp: 10 + n,
  data: { source: 0, adds: node === null ? [] : [{ parentId: 1, nextId: null, node }], removes: [], texts: [{ id: 9, value: `n${n}` }], attributes: [] }
})
const mut = (gen: number, seq: number, node: object | null): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify([added(node, seq)]) })
const setSrc = (gen: number, seq: number, id: number, src: string): object => ({
  t: 'rmut',
  gen,
  seq,
  ops: JSON.stringify([{ type: 3, timestamp: 20 + seq, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id, attributes: { src } }] } }])
})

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
  const patches: ReplicaPatch[] = []
  const phases: ReplicaPhase[] = []
  const surface = {
    mount: (hi: ReplicaHello, events: readonly RecordedEvent[]) => void log.push(`mount ${hi.gen} ${JSON.stringify(events)}`),
    apply: (events: readonly RecordedEvent[]) => void log.push(`apply ${JSON.stringify(events)}`),
    patch: (job: ReplicaPatch) => void patches.push(job),
    close: () => void log.push('close')
  }
  const apply = createReplicaApply({ surface, send: vi.fn(), onPhase: (phase) => phases.push(phase), resources })
  const take = (...messages: object[]): void => {
    for (const message of messages) apply.take(message)
  }
  const attributes = (): ReplicaPatch['attributes'][number][] => patches.flatMap((job) => job.attributes)
  return { apply, take, log, phases, revoked, patches, attributes }
}

const settle = async (): Promise<void> => {
  for (let n = 0; n < 3; n += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a copy drawn before its pictures', () => {
  it('a snapshot with a picture is mounted the moment it arrives, before any ref resolves, with a 1x1 placeholder for it', async () => {
    vi.useFakeTimers()
    const { fetch } = manual()
    const { take, log, phases, apply } = rig(fetch)
    const t0 = Date.now()
    take(hello(1), ...snapshot(1, img('aaaaaaa1'), img('aaaaaaa2', 8)))
    // Not one tick of the clock, not one ref fetched back: the copy is drawn and native.
    expect(Date.now() - t0).toBe(0)
    expect(log).toHaveLength(1)
    expect(log[0]).toMatch(/^mount 1 /)
    expect(log[0]).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(log[0]).not.toContain('cookrewref:')
    expect(phases).toEqual([{ kind: 'native', gen: 1, vw: 390, vh: 844, title: 'Feed' }])
    expect(apply.mountedGen()).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('the picture is put in when its blob: URL arrives: one patch for the node that named it', async () => {
    const { fetch, give } = manual()
    const { take, patches, attributes } = rig(fetch)
    take(hello(1), ...snapshot(1, img('aaaaaaa1'), img('aaaaaaa2', 8)))
    await settle()
    expect(patches).toEqual([])
    give(1, 'aaaaaaa1')
    give(1, 'aaaaaaa2')
    await settle()
    // Both came in the same turn: one pass.
    expect(patches).toHaveLength(1)
    expect(attributes()).toEqual([
      { id: 5, name: 'src', value: 'blob:phone/1' },
      { id: 8, name: 'src', value: 'blob:phone/2' }
    ])
  })

  it('a style tag’s background keeps its ref text, and its rules are patched when the blob comes', async () => {
    const { fetch, give } = manual()
    const { take, log, patches } = rig(fetch)
    take(hello(1), ...snapshot(1, styleTag('bbbbbbb1')))
    expect(log[0]).toContain('url(cookrewref:bbbbbbb1)')
    give(1, 'bbbbbbb1')
    await settle()
    expect(patches).toEqual([{ attributes: [], css: new Map([['bbbbbbb1', 'blob:phone/1']]) }])
  })

  it('a ref that fails, or never comes within the cap, is left as its placeholder; nothing throws and the copy stays', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn((_gen: number, ref: string) => (ref === 'ccccccc1' ? Promise.resolve(null) : new Promise<Blob | null>(() => undefined)))
    const { take, log, phases, patches } = rig(fetch)
    take(hello(1), ...snapshot(1, img('ccccccc1'), img('ccccccc2', 8)))
    await vi.advanceTimersByTimeAsync(REPLICA_RESOURCE_CAP_MS + 1)
    expect(patches).toEqual([])
    expect(log).toHaveLength(1)
    expect(log[0]).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(phases.at(-1)).toMatchObject({ kind: 'native', gen: 1 })
  })

  it('a batch that adds a picture is applied at once, and the batch behind it too, in order; its ref patches only its node', async () => {
    const { fetch, give } = manual()
    const { take, log, attributes } = rig(fetch)
    take(hello(1), ...snapshot(1, img('ddddddd0')))
    give(1, 'ddddddd0')
    await settle()
    take(mut(1, 1, img('ddddddd1', 9)), mut(1, 2, null))
    expect(log).toHaveLength(3)
    expect(log[1]).toContain('"n1"')
    expect(log[1]).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(log[2]).toContain('"n2"')
    give(1, 'ddddddd1')
    await settle()
    expect(attributes()).toEqual([
      { id: 5, name: 'src', value: 'blob:phone/1' },
      { id: 9, name: 'src', value: 'blob:phone/2' }
    ])
  })

  it('a node whose attribute changed since it was drawn is not patched with the old value', async () => {
    const { fetch, give } = manual()
    const { take, attributes } = rig(fetch)
    take(hello(1), ...snapshot(1, img('eeeeeee1')))
    take(setSrc(1, 1, 5, 'data:image/png;base64,AA=='))
    give(1, 'eeeeeee1')
    await settle()
    expect(attributes()).toEqual([])
  })

  it('a newer gen drops the patches still pending for the old copy', async () => {
    const { fetch, give } = manual()
    const { take, patches, log } = rig(fetch)
    take(hello(1), ...snapshot(1, img('fffffff1')))
    take(hello(2))
    give(1, 'fffffff1')
    await settle()
    expect(patches).toEqual([])
    take(...snapshot(2, img('fffffff2')))
    expect(log.at(-1)).toMatch(/^mount 2 /)
    give(2, 'fffffff2')
    await settle()
    expect(patches).toEqual([{ attributes: [{ id: 5, name: 'src', value: 'blob:phone/2' }], css: new Map() }])
  })

  it('a copy that falls back drops its pending patches, and its blobs go', async () => {
    const { fetch, give } = manual()
    const { take, patches, phases, apply, revoked } = rig(fetch)
    take(hello(1), ...snapshot(1, img('aaaaaaa9')))
    apply.end('closed')
    expect(phases.at(-1)).toEqual({ kind: 'picture', reason: 'closed' })
    give(1, 'aaaaaaa9')
    await settle()
    expect(patches).toEqual([])
    expect(revoked).toEqual([])
  })

  it('a picture the phone already holds is drawn as its blob: URL in the snapshot itself, and needs no patch', async () => {
    const { fetch, give } = manual()
    const { take, log, patches } = rig(fetch)
    take(hello(1), ...snapshot(1, img('abababa1')))
    give(1, 'abababa1')
    await settle()
    take(hello(2), ...snapshot(2, img('abababa1')))
    expect(log.at(-1)).toMatch(/^mount 2 /)
    expect(log.at(-1)).toContain('blob:phone/1')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(patches).toHaveLength(1)
  })
})
