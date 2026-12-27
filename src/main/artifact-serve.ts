import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import type { ArtifactFileRef } from './artifact-view'

/**
 * A FILE ARTIFACT, SENT AS A STREAM (artifact-view.ts names it; this sends it).
 *
 * The route used to read the whole file into memory and hash it on every
 * request, capped at 16 MB, and answered every request with all of it. A
 * device that only wants to look pays for that three times: the wait before
 * the first byte, the cap, and the whole file again after a dropped line.
 *
 *   - The bytes are piped from disk; nothing stands in memory, so there is no
 *     cap for a device that takes them as a stream (`?stream=1`).
 *   - The ETag is the sha256. A file of the store has it in its path; any other
 *     file is hashed once and remembered until its size or change time moves.
 *   - `If-None-Match` answers 304, and `Range` answers 206, so a device keeps
 *     what it has and asks only for the rest.
 */

/**
 * A FILE LEAVES AS BYTES, NEVER AS A PAGE OF THIS ORIGIN. It goes out with its own type (a page, a
 * drawing, a script), and every client fetches it and draws it itself. A browser that is sent to its
 * address shows it with no script run, no frame around it and no type guessed. Sent with every file
 * answer of the API: an artifact (below) and a shared folder's file (mobile-api.ts).
 */
export const FILE_ANSWER_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'"
} as const

/** How many files' hashes are remembered (a workspace's pages; the store's need none). */
const HASHES_KEPT = 128

const hashes = new Map<string, string>()

const hashKey = (ref: ArtifactFileRef): string => `${ref.path}\0${ref.size}\0${ref.mtimeMs}`

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/** The file's sha256: its store folder's name, else read once per (path, size, change time). */
export async function artifactHash(ref: ArtifactFileRef): Promise<string> {
  if (ref.stored !== null) return ref.stored
  const key = hashKey(ref)
  const held = hashes.get(key)
  if (held !== undefined) return held
  const hash = await sha256OfFile(ref.path)
  if (hashes.size >= HASHES_KEPT) {
    const oldest = hashes.keys().next().value
    if (oldest !== undefined) hashes.delete(oldest)
  }
  hashes.set(key, hash)
  return hash
}

export interface ByteRange {
  readonly start: number
  /** Inclusive. */
  readonly end: number
}

/**
 * One `Range: bytes=` of a file of `size` bytes: `a-b`, `a-`, or `-n` (its
 * last n). `null` is no range asked (or one this does not serve: several
 * ranges get the whole file, as the header's own rules allow); `'unsatisfiable'`
 * is a range outside the file.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  if (header === undefined) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return null
  const [, from, to] = match
  if (from === '' && to === '') return null
  if (from === '') {
    const last = Number(to)
    if (!Number.isSafeInteger(last) || last === 0) return 'unsatisfiable'
    return size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - last), end: size - 1 }
  }
  const start = Number(from)
  if (!Number.isSafeInteger(start) || start >= size) return 'unsatisfiable'
  const end = to === '' ? size - 1 : Math.min(Number(to), size - 1)
  if (!Number.isSafeInteger(end) || end < start) return 'unsatisfiable'
  return { start, end }
}

/** Does an `If-None-Match` header name this ETag (weak or strong, or `*`)? */
export function matchesEtag(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false
  return header
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === '*' || tag === etag)
}

/** Sends a file artifact: 304 when the device holds it, 206 for a range, else all of it, piped from disk. */
export async function serveArtifactFile(request: IncomingMessage, response: ServerResponse, ref: ArtifactFileRef): Promise<void> {
  let hash: string
  try {
    hash = await artifactHash(ref)
  } catch {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'That file cannot be read right now.' }))
    return
  }
  const etag = `"${hash}"`
  const common = {
    ...FILE_ANSWER_HEADERS,
    etag,
    // A store file's bytes never change under its card; any other is asked about again (a 304 when it has not moved).
    'cache-control': ref.stored !== null ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    'accept-ranges': 'bytes',
    'x-cookrew-artifact': encodeURIComponent(ref.name)
  }
  if (matchesEtag(request.headers['if-none-match'], etag)) {
    response.writeHead(304, common)
    response.end()
    return
  }
  // A range of other bytes is no use: If-Range that names another file gets this one whole.
  const said = request.headers['if-range']
  const ifRange = typeof said === 'string' ? said : undefined
  const range = ifRange !== undefined && ifRange.trim() !== etag ? null : parseRange(request.headers.range, ref.size)
  if (range === 'unsatisfiable') {
    response.writeHead(416, { ...common, 'content-range': `bytes */${ref.size}` })
    response.end()
    return
  }
  const start = range?.start ?? 0
  const end = range?.end ?? ref.size - 1
  const length = Math.max(0, end - start + 1)
  response.writeHead(range === null ? 200 : 206, {
    ...common,
    'content-type': ref.mime,
    'content-length': length,
    ...(range === null ? {} : { 'content-range': `bytes ${start}-${end}/${ref.size}` })
  })
  if (length === 0 || request.method === 'HEAD') {
    response.end()
    return
  }
  try {
    await pipeline(createReadStream(ref.path, { start, end }), response)
  } catch {
    // The device left, or the file went away under the read: the line says so by ending short.
    response.destroy()
  }
}
