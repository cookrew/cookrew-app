import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { sanitizeAttachmentName } from '../shared/attach'
import type { BrowserNodeData, BrowserTab, CanvasNode, FileFacts } from '../shared/model'
import { fileStoreDir, mimeOf } from './artifact-view'

export { fileStoreDir }

/**
 * FILE ARTIFACTS (owner 12-10: 「把apk这种安装文件也做成artifacts」).
 *
 * A card that IS one file: an APK, a model, a dataset. The bytes live in this
 * machine's file store, one folder per content hash, under the file's own
 * name — `~/.cookrew/files/<sha256>/<name>` — so the same bytes are stored
 * once however many cards, drops or transfers bring them, and a name never
 * points at other bytes later.
 *
 * The card is a browser card whose one tab is that file's file:// address,
 * with `file` set (model.ts · FileFacts). Everything a card already has comes
 * with it: the canvas, the pinned rail, the Artifacts stop, the artifact
 * route a phone reads its bytes from (artifact-view.ts, which also serves the
 * store), the sealed relay. No engine loads it as a page (browser-owner.ts);
 * the app draws it as a file face with Save / Open / Share.
 */

/** A file's stored path: <store>/<sha256>/<safe name>. */
export function storedPathOf(dir: string, hash: string, name: string): string {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Not a sha256 hash')
  return path.join(dir, hash, sanitizeAttachmentName(name))
}

export interface StoredFile {
  readonly path: string
  readonly facts: FileFacts
}

const sha256Of = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

/** Puts `fill` at `target` through a temporary name, so a half-written file never has the real one. */
async function place(target: string, fill: (tmp: string) => Promise<void>): Promise<void> {
  if (await exists(target)) return
  await mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${randomUUID()}.part`
  try {
    await fill(tmp)
    await rename(tmp, target)
  } finally {
    await rm(tmp, { force: true })
  }
}

function factsOf(name: string, size: number, hash: string): FileFacts {
  const safe = sanitizeAttachmentName(name)
  return { name: safe, size, hash, mime: mimeOf(safe) }
}

/** Keeps bytes in the store under `name`. */
export async function storeBytes(dir: string, name: string, data: Buffer): Promise<StoredFile> {
  const facts = factsOf(name, data.length, sha256Of(data))
  const target = storedPathOf(dir, facts.hash, facts.name)
  await place(target, (tmp) => writeFile(tmp, data))
  return { path: target, facts }
}

/** Keeps a copy of a file on this disk in the store, under its own name unless one is given. */
export async function storeFile(dir: string, source: string, name?: string): Promise<StoredFile> {
  const facts0 = await stat(source)
  if (!facts0.isFile()) throw new Error('That is not a file.')
  const hash = await sha256OfFile(source)
  const facts = factsOf(name ?? path.basename(source), facts0.size, hash)
  const target = storedPathOf(dir, hash, facts.name)
  await place(target, (tmp) => copyFile(source, tmp))
  return { path: target, facts }
}

/** The card a stored file is: one file:// tab, pinned to the rail, `file` set. */
export function fileCardOf(stored: StoredFile, at: { x: number; y: number }, id: string = randomUUID()): BrowserNodeData {
  const url = pathToFileURL(stored.path).href
  const tab: BrowserTab = { id: randomUUID(), url, title: stored.facts.name }
  return {
    kind: 'browser',
    id,
    name: stored.facts.name,
    url,
    tabs: [tab],
    activeTabId: tab.id,
    pinned: true,
    file: stored.facts,
    position: at,
    size: { width: 320, height: 240 }
  }
}

/** Is this card a file artifact? */
export const isFileCard = (node: CanvasNode | null | undefined): node is BrowserNodeData & { file: FileFacts } =>
  node?.kind === 'browser' && node.file !== undefined && node.file !== null

/** The card already holding these bytes in a workspace, if one does: a second drop adds no second card. */
export function sameFileCard(nodes: readonly CanvasNode[], facts: FileFacts): BrowserNodeData | undefined {
  return nodes.find(
    (n): n is BrowserNodeData => isFileCard(n) && n.file.hash === facts.hash && n.file.name === facts.name
  )
}

/** Where a new file card goes: right of everything on the canvas, at the top. */
export function placeFor(nodes: readonly CanvasNode[]): { x: number; y: number } {
  if (nodes.length === 0) return { x: 0, y: 0 }
  const right = Math.max(...nodes.map((n) => n.position.x + n.size.width))
  const top = Math.min(...nodes.map((n) => n.position.y))
  return { x: right + 80, y: top }
}

export interface FileArtifactHome {
  /** The workspace's cards. */
  readonly nodes: () => readonly CanvasNode[]
  /** Adds a card to the workspace; answers it as stored. */
  readonly add: (node: BrowserNodeData) => CanvasNode
}

export interface KeptFileArtifact {
  readonly id: string
  readonly name: string
  readonly size: number
  readonly hash: string
  /** The workspace had a card for these bytes under this name already. */
  readonly existed: boolean
}

/** A stored file as a card in a workspace: the one already there, else a new pinned one. */
export function keepAsCard(home: FileArtifactHome, stored: StoredFile): KeptFileArtifact {
  const facts = stored.facts
  const had = sameFileCard(home.nodes(), facts)
  if (had) return { id: had.id, name: facts.name, size: facts.size, hash: facts.hash, existed: true }
  const added = home.add(fileCardOf(stored, placeFor(home.nodes())))
  return { id: added.id, name: facts.name, size: facts.size, hash: facts.hash, existed: false }
}
