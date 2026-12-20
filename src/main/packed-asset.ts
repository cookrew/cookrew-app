/**
 * A FILE THE APP SHIPS ONLY BROTLI-PACKED (the machine's own page's wasm parts,
 * scripts/console-wasm.mjs · lan): `<name>.br` on disk, served under `<name>`.
 *
 * A reader that takes brotli gets the file as it is. One that does not — every
 * browser on a plain-http LAN page, which offers only gzip and deflate — gets it
 * unpacked and gzipped, once per file: the work runs on libuv's pool, never on
 * the daemon's thread, and the gzip copy is kept (the names are content hashes,
 * so it can never go stale). Shipping the raw parts beside the packed ones was
 * 40 MB of every download.
 */
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliDecompress, gzip } from 'node:zlib'
import { negotiateEncoding } from './http-compress'

const unbrotli = promisify(brotliDecompress)
const gzipped = promisify(gzip)

/** The page has six parts; this is a ceiling, not a working set. */
const MAX_KEPT = 16

export interface PackedBody {
  body: Buffer
  encoding: 'br' | 'gzip' | null
}

export interface PackedReader {
  read(packed: string, acceptEncoding: string | string[] | undefined): Promise<PackedBody>
}

export function createPackedReader(load: (file: string) => Promise<Buffer> = (file) => readFile(file)): PackedReader {
  const kept = new Map<string, Promise<Buffer>>()

  const gzipOf = (packed: string): Promise<Buffer> => {
    const hit = kept.get(packed)
    if (hit) return hit
    const pending = load(packed)
      .then((bytes) => unbrotli(bytes))
      .then((raw) => gzipped(raw, { level: 6 }))
    // A failed read is not remembered: the next request tries again.
    pending.catch(() => kept.delete(packed))
    kept.set(packed, pending)
    while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string)
    return pending
  }

  return {
    async read(packed, acceptEncoding) {
      const encoding = negotiateEncoding(acceptEncoding)
      if (encoding === 'br') return { body: await load(packed), encoding: 'br' }
      if (encoding === 'gzip') return { body: await gzipOf(packed), encoding: 'gzip' }
      return { body: await unbrotli(await load(packed)), encoding: null }
    }
  }
}
