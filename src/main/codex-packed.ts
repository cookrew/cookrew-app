import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, lstatSync } from 'node:fs'
import { mkdir, open as openFile, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as zlib from 'node:zlib'
import { validCodexSessionRef } from './codex-bind'

/**
 * A ROLLOUT CODEX HAS PACKED IS READ FROM A COPY.
 *
 * Codex packs a rollout nothing was written to for about twelve days: `rollout-….jsonl` becomes
 * `rollout-….jsonl.zst` beside where it stood, and a resume unpacks it again in place. A card goes on
 * naming the `.jsonl`, so its conversation opened empty until the agent was woken (2026-12-27: 8 of the
 * 9 cards with a kept rollout on one Mac).
 *
 * The readers read a plain file, some of it from its end. So when a person opens the conversation the
 * packed file is unpacked once into a folder of Cookrew's own, and that copy is read in its place: the
 * same bytes, so every offset the stream kept stays true. Codex's folder is only ever read.
 *
 * WHICH FILE: only the kept path's own packed form, and only for a path the read site's check lets
 * through (codex-bind.ts · validCodexSessionRef). The copy stands under a digest of that path and of the
 * packed file's size and time, so one made from an older packed file is never read.
 *
 * WHEN: `unpack` is asked by what a person's opening asks (stream-routes.ts, stream-ipc.ts). `standIn`,
 * which every read asks, never makes a copy.
 */

/** The most a copy may hold: the largest rollout seen unpacked was 211 MB. */
export const UNPACKED_MAX_BYTES = 512 * 1024 * 1024
/** How many copies are kept, the last asked for first, and for how long after they were. */
export const COPIES_KEPT = 6
export const COPY_KEPT_MS = 24 * 60 * 60 * 1000
/** How many refusals are remembered, so that a file which cannot be read is not unpacked at every ask. */
const REFUSALS_KEPT = 64

const ROLLOUT_NAME = /^rollout-[A-Za-z0-9_.-]{1,200}\.jsonl$/
const COPY_NAME = /^[0-9a-f]{32}(?:\.part)?$/

/** Said to the person who opened the conversation; it holds no path. */
export class PackedRolloutError extends Error {
  override name = 'PackedRolloutError'
}

export interface PackedRollouts {
  /** The copy that stands for this rollout now, or null. Never makes one. */
  standIn(file: string): string | null
  /** Makes the copy, when the rollout is packed and none stands. Throws a PackedRolloutError in words. */
  unpack(file: string): Promise<void>
}

export interface PackedRolloutsOptions {
  /** Cookrew's own folder for the copies. */
  dir: string
  sessionsDir?: string
  maxBytes?: number
  now?: () => number
  /** zstd as this Node has it; undefined where it has none, and then nothing is unpacked. */
  decompressor?: (() => NodeJS.ReadWriteStream) | undefined
}

interface Packed {
  plain: string
  file: string
  size: number
  mtimeMs: number
  folder: string
  copy: string
}

const nodeZstd = typeof zlib.createZstdDecompress === 'function' ? () => zlib.createZstdDecompress() : undefined

export function createPackedRollouts(options: PackedRolloutsOptions): PackedRollouts {
  const maxBytes = options.maxBytes ?? UNPACKED_MAX_BYTES
  const now = options.now ?? Date.now
  const decompressor = 'decompressor' in options ? options.decompressor : nodeZstd
  const making = new Map<string, Promise<void>>()
  const refused = new Map<string, string>()
  let line: Promise<void> = Promise.resolve()

  const packedOf = (ref: string): Packed | null => {
    const plain = validCodexSessionRef(ref, options.sessionsDir)
    if (plain === null || !ROLLOUT_NAME.test(path.basename(plain))) return null
    const file = `${plain}.zst`
    try {
      const info = lstatSync(file) // not through a link: what it names was never checked
      if (!info.isFile()) return null
      const key = createHash('sha256').update(`${file}\0${info.size}\0${info.mtimeMs}`).digest('hex').slice(0, 32)
      const folder = path.join(options.dir, key)
      return { plain, file, size: info.size, mtimeMs: info.mtimeMs, folder, copy: path.join(folder, path.basename(plain)) }
    } catch {
      return null
    }
  }

  const make = async (packed: Packed, open: () => NodeJS.ReadWriteStream): Promise<void> => {
    const part = `${packed.folder}.part`
    let bytes = 0
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length
        if (bytes > maxBytes) done(new PackedRolloutError(tooLarge(maxBytes)))
        else done(null, chunk)
      }
    })
    try {
      if (!(await isOneFrame(packed.file))) throw new PackedRolloutError(UNREADABLE)
      await rm(part, { recursive: true, force: true })
      await mkdir(part, { recursive: true, mode: 0o700 })
      await pipeline(
        createReadStream(packed.file),
        open(),
        bounded,
        createWriteStream(path.join(part, path.basename(packed.copy)), { flags: 'wx', mode: 0o600 })
      )
      await rm(packed.folder, { recursive: true, force: true })
      await rename(part, packed.folder)
    } catch (error) {
      await rm(part, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  /** The copies past the newest few, and those nobody asked for in a day. `keep` stays. */
  const tidy = async (keep: string): Promise<void> => {
    const names = (await readdir(options.dir)).filter((name) => COPY_NAME.test(name))
    const copies: { folder: string; at: number }[] = []
    for (const name of names) {
      const folder = path.join(options.dir, name)
      if (folder === keep) continue
      if (name.endsWith('.part')) {
        await rm(folder, { recursive: true, force: true }) // one is made at a time, so this one was cut short
        continue
      }
      const info = await stat(folder).catch(() => null)
      if (info !== null) copies.push({ folder, at: info.mtimeMs })
    }
    copies.sort((a, b) => b.at - a.at)
    for (const [at, copy] of copies.entries()) {
      if (at < COPIES_KEPT - 1 && now() - copy.at < COPY_KEPT_MS) continue
      await rm(copy.folder, { recursive: true, force: true })
    }
  }

  const unpackNow = async (packed: Packed, open: () => NodeJS.ReadWriteStream): Promise<void> => {
    try {
      await make(packed, open)
    } catch (error) {
      const words = refusalOf(error)
      if (words === null) {
        console.error('A packed rollout was not unpacked:', codeOf(error))
        throw new PackedRolloutError('Codex has packed this conversation, and it could not be unpacked just now.')
      }
      refused.set(packed.folder, words)
      while (refused.size > REFUSALS_KEPT) refused.delete(refused.keys().next().value as string)
      throw new PackedRolloutError(words)
    }
    await tidy(packed.folder).catch((error: unknown) => console.error('Unpacked rollouts were not tidied:', codeOf(error)))
  }

  return {
    standIn(file) {
      const packed = packedOf(file)
      return packed !== null && existsSync(packed.copy) ? packed.copy : null
    },
    async unpack(file) {
      const packed = packedOf(file)
      if (packed === null || decompressor === undefined) return
      if (existsSync(packed.plain)) return // a resume has unpacked it in place
      const words = refused.get(packed.folder)
      if (words !== undefined) throw new PackedRolloutError(words)
      if (existsSync(packed.copy)) {
        const at = new Date(now())
        await utimes(packed.folder, at, at).catch(() => undefined) // asked for now: the tidying reads this
        return
      }
      const under = making.get(packed.folder)
      if (under !== undefined) return under
      // One at a time: each is a file's worth of disk and a thread of the pool.
      const made = line.then(() => unpackNow(packed, decompressor))
      line = made.catch(() => undefined)
      making.set(packed.folder, made)
      try {
        await made
      } finally {
        making.delete(packed.folder)
      }
    }
  }
}

const tooLarge = (max: number): string =>
  `Codex has packed this conversation, and unpacked it is over ${Math.round(max / (1024 * 1024))} MB, more than is read here. Wake the agent to go on with it.`

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'unknown'
}

