import { randomBytes } from 'node:crypto'

/**
 * A COMPRESSED ANSWER INSIDE A SEAL HIDES ITS LENGTH. The seal hides words from whoever carries the
 * line, not how long they are, and compressing makes a length depend on the words. So such an answer
 * carries a pad of random length, fresh for each answer: the same words twice differ in length.
 *
 * The pad is the "extra field" of the gzip header (RFC 1952, 2.3.1.1), which every reader skips, those
 * of older apps too. It stands in the header and not after the data because a browser's
 * DecompressionStream refuses anything that follows the first member.
 *
 * ITS LENGTH IS NOT SPREAD EVENLY. An even spread has edges: a length seen just outside the range of
 * one of two candidates rules that one out, and a few thousand answers settle two bytes. Here lengths
 * thin out to nothing at both ends (a raised cosine), and only the average tells, which takes about
 * 0.6 * (SEAL_PAD_SPAN / d)^2 answers for a difference of d bytes.
 */
export const SEAL_PAD_SPAN = 16 * 1024

/** A plain body under this crosses plain: the pad would cost about what compressing it saves. */
export const SEALED_COMPRESS_MIN = 16 * 1024

const HEADER = 10
const FLAGS = 3
const FEXTRA = 4
/** The extra field's own length, then one subfield: two letters of name and its length. */
const FIELD = 6

/** 0 to SEAL_PAD_SPAN - 1, the middle likely and the ends rare. About two tries each. */
export function padLength(random: (bytes: number) => Buffer = randomBytes): number {
  for (;;) {
    const bytes = random(8)
    const at = bytes.readUInt32LE(0) / 2 ** 32
    if (bytes.readUInt32LE(4) / 2 ** 32 < Math.sin(Math.PI * at) ** 2) return Math.floor(at * SEAL_PAD_SPAN)
  }
}

/**
 * `gzip` (as node:zlib makes it, with no header fields) with a pad. One new buffer: written in two,
 * the pad would cross in a frame of its own and tell its length. `gzip` itself is left as it is.
 */
export function padded(gzip: Buffer, pad = padLength()): Buffer {
  if (gzip[FLAGS] !== 0) throw new Error('A gzip header with fields of its own cannot be padded')
  const out = Buffer.alloc(gzip.length + FIELD + pad)
  gzip.copy(out, 0, 0, HEADER)
  out[FLAGS] = FEXTRA
  out.writeUInt16LE(4 + pad, HEADER)
  out.write('CR', HEADER + 2, 'latin1')
  out.writeUInt16LE(pad, HEADER + 4)
  gzip.copy(out, HEADER + FIELD + pad, HEADER)
  return out
}
