// A COMPRESSED SNAPSHOT AND COMPRESSED BATCHES ON THE PHONE (replica/replica-apply.ts, replica-inflate.ts).
//
// A phone that asked for gzip gets `enc: 'gzip'` snapshots and batches, the
// base64 of the gzip bytes; it still gets small batches plain. Each is opened
// before it is drawn, in the order it came: a plain batch behind a compressed
// one waits for it. What does not open is a broken copy, back to the picture.
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { snapshotChunks, type ReplicaHello, type ReplicaUp } from '../src/shared/replica-wire'
import { packSnapshot } from '../src/main/replica/replica-pack'
import { createReplicaApply, type RecordedEvent, type ReplicaPhase } from '../src/renderer/src/replica/replica-apply'
import type { ReplicaResourceLoader } from '../src/renderer/src/replica/replica-resources'
import { noise } from './support/noise'

const META: RecordedEvent = { type: 4, timestamp: 1000, data: { href: 'x', width: 390, height: 844 } }
const FULL = { type: 2, timestamp: 1001, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { left: 0, top: 0 } } } as const satisfies RecordedEvent
const op = (n: number): RecordedEvent => ({ type: 3, timestamp: 2000 + n, data: { source: 3, id: 1, x: 0, y: n * 100 } })
const yOf = (event: RecordedEvent): number | undefined => (event.data as { y?: number } | undefined)?.y

const b64gz = (text: string): string => gzipSync(Buffer.from(text, 'utf8')).toString('base64')
const hello = (gen: number): object => ({ t: 'rhello', v: 1, gen, title: 'Page', vw: 390, vh: 844 })
const gzSnapshot = (gen: number, events: object[] = [META, FULL]): object[] => snapshotChunks(gen, b64gz(JSON.stringify(events)), 'gzip')
const plainSnapshot = (gen: number, events: object[] = [META, FULL]): object[] => snapshotChunks(gen, JSON.stringify(events))
const gzMut = (gen: number, seq: number, ops: object[] = [op(seq)]): object => ({ t: 'rmut', gen, seq, ops: b64gz(JSON.stringify(ops)), enc: 'gzip' })
const mut = (gen: number, seq: number, ops: object[] = [op(seq)]): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify(ops) })

/**
 * Inflating is the platform's DecompressionStream, on zlib's own threads: how long it takes is the
 * machine's, never a count of turns (two misses on a loaded Windows runner). Each inflater the copy
 * opens is counted while it runs, and `opened` waits (to a deadline) until none is: what a finished
 * one resolved to is drawn in the microtasks after it, so before the next timer.
 */
let running = { inflaters: 0 }

function countedInflater(Real: typeof DecompressionStream, count: { inflaters: number }) {
  return class CountedInflater {
    readonly writable: DecompressionStream['writable']
    readonly readable: ReadableStream<Uint8Array>
    constructor(format: CompressionFormat) {
      const inner = new Real(format)
      const out = inner.readable.getReader()
      let live = true
      const over = (): void => {
        if (live) count.inflaters -= 1
        live = false
      }
      count.inflaters += 1
      this.writable = inner.writable
      this.readable = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await out.read()
            if (!done) return controller.enqueue(value)
            over()
            controller.close()
          } catch (error) {
            over()
            controller.error(error)
          }
        },
        cancel: (reason) => {
          over()
          return out.cancel(reason)
        }
      })
    }
  }
}

beforeEach(() => {
  running = { inflaters: 0 }
  vi.stubGlobal('DecompressionStream', countedInflater(DecompressionStream, running))
})

const opened = async (): Promise<void> => {
  const deadline = Date.now() + 3_000
  do await new Promise((done) => setTimeout(done, 5))
  while (running.inflaters > 0 && Date.now() < deadline)
}

