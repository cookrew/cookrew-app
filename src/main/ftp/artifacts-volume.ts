import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, realpath, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { sanitizeAttachmentName } from '../../shared/attach'
import { activeBrowserTab, type CanvasNode } from '../../shared/model'
import { mimeOf } from '../artifact-view'
import { isFileCard, storedPathOf, type KeptFileArtifact, type StoredFile } from '../file-artifacts'
import type { FtpEntry, FtpRead, FtpVolume, FtpWrite } from './ftp-volume'

/**
 * THE FTP TREE IS THE MACHINE'S FILE ARTIFACTS (file-artifacts.ts):
 *
 *   /                   one folder per workspace, by its slug
 *   /<slug>/<name>      that workspace's file artifacts
 *
 * A file read is the stored file. A file written lands in the store by its
 * hash and becomes a pinned file card in that workspace — the same card a
 * drop makes. Written at `/`, it goes to the workspace in front. Nothing
 * outside the store is ever read: a card whose address left it is not listed.
 */

export interface ArtifactsVolumeDeps {
  readonly storeDir: string
  readonly workspaces: () => readonly { readonly id: string; readonly slug: string }[]
  readonly focusedId: () => string
  readonly nodes: (workspaceId: string) => readonly CanvasNode[]
  readonly keep: (workspaceId: string, stored: StoredFile) => KeptFileArtifact
}

interface Held {
  readonly name: string
  readonly file: string
  readonly size: number
}

const inside = (root: string, file: string): boolean => file.startsWith(`${root}${path.sep}`)

export function artifactsVolume(deps: ArtifactsVolumeDeps): FtpVolume {
  // A workspace folder by its slug, or by its id (a phone knows the id, not the slug).
  const workspaceOf = (slug: string): string | null => deps.workspaces().find((w) => w.slug === slug || w.id === slug)?.id ?? null

  /** A workspace's file artifacts by name; the newest card wins a name. */
  async function heldIn(workspaceId: string): Promise<Map<string, Held>> {
    const root = await realpath(deps.storeDir).catch(() => null)
    const held = new Map<string, Held>()
    if (root === null) return held
    for (const node of deps.nodes(workspaceId)) {
      if (!isFileCard(node)) continue
      try {
        const real = await realpath(fileURLToPath(activeBrowserTab(node).url))
        if (!inside(root, real)) continue
        held.set(node.file.name, { name: node.file.name, file: real, size: node.file.size })
      } catch {
        // Its bytes are gone, or its address is not a file: not listed.
      }
    }
    return held
  }

  /** The workspace and the name a path means; null for a folder or a place that is not one. */
  function placeOf(segments: readonly string[]): { workspaceId: string; name: string } | null {
    if (segments.length === 1) return { workspaceId: deps.focusedId(), name: segments[0] }
    if (segments.length !== 2) return null
    const workspaceId = workspaceOf(segments[0])
    return workspaceId === null ? null : { workspaceId, name: segments[1] }
  }

  return {
    async list(dir) {
      if (dir.length === 0) {
        return deps.workspaces().map((w): FtpEntry => ({ name: w.slug === '' ? w.id : w.slug, kind: 'dir', size: 0, mtimeMs: Date.now() }))
      }
      const workspaceId = dir.length === 1 ? workspaceOf(dir[0]) : null
      if (workspaceId === null) return null
      const entries: FtpEntry[] = []
      for (const held of (await heldIn(workspaceId)).values()) {
        const facts = await stat(held.file).catch(() => null)
        if (facts) entries.push({ name: held.name, kind: 'file', size: facts.size, mtimeMs: facts.mtimeMs })
      }
      return entries
    },

    async read(file): Promise<FtpRead | null> {
      const place = placeOf(file)
      if (place === null) return null
      const held = (await heldIn(place.workspaceId)).get(place.name)
      if (!held) return null
      const facts = await stat(held.file).catch(() => null)
      return facts ? { size: facts.size, stream: createReadStream(held.file) } : null
    },

    async write(file): Promise<FtpWrite | string> {
      const place = placeOf(file)
      if (place === null) return 'Write into a workspace folder (or /): /<workspace>/<file name>.'
      const name = sanitizeAttachmentName(place.name)
      const incoming = path.join(deps.storeDir, '.incoming')
      await mkdir(incoming, { recursive: true })
      const tmp = path.join(incoming, `${randomUUID()}.part`)
      return hashingWrite(tmp, async (hash, size) => {
        const target = storedPathOf(deps.storeDir, hash, name)
        await mkdir(path.dirname(target), { recursive: true })
        const had = await stat(target).catch(() => null)
        if (had) await rm(tmp, { force: true })
        else await rename(tmp, target)
        const kept = deps.keep(place.workspaceId, { path: target, facts: { name, size, hash, mime: mimeOf(name) } })
        return `Kept ${kept.name} (${size} bytes, sha256 ${hash}) as a file artifact.`
      })
    }
  }
}

/** A write to `tmp` that hashes as the bytes go by; commit hands the hash and size on. */
function hashingWrite(tmp: string, adopt: (hash: string, size: number) => Promise<string>): FtpWrite {
  const hash = createHash('sha256')
  const out = createWriteStream(tmp, { flags: 'wx', mode: 0o600 })
  let size = 0
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      hash.update(chunk)
      size += chunk.length
      out.write(chunk, done)
    },
    final(done) {
      out.end(done)
    },
    destroy(error, done) {
      out.destroy()
      done(error)
    }
  })
  return {
    stream,
    commit: () => adopt(hash.digest('hex'), size),
    discard: async () => {
      out.destroy()
      await rm(tmp, { force: true })
    }
  }
}
