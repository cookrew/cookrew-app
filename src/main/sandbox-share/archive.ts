import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { SHARE_ARCHIVE_MAX, SHARE_FILES_MAX, SHARE_UNPACKED_MAX } from '../../shared/sandbox-share'
import { git, nulList } from './git'
import { safeRelativePath } from './safe-path'
import { TAR_END, tarFileBlocks } from './tar-write'
import { NOT_GIT, repoPlace, workingTree } from './work-tree'

/**
 * WHAT GOES INTO A SANDBOX (2026-11-29): the workspace folder's TRACKED files
 * (`git ls-files`), as they are on disk now, so an uncommitted edit goes too;
 * never an untracked or ignored file, so `.env` and its kind stay home. A
 * symbolic link is left out (the sandbox takes none), and so is a file reached
 * through a folder that leads outside the workspace. Tar, gzipped, refused
 * above SHARE_ARCHIVE_MAX with a sentence.
 */

export interface ShareArchive {
  readonly bytes: Buffer
  readonly files: number
  /** Tracked paths left out: links, and anything that leads outside. */
  readonly skipped: readonly string[]
  /** The working tree's hash at this moment (work-tree.ts): what a later apply compares with. */
  readonly baseTree: string
  readonly prefix: string
}

export type ArchiveResult = { readonly ok: true; readonly archive: ShareArchive } | { readonly ok: false; readonly why: string }

export interface ArchiveLimits {
  readonly compressed: number
  readonly unpacked: number
  readonly files: number
}

export const ARCHIVE_LIMITS: ArchiveLimits = { compressed: SHARE_ARCHIVE_MAX, unpacked: SHARE_UNPACKED_MAX, files: SHARE_FILES_MAX }

const mb = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`

interface Picked {
  readonly path: string
  readonly mode: number
}

/** The tracked files to send, and those left out. */
async function pickFiles(dir: string, names: readonly string[]): Promise<{ files: Picked[]; skipped: string[]; bytes: number }> {
  const root = await realpath(dir)
  const parents = new Map<string, boolean>()
  const inside = async (parent: string): Promise<boolean> => {
    const known = parents.get(parent)
    if (known !== undefined) return known
    const real = await realpath(parent).catch(() => null)
    const ok = real !== null && (real === root || real.startsWith(`${root}${path.sep}`))
    parents.set(parent, ok)
    return ok
  }
  const files: Picked[] = []
  const skipped: string[] = []
  let bytes = 0
  for (const name of names) {
    const safe = safeRelativePath(name)
    const full = path.join(dir, name)
    const stat = safe === null ? null : await lstat(full).catch(() => null)
    // Gone from disk (deleted, not yet committed) or a submodule's folder: nothing to send.
    if (stat === null || stat.isDirectory()) continue
    if (!stat.isFile() || !(await inside(path.dirname(full)))) {
      skipped.push(name)
      continue
    }
    files.push({ path: safe as string, mode: stat.mode & 0o111 ? 0o755 : 0o644 })
    bytes += stat.size
  }
  return { files, skipped, bytes }
}

class TooBig extends Error {}

async function* tarStream(dir: string, files: readonly Picked[]): AsyncGenerator<Buffer> {
  for (const file of files) {
    const data = await readFile(path.join(dir, file.path))
    yield* tarFileBlocks({ path: file.path, mode: file.mode, data })
  }
  yield TAR_END
}

/** The tar, gzipped as it is made; null once it passes `cap`. */
async function gzipCapped(source: AsyncIterable<Buffer>, cap: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done): void {
      size += chunk.length
      if (size > cap) return done(new TooBig())
      chunks.push(chunk)
      done()
    }
  })
  try {
    await pipeline(Readable.from(source, { objectMode: false }), createGzip({ level: 6 }), sink)
  } catch (error) {
    if (error instanceof TooBig) return null
    throw error
  }
  return Buffer.concat(chunks)
}

export async function buildShareArchive(dir: string, limits: ArchiveLimits = ARCHIVE_LIMITS): Promise<ArchiveResult> {
  const place = await repoPlace(dir)
  if (place === null) return { ok: false, why: NOT_GIT }
  const listed = await git({ cwd: dir, args: ['ls-files', '-z'] })
  if (listed.code !== 0) return { ok: false, why: NOT_GIT }
  const names = [...new Set(nulList(listed.stdout))]
  const { files, skipped, bytes } = await pickFiles(dir, names)
  if (files.length === 0) return { ok: false, why: 'This folder has no tracked files to share. Add them in git first (git add), then share again.' }
  if (files.length > limits.files) return { ok: false, why: `This folder tracks ${files.length} files; a share takes at most ${limits.files}.` }
  if (bytes > limits.unpacked) return { ok: false, why: `This folder’s tracked files come to ${mb(bytes)}; a share takes at most ${mb(limits.unpacked)}.` }
  let packed: Buffer | null
  try {
    packed = await gzipCapped(tarStream(dir, files), limits.compressed)
  } catch (error) {
    console.error('[cookrew] share: the workspace could not be packed:', error instanceof Error ? error.message : 'unknown')
    return { ok: false, why: 'A file changed or went away while the workspace was packed. Try again.' }
  }
  if (packed === null) return { ok: false, why: `This workspace’s tracked files come to more than ${mb(limits.compressed)} compressed, more than a share carries. Remove large files from git, or share a smaller folder.` }
  const baseTree = await workingTree(dir, place)
  if (baseTree === null) return { ok: false, why: 'Git could not read this folder’s files just now (is a merge unfinished?). Try again.' }
  return { ok: true, archive: { bytes: packed, files: files.length, skipped, baseTree, prefix: place.prefix } }
}
