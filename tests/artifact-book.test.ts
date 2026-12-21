// THE ARTIFACT BOOK (main/artifact-book.ts): versions that never change, the
// same bytes or the same key making nothing new, a stale base refused, and
// feedback threads that stay on the version they were said on.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ArtifactError, createArtifactBook, type ArtifactBook } from '../src/main/artifact-book'
import { foldThreads, readAnchor } from '../src/shared/artifact-book'

let root: string
let book: ArtifactBook
let clock = 1_000

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'artifact-book-'))
  clock = 1_000
  book = createArtifactBook({ dir: path.join(root, 'artifacts'), fileStore: path.join(root, 'files'), now: () => clock })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const html = (text: string): Buffer => Buffer.from(`<p>${text}</p>`)
const base = { title: 'Login copy', kind: 'html' as const, name: 'login-copy.html', by: 'Atlas', workspaceId: 'w1' }

describe('publish', () => {
  it('makes version 1, then version 2 of the same artifact, each its own stored bytes', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    expect(v1.created).toBe(true)
    expect(v1.version.n).toBe(1)
    expect(v1.meta.id).toMatch(/^a_[A-Za-z0-9]{10}$/)
    clock += 10
    const v2 = await book.publish({ ...base, artifactId: v1.meta.id, bytes: html('two'), note: 'shorter' })
    expect(v2.version.n).toBe(2)
    expect(v2.version.note).toBe('shorter')
    expect(readFileSync(book.versionPath(v1.meta.id, 1)!, 'utf8')).toBe('<p>one</p>')
    expect(readFileSync(book.versionPath(v1.meta.id, 2)!, 'utf8')).toBe('<p>two</p>')
    expect(book.get(v1.meta.id)!.versions.map((v) => v.n)).toEqual([1, 2])
  })

  it('makes no version for the bytes the newest version already has', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    const again = await book.publish({ ...base, artifactId: v1.meta.id, bytes: html('one') })
    expect(again.created).toBe(false)
    expect(again.version.n).toBe(1)
  })

  it('answers a key said again with what it did the first time, even for a new artifact', async () => {
    const first = await book.publish({ ...base, bytes: html('one'), idem: 'k1' })
    const second = await book.publish({ ...base, bytes: html('other'), idem: 'k1' })
    expect(second.meta.id).toBe(first.meta.id)
    expect(second.created).toBe(false)
    expect(book.list('w1')).toHaveLength(1)
  })

  it('refuses a base that is no longer the newest, saying which is', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    await book.publish({ ...base, artifactId: v1.meta.id, bytes: html('two'), baseVersion: 1 })
    const stale = book.publish({ ...base, artifactId: v1.meta.id, bytes: html('three'), baseVersion: 1 })
    await expect(stale).rejects.toMatchObject({ code: 'stale_base', detail: { head: 2 } })
    expect(book.get(v1.meta.id)!.versions).toHaveLength(2)
  })

  it('lets two publishes on the same base race: one wins, the other is stale', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    const results = await Promise.allSettled([
      book.publish({ ...base, artifactId: v1.meta.id, bytes: html('a'), baseVersion: 1 }),
      book.publish({ ...base, artifactId: v1.meta.id, bytes: html('b'), baseVersion: 1 })
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(book.get(v1.meta.id)!.versions).toHaveLength(2)
  })

  it('refuses a version from another workspace', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    await expect(book.publish({ ...base, workspaceId: 'w2', artifactId: v1.meta.id, bytes: html('x') })).rejects.toBeInstanceOf(ArtifactError)
  })

  it('copies a file from a path', async () => {
    const file = path.join(root, 'report.pdf')
    writeFileSync(file, 'PDF')
    const v1 = await book.publish({ ...base, kind: 'file', name: 'report.pdf', sourcePath: file })
    expect(v1.version.mime).toBe('application/pdf')
    expect(existsSync(v1.path)).toBe(true)
  })

  it('reads past a torn last line', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    const versions = path.join(root, 'artifacts', v1.meta.id, 'versions.jsonl')
    writeFileSync(versions, readFileSync(versions, 'utf8') + '{"n":2,"sha')
    expect(book.get(v1.meta.id)!.versions).toHaveLength(1)
  })
})

describe('feedback', () => {
  it('keeps a thread on its version, with replies and a resolve', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    const thread = book.openThread(v1.meta.id, {
      version: 1, anchor: { kind: 'text', quote: 'one' }, body: 'Too short', author: 'owner', authorKind: 'person'
    })
    expect(thread.id.startsWith(`${v1.meta.id}.t`)).toBe(true)
    await book.publish({ ...base, artifactId: v1.meta.id, bytes: html('two') })
    clock += 5
    const { post } = book.reply(thread.id, { body: 'Longer in v2', author: 'Atlas', authorKind: 'agent', idem: 'r1' })
    const again = book.reply(thread.id, { body: 'Longer in v2', author: 'Atlas', authorKind: 'agent', idem: 'r1' })
    expect(again.post.id).toBe(post.id)
    const resolved = book.setStatus(thread.id, 'resolve', 'Atlas')
    expect(resolved.status).toBe('resolved')
    expect(resolved.version).toBe(1)
    expect(resolved.posts.map((p) => p.body)).toEqual(['Too short', 'Longer in v2'])
  })

  it('refuses a thread on a version that does not exist', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    expect(() => book.openThread(v1.meta.id, { version: 3, anchor: { kind: 'artifact' }, body: 'x', author: 'o', authorKind: 'person' })).toThrow(ArtifactError)
  })

  it('finds the artifact a card shows', async () => {
    const v1 = await book.publish({ ...base, bytes: html('one') })
    book.setCard(v1.meta.id, 'card-1')
    expect(book.byCard('card-1')?.meta.id).toBe(v1.meta.id)
  })
})

describe('anchors and folding', () => {
  it('reads the three anchors and refuses anything else', () => {
    expect(readAnchor(undefined)).toEqual({ kind: 'artifact' })
    expect(readAnchor({ kind: 'text', quote: '  hi ' })).toEqual({ kind: 'text', quote: 'hi' })
    expect(readAnchor({ kind: 'mark', box: [0.8, 0.5, 0.2, 2], description: 'here' })).toEqual({ kind: 'mark', box: [0.2, 0.5, 0.8, 1], description: 'here' })
    expect(readAnchor({ kind: 'text', quote: '' })).toBeNull()
    expect(readAnchor({ kind: 'mark', box: [0, 0], description: 'x' })).toBeNull()
    expect(readAnchor({ kind: 'css' })).toBeNull()
  })

  it('skips events about a thread never opened', () => {
    const post = { id: 'p1', author: 'o', authorKind: 'person' as const, body: 'x', at: 1 }
    expect(foldThreads([{ t: 'post', thread: 'nope', post }])).toEqual([])
  })
})
