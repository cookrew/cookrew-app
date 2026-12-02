// WHAT THE LINE SAYS BEFORE THE COPY CAN BE DRAWN (replica/replica-early-buffer.ts).
//
// QA 2026-12-01, load time: the replica line opens while rrweb's chunk is still
// loading, so the Mac's hello and snapshot are already here when the code is.
//
// Reviews 2026-12-02:
//   - a snapshot the wire accepts is held whole, never cut and sent again;
//   - the hold is measured in what it keeps (messages already read by the wire's
//     own reader, a chunk's data, a batch's ops), not in the text they came as:
//     a plain chunk is JSON inside a JSON string, twice its payload as text, so
//     the worst case is 9 MiB held, not 18;
//   - past the bound nothing partial is kept: the hold lets go of everything,
//     holds nothing more, and says it overflowed (the run then asks the Mac for
//     the gen again, once, or is the picture).
import { describe, expect, it } from 'vitest'
import {
  REPLICA_QUEUE_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_SNAPSHOT_MAX,
  readReplicaDown,
  snapshotChunks,
  type ReplicaDown
} from '../src/shared/replica-wire'
import { EARLY_ENVELOPE_COST, EARLY_MESSAGES_MAX, EARLY_PAYLOAD_MAX, createEarlyBuffer, earlyCost } from '../src/renderer/src/replica/replica-early-buffer'

/** A message as it travels, read back the way the run reads it. */
const travelled = (message: object): { text: string; read: ReplicaDown } => {
  const text = JSON.stringify(message)
  const read = readReplicaDown(JSON.parse(text))
  if (read === null) throw new Error('not a replica message')
  return { text, read }
}
const hello = (gen: number): ReplicaDown => travelled({ t: 'rhello', v: 1, gen, title: 'p', vw: 390, vh: 700 }).read
const mut = (gen: number, seq: number, ops = '[]'): ReplicaDown => travelled({ t: 'rmut', gen, seq, ops }).read

describe('the early buffer’s bounds', () => {
  it('hold a hello, every chunk of the biggest snapshot and every batch a phone may be behind, in count', () => {
    const parts = Math.ceil(REPLICA_SNAPSHOT_MAX / REPLICA_SNAPSHOT_CHUNK)
    expect(EARLY_MESSAGES_MAX).toBeGreaterThan(1 + parts + REPLICA_QUEUE_MAX)
    expect(EARLY_MESSAGES_MAX).toBe(700)
  })

  it('hold the biggest snapshot’s payload and its envelopes, with headroom: 9 MiB, half of what its text would be', () => {
    const parts = Math.ceil(REPLICA_SNAPSHOT_MAX / REPLICA_SNAPSHOT_CHUNK)
    expect(EARLY_PAYLOAD_MAX).toBeGreaterThan(REPLICA_SNAPSHOT_MAX + (parts + 1) * EARLY_ENVELOPE_COST)
    expect(EARLY_PAYLOAD_MAX).toBe(9 * 1024 * 1024)
  })

  it('a message costs its payload and its envelope', () => {
    expect(earlyCost(hello(1))).toBe(EARLY_ENVELOPE_COST + 1)
    expect(earlyCost(mut(1, 1, '[1,2]'))).toBe(EARLY_ENVELOPE_COST + 5)
  })

  it('a whole snapshot at the wire’s limit, all quotes (the worst plain escaping), is held whole with its hello', () => {
    const chunks = snapshotChunks(1, '"'.repeat(REPLICA_SNAPSHOT_MAX)).map(travelled)
    const text = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0)
    const buffer = createEarlyBuffer()
    buffer.push(hello(1))
    for (const chunk of chunks) buffer.push(chunk.read)
    const held = buffer.take()
    expect(held.overflowed).toBe(false)
    expect(held.messages).toHaveLength(chunks.length + 1)
    // As text it travelled as more than twice the hold's own bound would have allowed for its payload.
    expect(text).toBeGreaterThan(2 * REPLICA_SNAPSHOT_MAX)
    expect(held.messages.reduce((sum, one) => sum + earlyCost(one), 0)).toBeLessThanOrEqual(EARLY_PAYLOAD_MAX)
  })
})

describe('the early buffer', () => {
  it('gives back what came, in the order it came, and is empty after', () => {
    const buffer = createEarlyBuffer()
    const sent = [hello(1), mut(1, 1), mut(1, 2)]
    for (const one of sent) buffer.push(one)
    expect(buffer.take()).toEqual({ messages: sent, overflowed: false })
    expect(buffer.take()).toEqual({ messages: [], overflowed: false })
  })

  it('past the message bound it keeps nothing, holds nothing more, and says it overflowed', () => {
    const buffer = createEarlyBuffer({ messages: 3 })
    for (const one of [hello(1), mut(1, 1), mut(1, 2), mut(1, 3), hello(2)]) buffer.push(one)
    expect(buffer.take()).toEqual({ messages: [], overflowed: true })
  })

  it('past the payload bound the same: no part of a snapshot is kept', () => {
    const buffer = createEarlyBuffer({ payload: EARLY_ENVELOPE_COST * 3 })
    buffer.push(hello(1))
    buffer.push(mut(1, 1, 'x'.repeat(EARLY_ENVELOPE_COST * 2)))
    buffer.push(mut(1, 2))
    expect(buffer.take()).toEqual({ messages: [], overflowed: true })
  })

  it('a single message bigger than the whole bound overflows it', () => {
    const buffer = createEarlyBuffer({ payload: 10 })
    buffer.push(mut(1, 1, 'x'.repeat(11)))
    expect(buffer.take()).toEqual({ messages: [], overflowed: true })
  })

  it('clear lets go of everything, the overflow included', () => {
    const buffer = createEarlyBuffer({ messages: 1 })
    buffer.push(hello(1))
    buffer.push(hello(2))
    buffer.clear()
    buffer.push(hello(3))
    expect(buffer.take()).toEqual({ messages: [hello(3)], overflowed: false })
  })
})
