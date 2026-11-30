// THE WIRE BETWEEN A PAGE REPLICA'S RECORDER AND THE PHONE (shared/replica-wire.ts).
import { describe, expect, it } from 'vitest'
import {
  joinSnapshot,
  readReplicaDown,
  readReplicaUp,
  REPLICA_MUTATION_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_TILE_MAX,
  REPLICA_TILE_SIDE_MAX,
  snapshotChunks
} from '../src/shared/replica-wire'

describe('what the Mac sends', () => {
  it('takes a hello, a snapshot chunk and a change batch as they are written', () => {
    expect(readReplicaDown({ t: 'rhello', v: 1, gen: 3, title: 'Aliyun', vw: 768, vh: 1586 })).toEqual({
      t: 'rhello', v: 1, gen: 3, title: 'Aliyun', vw: 768, vh: 1586
    })
    expect(readReplicaDown({ t: 'rhello', v: 1, gen: 3, title: 'x', vw: 1, vh: 1, picture: true })).toMatchObject({ picture: true })
    expect(readReplicaDown({ t: 'rsnap', gen: 3, part: 0, parts: 2, data: '[1' })).toEqual({ t: 'rsnap', gen: 3, part: 0, parts: 2, data: '[1' })
    expect(readReplicaDown({ t: 'rmut', gen: 3, seq: 7, ops: '[]' })).toEqual({ t: 'rmut', gen: 3, seq: 7, ops: '[]' })
  })

  it('refuses a version it does not speak, a chunk out of range, and a batch over the limit', () => {
    expect(readReplicaDown({ t: 'rhello', v: 2, gen: 1, title: '', vw: 1, vh: 1 })).toBeNull()
    expect(readReplicaDown({ t: 'rsnap', gen: 1, part: 2, parts: 2, data: '' })).toBeNull()
    expect(readReplicaDown({ t: 'rmut', gen: 1, seq: 0, ops: 'x'.repeat(REPLICA_MUTATION_MAX + 1) })).toBeNull()
    expect(readReplicaDown({ t: 'rhello', gen: -1, v: 1, title: '', vw: 1, vh: 1 })).toBeNull()
    expect(readReplicaDown(null)).toBeNull()
    expect(readReplicaDown([{ t: 'rhello' }])).toBeNull()
  })

  it('splits a big snapshot into chunks each within the wire limit, and joins them back', () => {
    const data = 'x'.repeat(REPLICA_SNAPSHOT_CHUNK * 2 + 10)
    const chunks = snapshotChunks(4, data)
    expect(chunks).toHaveLength(3)
    expect(chunks.every((chunk) => chunk.data.length <= REPLICA_SNAPSHOT_CHUNK)).toBe(true)
    expect(chunks.every((chunk) => readReplicaDown(chunk) !== null)).toBe(true)
    expect(joinSnapshot(chunks, 4)).toBe(data)
  })

  it('will not join a snapshot that is missing a part or belongs to another document', () => {
    const chunks = snapshotChunks(4, 'x'.repeat(REPLICA_SNAPSHOT_CHUNK + 1))
    expect(joinSnapshot(chunks.slice(0, 1), 4)).toBeNull()
    expect(joinSnapshot(chunks, 5)).toBeNull()
    expect(joinSnapshot([], 4)).toBeNull()
  })
})

describe('what the phone sends', () => {
  it('takes a resync with the sequence it has, and a scroll', () => {
    expect(readReplicaUp({ t: 'rresync', gen: 2, have: 41 })).toEqual({ t: 'rresync', gen: 2, have: 41 })
    expect(readReplicaUp({ t: 'rscroll', gen: 2, id: 0, x: 0, y: 812.4 })).toEqual({ t: 'rscroll', gen: 2, id: 0, x: 0, y: 812 })
  })

  it('refuses a scroll that is not finite, or is absurdly far', () => {
    expect(readReplicaUp({ t: 'rscroll', gen: 1, id: 0, x: Number.NaN, y: 1 })).toBeNull()
    expect(readReplicaUp({ t: 'rscroll', gen: 1, id: 0, x: 0, y: 1e9 })).toBeNull()
    expect(readReplicaUp({ t: 'nonsense', gen: 1 })).toBeNull()
  })
})

