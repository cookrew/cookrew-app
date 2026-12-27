import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, read, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { inside, safeRelative } from '../shared/shared-roots'
import { mimeOf } from './artifact-view'

/**
 * THIS COMPUTER AS A FILE SOURCE FOR ITS OWN DEVICES (owner, 2026-11-23).
 *
 * A person looking at what an agent made should not need the screen streamed to
 * them. The bytes travel instead, over the sealed link, and the device draws or
 * saves them locally. This module is the serving half: what folders exist, what
 * is in one, and one file's bytes.
 *
 * WHAT MAY BE READ IS THE OWNER'S LIST, never the client's: a request names a
 * root that must already be shared, and a relative path that is resolved (links
 * followed) and then checked to still be inside that root. `..` is refused before
 * anything touches the disk. A directory listing shows names, never follows them.
 *
 * Sizes are capped, and a refusal says which kind it was, in words a card can
 * show. Nothing here writes.
 */

/** A file this big is not something to look at on a phone. */
export const FILE_MAX_BYTES = 64 * 1024 * 1024
/** A listing stops here and says it did. */
export const FILE_LIST_MAX = 2_000

export interface FileRoot {
  /** The path as shared (absolute). */
  readonly path: string
  /** What to call it on a device: its own folder name. */
  readonly name: string
}

export interface FileEntry {
  readonly name: string
  readonly kind: 'dir' | 'file' | 'other'
  readonly size: number
  readonly mtimeMs: number
  /** For a file, by extension: what a device should do with it. */
  readonly mime?: string
}

export type FilesRefusal = { readonly error: 'outside' | 'missing' | 'not-file' | 'not-dir' | 'too-large' | 'unreadable'; readonly why: string }

const REFUSALS: Readonly<Record<FilesRefusal['error'], string>> = {
  outside: 'That file is outside the folders this computer shares.',
  missing: 'That file is no longer on this computer.',
  'not-file': 'That is not a file.',
  'not-dir': 'That is not a folder.',
  'too-large': `That file is larger than ${Math.round(FILE_MAX_BYTES / 1024 / 1024)} MB, so it is not sent to this device.`,
  unreadable: 'That file cannot be read right now.'
}

export const refusal = (error: FilesRefusal['error']): FilesRefusal => ({ error, why: REFUSALS[error] })

export interface FileDeps {
  readonly realpath?: (file: string) => string
  readonly stat?: (file: string) => { readonly size: number; readonly mtimeMs: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }
  readonly readdir?: (dir: string) => string[]
  readonly maxBytes?: number
}

const depsOf = (deps: FileDeps) => ({
  realpath: deps.realpath ?? ((file: string) => realpathSync(file)),
  stat: deps.stat ?? ((file: string) => statSync(file)),
  readdir: deps.readdir ?? ((dir: string) => readdirSync(dir)),
  maxBytes: deps.maxBytes ?? FILE_MAX_BYTES
})

/** The roots as a device sees them: the path it names back, and a name to show. */
export function fileRoots(paths: readonly string[]): FileRoot[] {
  return paths.map((p) => ({ path: p, name: path.basename(p) || p }))
}

/**
 * Resolve a request's root and relative path to a real path, or refuse. The root
 * must be one of `shared` (compared after resolving); the child must still be
 * inside it after links are followed.
 */
export function resolveShared(
  shared: readonly string[],
  root: string,
  rel: string,
  deps: FileDeps = {}
): { ok: true; root: string; file: string } | { ok: false; refusal: FilesRefusal } {
  const d = depsOf(deps)
  const safe = safeRelative(rel, process.platform === 'win32')
  if (safe === null) return { ok: false, refusal: refusal('outside') }
  let realRoot: string
  let matched = false
  for (const candidate of shared) {
    if (candidate !== root) continue
    try {
      realRoot = d.realpath(candidate)
      matched = true
      break
    } catch {
      return { ok: false, refusal: refusal('missing') }
    }
  }
  if (!matched) return { ok: false, refusal: refusal('outside') }
  let real: string
  try {
    real = d.realpath(safe === '' ? realRoot! : path.join(realRoot!, safe))
  } catch {
    return { ok: false, refusal: refusal('missing') }
  }
  if (!inside(realRoot!, real, path.sep)) return { ok: false, refusal: refusal('outside') }
  return { ok: true, root: realRoot!, file: real }
}