function rig(resources?: ReplicaResourceLoader) {
  const log: string[] = []
  const surface = {
    mount: (hi: ReplicaHello, events: readonly RecordedEvent[]) => void log.push(`mount gen=${hi.gen} types=${events.map((event) => event.type).join(',')}`),
    apply: (events: readonly RecordedEvent[]) => void log.push(`apply ${events.map(yOf).join(',')}`),
    close: () => void log.push('close')
  }
  const sent: ReplicaUp[] = []
  const phases: ReplicaPhase[] = []
  const apply = createReplicaApply({ surface, send: (msg) => sent.push(msg), onPhase: (phase) => phases.push(phase), ...(resources ? { resources } : {}) })
  return { log, sent, phases, apply, take: (...messages: object[]) => messages.forEach((message) => apply.take(message)) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a compressed snapshot', () => {
  it('is opened once every chunk is in, mounted, and the copy is native', async () => {
    const r = rig()
    r.take(hello(1), ...gzSnapshot(1))
    expect(r.apply.phase()).toEqual({ kind: 'loading' })
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2'])
    expect(r.apply.phase()).toEqual({ kind: 'native', gen: 1, vw: 390, vh: 844, title: 'Page' })
  })

  it('spanning several chunks, taken out of order and with a repeat, as the Mac packs it', async () => {
    const chunks = packSnapshot(1, JSON.stringify([META, { ...FULL, pad: noise(150_000, 3) }]))
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((chunk) => chunk.enc === 'gzip')).toBe(true)
    const r = rig()
    r.take(hello(1), ...[...chunks].reverse(), chunks[0] as object)
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2'])
  })

  it('that does not open (corrupt) is a broken copy: back to the picture', async () => {
    const good = Buffer.from(b64gz(JSON.stringify([META, FULL])), 'base64')
    const bad = Buffer.from(good)
    bad[bad.length - 6] = (bad[bad.length - 6] ?? 0) ^ 0xff
    const r = rig()
    r.take(hello(1), ...snapshotChunks(1, bad.toString('base64'), 'gzip'))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
    expect(r.log).toEqual(['close'])
  })

  it('that opens to something that is not a recording is broken too', async () => {
    const r = rig()
    r.take(hello(1), ...snapshotChunks(1, b64gz('{"t":1}'), 'gzip'))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
  })

  it('on a browser with no DecompressionStream it is broken, never stuck', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    const r = rig()
    r.take(hello(1), ...gzSnapshot(1))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
  })

  it('a snapshot whose chunks change encoding starts over from the new ones, never splicing the two', async () => {
    const big = [META, { ...FULL, pad: noise(70_000, 11) }]
    const gz = gzSnapshot(1, big)
    const plain = plainSnapshot(1, big)
    // The same count of parts both ways: only the encoding tells them apart.
    expect([plain.length, gz.length]).toEqual([2, 2])
    const r = rig()
    r.take(hello(1), plain[0] as object, gz[1] as object, gz[0] as object)
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2'])
    r.take(plain[1] as object)
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2'])
  })

  it('its refs are asked for after it is opened: the loader sees the refs the JSON names, not the compressed text', async () => {
    const asked: [number, string[]][] = []
    const resources: ReplicaResourceLoader = {
      urlOf: () => null,
      want: (gen, refs) => {
        asked.push([gen, [...refs]])
        return new Set()
      },
      listen: () => () => undefined,
      mounted: () => undefined,
      close: () => undefined
    }
    const withPicture = { ...FULL, data: { ...FULL.data, node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'img', attributes: { src: 'cookrewref:0000abcd' }, childNodes: [] }] } } }
    const r = rig(resources)
    r.take(hello(1), ...gzSnapshot(1, [META, withPicture]), gzMut(1, 1))
    await opened()
    expect(asked).toEqual([[1, ['0000abcd']]])
    // Drawing keeps the order they came in.
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100'])
  })
})

describe('compressed batches', () => {
  it('are applied in seq order, with plain ones between them waiting their turn', async () => {
    const r = rig()
    r.take(hello(1), ...gzSnapshot(1), gzMut(1, 1), mut(1, 2), gzMut(1, 3), mut(1, 4))
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200', 'apply 300', 'apply 400'])
    expect(r.sent).toEqual([])
  })

  it('on a plain snapshot too: the Mac compresses what gzip makes smaller, batch by batch', async () => {
    const r = rig()
    r.take(hello(1), ...plainSnapshot(1), mut(1, 1), gzMut(1, 2))
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100'])
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200'])
  })

  it('a corrupt one is broken, and nothing behind it is drawn', async () => {
    const r = rig()
    r.take(hello(1), ...plainSnapshot(1), { t: 'rmut', gen: 1, seq: 1, ops: `H4sI${'A'.repeat(60)}`, enc: 'gzip' }, mut(1, 2))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'close'])
  })

  it('one that opens to a full snapshot is not a change: broken', async () => {
    const r = rig()
    r.take(hello(1), ...plainSnapshot(1), gzMut(1, 1, [FULL]))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
  })

  it('one that inflates past a batch’s limit is broken', async () => {
    const r = rig()
    const huge = [{ ...op(1), data: { source: 0, texts: [{ id: 1, value: 'x'.repeat(200_000) }] } }]
    r.take(hello(1), ...plainSnapshot(1), gzMut(1, 1, huge))
    await opened()
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
  })

  it('a gap is a gap whatever the encoding: rresync, after what was opened before it', async () => {
    const r = rig()
    r.take(hello(1), ...gzSnapshot(1), gzMut(1, 1), gzMut(1, 3))
    await opened()
    expect(r.sent).toEqual([{ t: 'rresync', gen: 1, have: 1 }])
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100'])
  })

  it('a batch still opening when the next gen arrives is never drawn on it', async () => {
    const r = rig()
    r.take(hello(1), ...plainSnapshot(1), gzMut(1, 1), hello(2), ...plainSnapshot(2), mut(2, 1))
    await opened()
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'mount gen=2 types=4,2', 'apply 100'])
  })
})

describe('an old Mac (plain only) to a phone that asked for gzip', () => {
  it('draws exactly as before, at once', () => {
    const r = rig()
    r.take(hello(1), ...plainSnapshot(1), mut(1, 1), mut(1, 2))
    expect(r.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200'])
    expect(r.apply.phase().kind).toBe('native')
  })
})
