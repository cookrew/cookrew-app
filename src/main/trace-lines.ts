// A TRANSCRIPT'S LINES, READ A CHUNK AT A TIME (trace.ts).
//
// Split from trace.ts: the one function that turns a span of a session file
// into complete lines without ever holding the span whole. Which lines a file
// has is what a kept document's count of them stands on (kept-documents.ts),
// so this file is in the digest a document is trusted by
// (scripts/turn-parsers-digest.mjs).

import { open } from 'node:fs/promises'

const READ_CHUNK_BYTES = 256 * 1024

/**
 * Read [start, start+length) and hand over COMPLETE LINES as they arrive,
 * returning the trailing partial line as bytes.
 *
 * The window used to be materialised whole and then split: for a 90MB
 * session file that is the file as chunks, again as one concatenated Buffer,
 * again concatenated with the carry, again as one ~90MB string, and finally
 * as the split array — four copies alive at once. Measured on a 90MB file:
 * a 509MB peak becomes 307MB, and on this machine's 120MB worst case 651MB
 * becomes 362MB, for ONE cold read, several of which run while a canvas warms up. That is
 * the spike that ends in "your system has run out of application memory",
 * and it is spent before a single byte is retained.
 *
 * Chunk-at-a-time costs one 256KB buffer plus the carry, whatever the file's
 * size. The carry stays BYTES so a multibyte character never tears across a
 * chunk boundary — the property the old single toString() got for free (0x0A
 * cannot occur inside a UTF-8 multibyte sequence, so cutting at a newline
 * never cuts a character). The returned remainder is safe to RETAIN: it is a
 * fresh exact-size copy, never a subarray that would pin its 256KB parent
 * inside a long-lived cache entry. A zero-length window returns the seed
 * untouched, which is a no-op by the same no-newline-in-a-remainder invariant.
 *
 * `chunkDone` is called after the lines of each chunk were handed over, before
 * the next read is awaited: whoever takes the lines there takes them a chunk
 * at a time, with the loop turning in between. It is given the bytes those
 * lines were read from, newlines and all, to look at before it returns: they
 * are part of a buffer that is let go after.
 */
export async function readLines(
  file: string,
  start: number,
  length: number,
  seed: Buffer,
  push: (line: string) => void,
  chunkDone?: (complete: Buffer) => void
): Promise<Buffer> {
  // Nothing to read: the file is not opened for it.
  if (length <= 0) return seed
  const handle = await open(file, 'r')
  try {
    // The carry is a LIST, and only the chunk is searched. Concatenating the
    // accumulated carry per chunk is O(line²): measured, one unbroken 80MB
    // line cost 3.1GB and 10s — a worse spike than the one this function
    // exists to remove. Searching the chunk alone is sound because a carry
    // never contains 0x0A (it is by definition the bytes AFTER a newline),
    // so the last newline of carry+chunk is always the chunk's own.
    let carry: Buffer[] = seed.length > 0 ? [seed] : []
    let carryBytes = seed.length
    let position = start
    let remaining = length
    while (remaining > 0) {
      const size = Math.min(READ_CHUNK_BYTES, remaining)
      const buffer = Buffer.alloc(size)
      const { bytesRead } = await handle.read(buffer, 0, size, position)
      if (bytesRead === 0) break
      position += bytesRead
      remaining -= bytesRead
      const chunk = buffer.subarray(0, bytesRead)
      const lastNewline = chunk.lastIndexOf(0x0a)
      if (lastNewline === -1) {
        // The whole chunk is carry; holding it pins nothing extra.
        carry.push(chunk)
        carryBytes += bytesRead
        continue
      }
      const head = chunk.subarray(0, lastNewline + 1)
      const complete =
        carryBytes > 0 ? Buffer.concat([...carry, head], carryBytes + head.length) : head
      for (const line of complete.toString('utf8').split('\n')) {
        if (line.length > 0) push(line)
      }
      chunkDone?.(complete)
      // COPIED, never a subarray: a retained tail that pointed into its
      // 256KB parent would pin the whole chunk inside a cache entry.
      const tail = chunk.subarray(lastNewline + 1)
      carry = tail.length > 0 ? [Buffer.from(tail)] : []
      carryBytes = tail.length
    }
    return Buffer.concat(carry, carryBytes)
  } finally {
    await handle.close()
  }
}
