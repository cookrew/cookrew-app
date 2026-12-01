/**
 * THE JSON OF A SNAPSHOT OR A BATCH, AS IT CAME (shared/replica-wire.ts ·
 * ReplicaEncoding): plain is the JSON itself, at once; gzip is opened
 * (replica-inflate.ts) and comes as a promise, null when it does not open.
 *
 * A compressed snapshot's chunks are decoded from base64 as they arrive
 * (`take`), each on its own, so only the inflating waits for the last one.
 * The bytes are kept against the chunk itself: a chunk the sequence drops is
 * forgotten with it.
 */
import { REPLICA_MUTATION_MAX, REPLICA_SNAPSHOT_MAX, type ReplicaMutations, type ReplicaSnapshot } from '../../../shared/replica-wire'
import { fromBase64, inflateText } from './replica-inflate'

export type ReplicaBodyText = string | Promise<string | null>

export interface ReplicaBodies {
  /** A chunk off the line: a compressed one is decoded now, while the rest are still coming. */
  take(chunk: ReplicaSnapshot): void
  /** A whole snapshot's JSON, from its chunks in part order. */
  snapshot(chunks: readonly ReplicaSnapshot[]): ReplicaBodyText
  /** A batch's JSON. */
  batch(batch: ReplicaMutations): ReplicaBodyText
}

export function createReplicaBodies(): ReplicaBodies {
  const decoded = new WeakMap<ReplicaSnapshot, Uint8Array | null>()

  const bytesOf = (chunk: ReplicaSnapshot): Uint8Array | null => {
    if (!decoded.has(chunk)) decoded.set(chunk, fromBase64(chunk.data))
    return decoded.get(chunk) ?? null
  }

  return {
    take: (chunk) => {
      if (chunk.enc === 'gzip') bytesOf(chunk)
    },
    snapshot: (chunks) => {
      if (chunks[0]?.enc !== 'gzip') return chunks.map((chunk) => chunk.data).join('')
      const pieces = chunks.map(bytesOf)
      return pieces.every((piece): piece is Uint8Array => piece !== null) ? inflateText(pieces, REPLICA_SNAPSHOT_MAX) : Promise.resolve(null)
    },
    batch: (batch) => {
      if (batch.enc !== 'gzip') return batch.ops
      const bytes = fromBase64(batch.ops)
      return bytes === null ? Promise.resolve(null) : inflateText([bytes], REPLICA_MUTATION_MAX)
    }
  }
}
