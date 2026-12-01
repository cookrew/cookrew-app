import { gzipSync } from 'node:zlib'
import { REPLICA_MUTATION_MAX, REPLICA_SNAPSHOT_MAX, snapshotChunks, type ReplicaMutations, type ReplicaSnapshot } from '../../shared/replica-wire'

/**
 * A REPLICA'S SNAPSHOT AND BATCHES, COMPRESSED FOR A PHONE THAT ASKED
 * (shared/replica-wire.ts · ReplicaEncoding).
 *
 * The JSON is gzipped whole, base64'd, and only then cut into the wire's
 * chunks, so the 48 KB per chunk and 128 KB per batch are on what travels. What
 * gzip would not make smaller on the wire (a tiny batch: the gzip header and
 * base64 alone outweigh it) goes plain, exactly as an old Mac sends it. The
 * JSON itself is the session's (replica-session.ts): its bounds, and the text a
 * phone gets back out, byte for byte.
 */

/**
 * The gzip of `text`'s UTF-8 as base64, or null when that would be no smaller
 * than the text on the wire, or over `max` characters. The limits count
 * characters and plain JSON is held to them in characters, but a character of
 * CJK is three bytes: its gzip can be fewer bytes than the JSON and still more
 * characters than the phone takes.
 */
function packed(text: string, max: number): string | null {
  const bytes = Buffer.from(text, 'utf8')
  const out = gzipSync(bytes).toString('base64')
  return out.length < bytes.length && out.length <= max ? out : null
}

/** A snapshot's chunks for a phone that reads gzip: compressed when that is smaller, plain otherwise. */
export function packSnapshot(gen: number, json: string): ReplicaSnapshot[] {
  const text = packed(json, REPLICA_SNAPSHOT_MAX)
  return text === null ? snapshotChunks(gen, json) : snapshotChunks(gen, text, 'gzip')
}

/** A batch for a phone that reads gzip: compressed when that is smaller, the same batch otherwise. */
export function packBatch(batch: ReplicaMutations): ReplicaMutations {
  if (batch.enc !== undefined) return batch
  const text = packed(batch.ops, REPLICA_MUTATION_MAX)
  return text === null ? batch : { ...batch, ops: text, enc: 'gzip' }
}
