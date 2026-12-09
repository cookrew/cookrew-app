// FILE ARTIFACTS (main/file-artifacts.ts): a card that IS one file, kept by hash,
// read back by a device through the artifact route — and only for a file card.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { artifactView } from '../src/main/artifact-view'
import { isAttachUpload } from '../src/main/attachments'
import { fileCardOf, isFileCard, keepAsCard, storeBytes, storeFile, storedPathOf } from '../src/main/file-artifacts'
import type { BrowserNodeData, CanvasNode, WorkspaceState } from '../src/shared/model'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tmp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'file-artifacts-'))
  dirs.push(dir)
  return dir
}
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')

describe('the store', () => {
  it('keeps bytes once, by hash, under a safe name', async () => {
    const store = tmp()
    const data = Buffer.from('PK\x03\x04 an apk')
    const a = await storeBytes(store, 'app-release.apk', data)
    const b = await storeBytes(store, 'app-release.apk', data)
    expect(a.path).toBe(b.path)
    expect(a.path).toBe(path.join(store, sha(data), 'app-release.apk'))
    expect(a.facts).toEqual({ name: 'app-release.apk', size: data.length, hash: sha(data), mime: 'application/vnd.android.package-archive' })
    expect(readFileSync(a.path)).toEqual(data)
  })

  it('never lets a name climb out of its folder', async () => {
    const store = tmp()
    const kept = await storeBytes(store, '../../etc/passwd', Buffer.from('x'))
    expect(path.dirname(kept.path)).toBe(path.join(store, sha('x')))
    expect(() => storedPathOf(store, '../x', 'a')).toThrow()
  })

  it('copies a file on this disk, hashing it as it reads', async () => {
    const store = tmp()
    const src = path.join(tmp(), 'model.bin')
    writeFileSync(src, Buffer.alloc(3 * 1024 * 1024, 7))
    const kept = await storeFile(store, src)
    expect(kept.facts.hash).toBe(sha(readFileSync(src)))
    expect(kept.facts.size).toBe(3 * 1024 * 1024)
    expect(existsSync(kept.path)).toBe(true)
  })
})

describe('the card', () => {
  it('is one pinned file:// tab with its facts, and a second keep of the same bytes adds nothing', async () => {
    const store = tmp()
    const kept = await storeBytes(store, 'a.apk', Buffer.from('bytes'))
    const nodes: CanvasNode[] = []
    const home = { nodes: () => nodes, add: (n: BrowserNodeData) => (nodes.push(n), n) }
    const first = keepAsCard(home, kept)
    const again = keepAsCard(home, kept)
    expect(first.existed).toBe(false)
    expect(again).toMatchObject({ id: first.id, existed: true })
    expect(nodes).toHaveLength(1)
    const card = nodes[0] as BrowserNodeData
    expect(isFileCard(card)).toBe(true)
    expect(card).toMatchObject({ pinned: true, name: 'a.apk', url: pathToFileURL(kept.path).href, file: kept.facts })
  })
})

describe('a device reads it', () => {
  it('through the artifact route, from the store, with its hash', async () => {
    const store = tmp()
    const kept = await storeBytes(store, 'a.apk', Buffer.from('apk bytes'))
    const state: WorkspaceState = { name: 'W', dir: tmp(), dirs: [], nodes: [fileCardOf(kept, { x: 0, y: 0 }, 'f1')], connections: [] }
    expect(artifactView(state, 'f1', { fileStore: store })).toMatchObject({
      kind: 'file', name: 'a.apk', mime: 'application/vnd.android.package-archive', hash: kept.facts.hash
    })
  })

  it('but a page card cannot name its way into the store', async () => {
    const store = tmp()
    const kept = await storeBytes(store, 'a.apk', Buffer.from('apk bytes'))
    const card = fileCardOf(kept, { x: 0, y: 0 }, 'p1')
    delete (card as { file?: unknown }).file
    const state: WorkspaceState = { name: 'W', dir: tmp(), dirs: [], nodes: [card], connections: [] }
    expect(artifactView(state, 'p1', { fileStore: store })).toMatchObject({ kind: 'unavailable' })
  })
})

describe('the upload route', () => {
  it('takes the big body cap, at the root and under a slug', () => {
    expect(isAttachUpload('POST', '/api/artifacts/file?name=a.apk')).toBe(true)
    expect(isAttachUpload('POST', '/my-space/api/artifacts/file?name=a.apk')).toBe(true)
    expect(isAttachUpload('GET', '/api/artifacts/file')).toBe(false)
    expect(isAttachUpload('POST', '/api/artifacts/other')).toBe(false)
  })
})
