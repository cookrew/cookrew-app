import { SHARE_FILES_MAX, SHARE_UNPACKED_MAX } from '../../shared/sandbox-share'
import { safeRelativePath } from './safe-path'
import { BLOCK } from './tar-write'

/**
 * A SHARE'S TAR, READ WHOLE AND CHECKED BEFORE ONE BYTE IS WRITTEN
 * (2026-11-29). Regular files and directories only; a PAX header may name the
 * next entry's path and nothing else. A link, a device, a FIFO, a GNU long
 * name, a size in base-256, a bad checksum, a path that leaves the folder, a
 * duplicate, or a file that another entry treats as a folder: the whole
 * archive is refused, with a sentence.
 */

export type TarEntry =
  | { readonly kind: 'file'; readonly path: string; readonly mode: number; readonly data: Buffer }
  | { readonly kind: 'dir'; readonly path: string }

export type TarRead = { readonly ok: true; readonly entries: readonly TarEntry[] } | { readonly ok: false; readonly why: string }

export interface TarLimits {
  readonly files: number
  readonly bytes: number
}

const DEFAULT_LIMITS: TarLimits = { files: SHARE_FILES_MAX, bytes: SHARE_UNPACKED_MAX }

const KIND_WORDS: Record<string, string> = {
  '1': 'a hard link',
  '2': 'a symbolic link',
  '3': 'a character device',
  '4': 'a block device',
  '6': 'a FIFO',
  '7': 'a contiguous file',
  g: 'a global header',
  L: 'a GNU long name',
  K: 'a GNU long link'
}

class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why)
}

const cString = (block: Buffer, from: number, length: number): string => {
  const field = block.subarray(from, from + length)
  const end = field.indexOf(0)
  return field.subarray(0, end === -1 ? length : end).toString('utf8')
}

function octalField(block: Buffer, from: number, length: number, what: string): number {
  if ((block[from] ?? 0) & 0x80) refuse(`The archive gives ${what} in a form this does not read.`)
  const text = cString(block, from, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) refuse(`The archive's ${what} is not a number.`)
  return parseInt(text, 8)
}

function checkSum(block: Buffer): void {
  const said = octalField(block, 148, 8, 'checksum')
  let sum = 0
  for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0)
  if (sum !== said) refuse('The archive is damaged (a header checksum does not match).')
}

/** The `path` of a PAX header's records (lengths in bytes); anything else in it is refused. */
function paxPath(data: Buffer): string {
  let at = 0
  let found: string | null = null
  while (at < data.length) {
    const space = data.indexOf(0x20, at)
    const length = Number(data.subarray(at, space).toString('ascii'))
    if (space <= at || !Number.isInteger(length) || length <= space - at || at + length > data.length) refuse('The archive has a header it cannot read.')
    const record = data.subarray(space + 1, at + length)
    const eq = record.indexOf(0x3d)
    if (record[record.length - 1] !== 0x0a || eq <= 0) refuse('The archive has a header it cannot read.')
    const key = record.subarray(0, eq).toString('utf8')
    if (key !== 'path') refuse(`The archive sets "${key.slice(0, 40)}", which a share never does.`)
    found = record.subarray(eq + 1, record.length - 1).toString('utf8')
    at += length
  }
  return found ?? refuse('The archive has an empty header.')
}

const isZero = (block: Buffer): boolean => block.every((byte) => byte === 0)

interface Walk {
  entries: TarEntry[]
  seen: Set<string>
  files: Set<string>
  /** Every folder some entry sits in. */
  parents: Set<string>
  bytes: number
}

function addEntry(walk: Walk, entry: TarEntry, limits: TarLimits): void {
  if (walk.seen.has(entry.path)) refuse(`The archive names ${entry.path} twice.`)
  if (entry.kind === 'file' && walk.parents.has(entry.path)) refuse(`The archive puts something inside the file ${entry.path}.`)
  const parts = entry.path.split('/')
  for (let i = 1; i < parts.length; i += 1) {
    const parent = parts.slice(0, i).join('/')
    if (walk.files.has(parent)) refuse(`The archive puts ${entry.path} inside a file.`)
    walk.parents.add(parent)
  }
  if (entry.kind === 'file') {
    walk.files.add(entry.path)
    walk.bytes += entry.data.length
    if (walk.files.size > limits.files) refuse(`The archive holds more than ${limits.files} files.`)
    if (walk.bytes > limits.bytes) refuse(`The archive unpacks to more than ${Math.round(limits.bytes / 1024 / 1024)} MB.`)
  }
  walk.seen.add(entry.path)
  walk.entries.push(entry)
}

function walkTar(tar: Buffer, limits: TarLimits): TarEntry[] {
  const walk: Walk = { entries: [], seen: new Set(), files: new Set(), parents: new Set(), bytes: 0 }
  let at = 0
  let named: string | null = null
  while (at + BLOCK <= tar.length) {
    const block = tar.subarray(at, at + BLOCK)
    if (isZero(block)) return named === null ? walk.entries : refuse('The archive ends after a header.')
    checkSum(block)
    const type = String.fromCharCode(block[156] ?? 0)
    const size = octalField(block, 124, 12, 'size')
    const dataAt = at + BLOCK
    if (dataAt + size > tar.length) refuse('The archive is cut short.')
    const data = tar.subarray(dataAt, dataAt + size)
    at = dataAt + Math.ceil(size / BLOCK) * BLOCK
    if (type === 'x') {
      if (named !== null) refuse('The archive has a header it cannot read.')
      named = paxPath(data)
      continue
    }
    if (type !== '0' && type !== '\0' && type !== '5') refuse(`The archive holds ${KIND_WORDS[type] ?? 'an entry of a kind'} a share never sends.`)
    const prefix = cString(block, 345, 155)
    const raw = named ?? (prefix !== '' ? `${prefix}/${cString(block, 0, 100)}` : cString(block, 0, 100))
    named = null
    const safe = safeRelativePath(raw)
    if (safe === null) refuse(`The archive names a path outside the folder: ${raw.slice(0, 120)}`)
    const mode = octalField(block, 100, 8, 'mode')
    addEntry(walk, type === '5' ? { kind: 'dir', path: safe as string } : { kind: 'file', path: safe as string, mode: mode & 0o111 ? 0o755 : 0o644, data }, limits)
  }
  return refuse('The archive has no end.')
}

export function readTar(tar: Buffer, limits: TarLimits = DEFAULT_LIMITS): TarRead {
  try {
    return { ok: true, entries: walkTar(tar, limits) }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.message }
    throw error
  }
}
