import { constants, crc32, deflateRawSync } from 'node:zlib'

/**
 * A GZIP STREAM MADE AN EVENT AT A TIME, FOR THE LIVE VIEW INSIDE A SEAL (mobile-http.ts · streamFlush).
 *
 * Its pictures are packed, which takes base64's third back. Its other events hold words: what somebody copied on
 * the page, why a machine cannot be seen. Compressed, their length would tell of the words to whoever carries the
 * line, so they are STORED: as long as they are, and ten bytes. One zlib stream cannot do both in the order the
 * events come (its level changes on another thread, beside the writes), so each event is a piece of its own here.
 *
 * Each piece ends where a flush does, on a byte, with the empty block that has a reader hand on all it holds: no
 * event waits for the next, and none leans on one before it. A picture is packed by its letters alone (Huffman),
 * which is all base64 has to give: the same size as with a search for repeats, in a tenth of a millisecond for a
 * chunk of 12 KB (Node 24.19).
 */
export interface EventGzip {
  /** What the stream begins with. */
  readonly head: Buffer
  stored(text: string): Buffer
  picture(text: string): Buffer
  /** What the stream ends with: a gzip without it is a cut one. */
  end(): Buffer
}

const HEAD = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff])
const BLOCK_MAX = 0xffff
const FLUSHED = storedBlock(Buffer.alloc(0), false)

function storedBlock(bytes: Buffer, last: boolean): Buffer {
  const block = Buffer.allocUnsafe(5 + bytes.length)
  block[0] = last ? 1 : 0
  block.writeUInt16LE(bytes.length, 1)
  block.writeUInt16LE(bytes.length ^ BLOCK_MAX, 3)
  bytes.copy(block, 5)
  return block
}

export function createEventGzip(): EventGzip {
  let crc = 0
  let size = 0
  const counted = (text: string): Buffer => {
    const bytes = Buffer.from(text)
    crc = crc32(bytes, crc)
    size = (size + bytes.length) % 2 ** 32
    return bytes
  }
  return {
    head: HEAD,
    stored(text) {
      const bytes = counted(text)
      const blocks: Buffer[] = []
      for (let at = 0; at < bytes.length; at += BLOCK_MAX) blocks.push(storedBlock(bytes.subarray(at, at + BLOCK_MAX), false))
      return Buffer.concat([...blocks, FLUSHED])
    },
    picture: (text) => deflateRawSync(counted(text), { strategy: constants.Z_HUFFMAN_ONLY, finishFlush: constants.Z_SYNC_FLUSH }),
    end() {
      const sums = Buffer.alloc(8)
      sums.writeUInt32LE(crc, 0)
      sums.writeUInt32LE(size, 4)
      return Buffer.concat([storedBlock(Buffer.alloc(0), true), sums])
    }
  }
}
