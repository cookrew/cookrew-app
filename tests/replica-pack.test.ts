// A REPLICA'S SNAPSHOT AND BATCHES, COMPRESSED FOR A PHONE THAT ASKED (main/replica/replica-pack.ts).
//
// QA 2026-12-01: a real page's snapshot was 993 KB raw and 134 KB gzipped; on a
// phone at ~150 KB/s that is 6.6 s against 0.9 s to the first paint.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { packBatch, packSnapshot } from '../src/main/replica/replica-pack'
import {
  joinSnapshot,
  readReplicaDown,
  REPLICA_MUTATION_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_SNAPSHOT_MAX,
  snapshotChunks,
  type ReplicaMutations
} from '../src/shared/replica-wire'
import { noise } from './support/noise'

const fixture = path.join(__dirname, 'fixtures', 'replica', 'report-events.json.gz')
const recorded = JSON.parse(gunzipSync(readFileSync(fixture)).toString('utf8')) as object[]

/** The JSON a phone gets back out of compressed text, byte for byte. */
const unpack = (base64: string): string => gunzipSync(Buffer.from(base64, 'base64')).toString('utf8')

describe('a snapshot', () => {
  it('the recorded report page goes compressed, in fewer chunks, and comes back byte-identical', () => {
    const json = JSON.stringify(recorded.slice(0, 2))
    const plain = snapshotChunks(1, json)
    const packed = packSnapshot(1, json)
    expect(packed.every((chunk) => chunk.enc === 'gzip')).toBe(true)
    expect(packed.length).toBeLessThan(plain.length)
    expect(packed.every((chunk) => chunk.data.length <= REPLICA_SNAPSHOT_CHUNK && readReplicaDown(chunk) !== null)).toBe(true)
    expect(unpack(joinSnapshot(packed, 1) ?? '')).toBe(json)
    const wire = packed.reduce((sum, chunk) => sum + chunk.data.length, 0)
    process.stdout.write(`replica snapshot: ${Buffer.byteLength(json)} bytes raw, ${wire} bytes gzip+base64 (${(Buffer.byteLength(json) / wire).toFixed(1)}x)\n`)
  })

  it('a snapshot bigger than one chunk even compressed is cut on the compressed text, each part within the limit', () => {
    // Text gzip cannot shrink much: random letters, so the compressed text still spans chunks.
    const json = JSON.stringify([{ type: 4, timestamp: 1, data: {} }, { type: 2, timestamp: 2, data: { noise: noise(REPLICA_SNAPSHOT_CHUNK * 3, 7) } }])
    const packed = packSnapshot(5, json)
    expect(packed.length).toBeGreaterThan(1)
    expect(packed.every((chunk) => chunk.enc === 'gzip' && chunk.gen === 5 && chunk.parts === packed.length)).toBe(true)
    expect(packed.every((chunk) => chunk.data.length <= REPLICA_SNAPSHOT_CHUNK && readReplicaDown(chunk) !== null)).toBe(true)
    expect(unpack(joinSnapshot(packed, 5) ?? '')).toBe(json)
  })

  it('keeps every character: non-Latin text and emoji come back the same', () => {
    const json = JSON.stringify([{ type: 2, timestamp: 1, data: { text: '阿里云 控制台 — 🧪 '.repeat(500) } }])
    expect(unpack(joinSnapshot(packSnapshot(2, json), 2) ?? '')).toBe(json)
  })

  it('stays plain when its compressed text would be over what a phone takes in a snapshot', () => {
    const json = JSON.stringify([{ type: 2, timestamp: 1, data: { noise: noise(3_400_000, 9, 0x4e00, 20_000) } }])
    expect(json.length).toBeLessThanOrEqual(REPLICA_SNAPSHOT_MAX)
    const packed = packSnapshot(1, json)
    expect(packed.every((chunk) => !('enc' in chunk))).toBe(true)
    expect(packed.reduce((sum, chunk) => sum + chunk.data.length, 0)).toBe(json.length)
  }, 30_000)

  it('a snapshot gzip cannot make smaller goes plain, as it always did', () => {
    const json = '[]'
    expect(packSnapshot(1, json)).toEqual(snapshotChunks(1, json))
  })
})

describe('a change batch', () => {
  const batch = (ops: string): ReplicaMutations => ({ t: 'rmut', gen: 2, seq: 9, ops })

  it('a tiny batch stays plain: gzip would make it bigger', () => {
    const tiny = batch(JSON.stringify([{ type: 3, timestamp: 5, data: { source: 3, id: 1, x: 0, y: 40 } }]))
    expect(packBatch(tiny)).toEqual(tiny)
  })

  it('a big batch goes compressed, within the limit, and comes back byte-identical', () => {
    const ops = JSON.stringify(recorded.slice(2))
    const big = batch(ops.length <= REPLICA_MUTATION_MAX ? ops : '[]')
    const packed = packBatch(big)
    expect(packed).toMatchObject({ t: 'rmut', gen: 2, seq: 9, enc: 'gzip' })
    expect(packed.ops.length).toBeLessThan(big.ops.length)
    expect(readReplicaDown(packed)).not.toBeNull()
    expect(unpack(packed.ops)).toBe(big.ops)
  })

  it('stays plain when its compressed text would be over the wire’s limit, though fewer bytes than its UTF-8', () => {
    // Random CJK: 3 UTF-8 bytes a character, which gzip shrinks to about 2 — still more base64 characters than the limit.
    const value = noise(110_000, 5, 0x4e00, 20_000)
    const cjk = batch(JSON.stringify([{ type: 3, timestamp: 1, data: { source: 0, texts: [{ id: 1, value }] } }]))
    expect(cjk.ops.length).toBeLessThanOrEqual(REPLICA_MUTATION_MAX)
    expect(gzipSync(Buffer.from(cjk.ops)).toString('base64').length).toBeGreaterThan(REPLICA_MUTATION_MAX)
    expect(packBatch(cjk)).toBe(cjk)
    expect(readReplicaDown(packBatch(cjk))).not.toBeNull()
  })

  it('a batch already compressed is left as it is', () => {
    const packed = packBatch(batch(JSON.stringify(Array.from({ length: 200 }, (_, n) => ({ type: 3, timestamp: n, data: { source: 0, texts: [] } })))))
    expect(packed.enc).toBe('gzip')
    expect(packBatch(packed)).toBe(packed)
  })
})
