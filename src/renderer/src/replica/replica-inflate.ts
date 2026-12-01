/**
 * OPENING A COMPRESSED SNAPSHOT OR BATCH ON THE PHONE (shared/replica-wire.ts ·
 * ReplicaEncoding): base64 to bytes a chunk at a time, then the browser's own
 * DecompressionStream over all of them, read as UTF-8.
 *
 * Every failure is null, never a throw: a body that does not open is a broken
 * copy (replica-apply.ts), back to the picture. What comes out is bounded as
 * it streams, so a small body that inflates to gigabytes is stopped at the
 * limit instead of filling the phone's memory: the JSON is held to `maxChars`
 * characters as plain text is, which is at most three UTF-8 bytes each.
 */

const UTF8_MAX_BYTES_PER_CHAR = 3

/** Can this browser open gzip? A phone that cannot never asks the Mac for it. */
export const canInflate = (): boolean => typeof DecompressionStream !== 'undefined'

/** One base64 text as bytes; null when it is not base64. */
export function fromBase64(text: string): Uint8Array | null {
  let binary: string
  try {
    binary = atob(text)
  } catch {
    return null
  }
  const bytes = new Uint8Array(binary.length)
  for (let n = 0; n < binary.length; n += 1) bytes[n] = binary.charCodeAt(n)
  return bytes
}

/** Every byte the stream gives, or null past `maxBytes` (the rest is not read). */
async function readBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = stream.getReader()
  const pieces: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    pieces.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.byteLength
  }
  return out
}

/**
 * The text a gzip member (in `pieces`, cut anywhere) holds; null for a corrupt,
 * truncated or trailing-junk body, one past `maxChars`, text that is not UTF-8,
 * or a browser with no DecompressionStream.
 */
export async function inflateText(pieces: readonly Uint8Array[], maxChars: number): Promise<string | null> {
  if (!canInflate() || pieces.length === 0) return null
  try {
    const source = new Blob(pieces.map((piece) => piece as BlobPart)).stream()
    const stream = source.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
    const bytes = await readBounded(stream, maxChars * UTF8_MAX_BYTES_PER_CHAR)
    if (bytes === null) return null
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.length <= maxChars ? text : null
  } catch {
    return null
  }
}
