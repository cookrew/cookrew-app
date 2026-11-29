/**
 * A TAR OF REGULAR FILES (POSIX ustar, with a PAX `path` record for a long or
 * non-ASCII name). Only what a share sends: no directories (the reader makes
 * parents), no links, no owners, mtime 0. tar-read.ts reads exactly this.
 */

export const BLOCK = 512

export interface TarFile {
  readonly path: string
  /** 0o644 or 0o755. */
  readonly mode: number
  readonly data: Buffer
}

const octal = (value: number, width: number): string => value.toString(8).padStart(width - 1, '0')

/** One header block. Any type flag, so a test can write what the reader must refuse. */
export function tarHeader(name: string, size: number, mode: number, type: string): Buffer {
  const block = Buffer.alloc(BLOCK, 0)
  block.write(name, 0, 100, 'utf8')
  block.write(octal(mode, 8), 100, 8, 'ascii')
  block.write(octal(0, 8), 108, 8, 'ascii')
  block.write(octal(0, 8), 116, 8, 'ascii')
  block.write(octal(size, 12), 124, 12, 'ascii')
  block.write(octal(0, 12), 136, 12, 'ascii')
  block.fill(0x20, 148, 156)
  block.write(type, 156, 1, 'ascii')
  block.write('ustar\0', 257, 6, 'ascii')
  block.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const byte of block) sum += byte
  block.write(`${octal(sum, 7)}\0 `, 148, 8, 'ascii')
  return block
}

/** One PAX record: its length counts itself. */
export function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`
  let length = Buffer.byteLength(body) + 1
  while (Buffer.byteLength(`${length}${body}`) !== length) length += 1
  return `${length}${body}`
}

const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK, 0)

/** The blocks of one file, its PAX header first when its name needs one. */
export function tarFileBlocks(file: TarFile): Buffer[] {
  const plain = /^[\x20-\x7e]*$/.test(file.path) && Buffer.byteLength(file.path) <= 100
  const out: Buffer[] = []
  if (!plain) {
    const pax = Buffer.from(paxRecord('path', file.path), 'utf8')
    out.push(tarHeader('PaxHeader', pax.length, 0o644, 'x'), pax, padding(pax.length))
  }
  const shortName = plain ? file.path : file.path.replace(/[^\x20-\x7e]/g, '_').slice(0, 100)
  out.push(tarHeader(shortName, file.data.length, file.mode, '0'), file.data, padding(file.data.length))
  return out
}

/** The archive's end: two empty blocks. */
export const TAR_END = Buffer.alloc(BLOCK * 2, 0)

/** A whole tar in memory: for tests and small archives. */
export function packTar(files: readonly TarFile[]): Buffer {
  return Buffer.concat([...files.flatMap(tarFileBlocks), TAR_END])
}