describe('what the finger did on the phone', () => {
  it('takes a tap, a focus, a typed value, a chosen option and a named key', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 3, kind: 'tap', id: 42 })).toEqual({ t: 'rintent', gen: 1, aid: 3, kind: 'tap', id: 42 })
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 4, kind: 'focus', id: 9 })).toMatchObject({ kind: 'focus' })
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 5, kind: 'input', id: 9, value: 'mira' })).toMatchObject({ kind: 'input', value: 'mira' })
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 6, kind: 'select', id: 9, value: 'cn-hongkong' })).toMatchObject({ kind: 'select' })
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 7, kind: 'key', id: 9, value: 'Enter' })).toMatchObject({ kind: 'key', value: 'Enter' })
  })

  it('refuses a key it does not allow, a value over the limit, an unknown kind, and a missing aid', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 1, kind: 'key', id: 9, value: 'F5' })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 1, kind: 'input', id: 9, value: 'x'.repeat(5000) })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 1, kind: 'paste', id: 9, value: 'x' })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, kind: 'tap', id: 9 })).toBeNull()
  })
})

describe('a finger on a tile: fractions of the element’s box', () => {
  it('takes a tap at a point of the box, both fractions in [0, 1], edges included', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: 0.5, fy: 0.25 })).toEqual({
      t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: 0.5, fy: 0.25
    })
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: 0, fy: 1 })).toMatchObject({ fx: 0, fy: 1 })
  })

  it('refuses a tap with a fraction outside the box, not finite, or only one of the two', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: 1.01, fy: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: -0.01, fy: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: Number.NaN, fy: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: '0.5', fy: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 2, kind: 'tap', id: 9, fx: 0.5 })).toBeNull()
  })

  it('takes a drag from one point of the box to another', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 })).toEqual({
      t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5
    })
  })

  it('refuses a drag missing an end, or with any end outside the box', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.1, fy: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.1, fy: 0.5, tx: 1.5, ty: 0.5 })).toBeNull()
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 3, kind: 'drag', id: 9, fx: 0.1, fy: 0.5, tx: 0.9, ty: Infinity })).toBeNull()
  })

  it('a focus ignores fractions it has no use for', () => {
    expect(readReplicaUp({ t: 'rintent', gen: 1, aid: 4, kind: 'focus', id: 9, fx: 0.5, fy: 0.5 })).toEqual({ t: 'rintent', gen: 1, aid: 4, kind: 'focus', id: 9 })
  })
})

describe('a tile: the pixels of one element’s box', () => {
  const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='
  const tile = { t: 'rtile', gen: 2, id: 41, seq: 3, w: 300, h: 200, data: JPEG }

  it('takes a JPEG of a recorded node, its size and its count', () => {
    expect(readReplicaDown(tile)).toEqual(tile)
  })

  it('refuses one over the limit, one that is not base64, and one that is not a JPEG', () => {
    expect(readReplicaDown({ ...tile, data: `/9j/${'A'.repeat(REPLICA_TILE_MAX)}` })).toBeNull()
    expect(readReplicaDown({ ...tile, data: '/9j/<svg onload=x>' })).toBeNull()
    expect(readReplicaDown({ ...tile, data: 'iVBORw0KGgoAAAANSUhEUgAA' })).toBeNull()
    expect(readReplicaDown({ ...tile, data: '' })).toBeNull()
  })

  it('refuses a node id that is not a recorded one, an empty or absurd size, and a missing count', () => {
    expect(readReplicaDown({ ...tile, id: 0 })).toBeNull()
    expect(readReplicaDown({ ...tile, id: 1.5 })).toBeNull()
    expect(readReplicaDown({ ...tile, w: 0 })).toBeNull()
    expect(readReplicaDown({ ...tile, h: REPLICA_TILE_SIDE_MAX + 1 })).toBeNull()
    expect(readReplicaDown({ ...tile, seq: undefined })).toBeNull()
  })

  it('a base64 string within the limit fits: 512 KB of characters', () => {
    expect(REPLICA_TILE_MAX).toBe(512 * 1024)
    const body = 'A'.repeat(REPLICA_TILE_MAX - 4)
    expect(readReplicaDown({ ...tile, data: `/9j/${body}` })).not.toBeNull()
  })
})