/** What is wrong with the file itself, in words; null for a disk's or a moment's fault, which may pass. */
function refusalOf(error: unknown): string | null {
  if (error instanceof PackedRolloutError) return error.message
  const code = codeOf(error)
  return code.startsWith('ZSTD_') || code === 'Z_BUF_ERROR' || code === 'ERR_ZLIB_INITIALIZATION_FAILED'
    ? UNREADABLE
    : null
}

const UNREADABLE = 'Codex has packed this conversation, and the packed file cannot be read. Wake the agent to go on with it.'

/**
 * Whether the file is one zstd frame from its first byte to its last (RFC 8878, 3.1.1), as all of Codex's
 * are. The decoder of Node 22 and 24 does not say: it takes a file that was cut for a whole one, and of
 * two frames gives the first. Only the lengths are read, not the words.
 */
async function isOneFrame(file: string): Promise<boolean> {
  const handle = await openFile(file, 'r')
  try {
    const { size } = await handle.stat()
    const read = async (at: number, length: number): Promise<Buffer> => {
      const bytes = Buffer.alloc(length)
      return bytes.subarray(0, (await handle.read(bytes, 0, length, at)).bytesRead)
    }
    const head = await read(0, 5)
    if (head.length < 5 || head.readUInt32LE(0) !== 0xfd2fb528) return false
    const flags = head[4]
    const single = (flags & 0x20) !== 0
    const contentSize = [single ? 1 : 0, 2, 4, 8][flags >> 6]
    let at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][flags & 3] + contentSize
    for (;;) {
      const block = await read(at, 3)
      if (block.length < 3) return false
      const header = block.readUIntLE(0, 3)
      const type = (header >> 1) & 3
      if (type === 3) return false
      at += 3 + (type === 1 ? 1 : header >> 3) // a block of one repeated byte holds that byte alone
      if ((header & 1) === 1) return at + ((flags & 0x04) !== 0 ? 4 : 0) === size
    }
  } finally {
    await handle.close()
  }
}