export interface Listing {
  readonly path: string
  readonly entries: readonly FileEntry[]
  readonly truncated: boolean
}

/** One folder, as a device draws it. Names only: a link is listed, never followed. */
export function listFolder(shared: readonly string[], root: string, rel: string, deps: FileDeps = {}): Listing | FilesRefusal {
  const d = depsOf(deps)
  const at = resolveShared(shared, root, rel, deps)
  if (!at.ok) return at.refusal
  let facts
  try {
    facts = d.stat(at.file)
  } catch {
    return refusal('missing')
  }
  if (!facts.isDirectory()) return refusal('not-dir')
  let names: string[]
  try {
    names = d.readdir(at.file)
  } catch {
    return refusal('unreadable')
  }
  const entries: FileEntry[] = []
  let truncated = false
  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    // Dotfiles hold credentials far more often than they hold something to
    // look at (.env, .git, .ssh): a device browsing this computer does not see
    // them, and there is no option in the request that changes that.
    if (name.startsWith('.')) continue
    if (entries.length >= FILE_LIST_MAX) {
      truncated = true
      break
    }
    let one
    try {
      one = d.stat(path.join(at.file, name))
    } catch {
      continue
    }
    const kind = one.isDirectory() ? 'dir' : one.isFile() ? 'file' : 'other'
    entries.push({
      name,
      kind,
      size: one.isFile() ? one.size : 0,
      mtimeMs: one.mtimeMs,
      ...(kind === 'file' ? { mime: mimeOf(name) } : {})
    })
  }
  return { path: rel, entries, truncated }
}

export interface FileBytes {
  readonly name: string
  readonly mime: string
  readonly hash: string
  readonly size: number
  readonly mtimeMs: number
  readonly bytes: Buffer
}

const readFd = promisify(read)
/** How much of a file is read and hashed before the thread is let go. */
const PIECE = 1024 * 1024
/** Never through a link put there since the check, and never waiting for a pipe's other end. */
const OPEN_CHECKED = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

/** The first `size` bytes of an open file (fewer when it has got shorter), and their sha256, a piece at a time. */
async function bytesOf(fd: number, size: number): Promise<{ bytes: Buffer; hash: string }> {
  const whole = Buffer.allocUnsafeSlow(size)
  const hash = createHash('sha256')
  let at = 0
  while (at < size) {
    const { bytesRead } = await readFd(fd, whole, at, Math.min(PIECE, size - at), at)
    if (bytesRead === 0) break
    hash.update(whole.subarray(at, at + bytesRead))
    at += bytesRead
  }
  return { bytes: whole.subarray(0, at), hash: hash.digest('hex') }
}

/**
 * One file's bytes, with what a device needs to cache and to draw it.
 *
 * It is checked and opened in one go, with nothing of ours in between, and what
 * was opened is what is read: only the reading, up to FILE_MAX_BYTES on a disk
 * of any speed, lets the thread go between pieces (every agent's output and
 * every other request wait on it).
 */
export async function readShared(shared: readonly string[], root: string, rel: string, deps: FileDeps = {}): Promise<FileBytes | FilesRefusal> {
  const d = depsOf(deps)
  const at = resolveShared(shared, root, rel, deps)
  if (!at.ok) return at.refusal
  let facts
  try {
    facts = d.stat(at.file)
  } catch {
    return refusal('missing')
  }
  if (!facts.isFile()) return refusal('not-file')
  if (facts.size > d.maxBytes) return refusal('too-large')
  let fd: number
  try {
    fd = openSync(at.file, OPEN_CHECKED)
  } catch {
    return refusal('unreadable')
  }
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile()) return refusal('not-file')
    if (opened.size > d.maxBytes) return refusal('too-large')
    const { bytes, hash } = await bytesOf(fd, opened.size)
    return { name: path.basename(at.file), mime: mimeOf(at.file), hash, size: bytes.length, mtimeMs: opened.mtimeMs, bytes }
  } catch {
    return refusal('unreadable')
  } finally {
    closeSync(fd)
  }
}

export const isRefusal = <T extends object>(value: T | FilesRefusal): value is FilesRefusal => 'error' in value
