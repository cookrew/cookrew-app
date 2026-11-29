import { existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { ARCHIVE_LIMITS, buildShareArchive } from '../src/main/sandbox-share/archive'
import { ALREADY_SHARED, extractSnapshot, SNAPSHOT_AUTHOR } from '../src/main/sandbox-share/snapshot'
import { readTar } from '../src/main/sandbox-share/tar-read'
import { packTar, TAR_END, tarHeader } from '../src/main/sandbox-share/tar-write'
import { NOT_GIT, repoPlace, workingTree } from '../src/main/sandbox-share/work-tree'
import { cleanup, repoWith, sh, tempDir, writeTree } from './support/share-git'

/**
 * WHAT GOES INTO A SANDBOX (owner's side) and WHAT THE SANDBOX MAKES OF IT:
 * tracked files only, as they are on disk; unpacked into a git snapshot.
 */

const made: string[] = []
afterEach(() => cleanup(...made.splice(0)))
const track = (dir: string): string => {
  made.push(dir)
  return dir
}

const namesIn = (bytes: Buffer): string[] => {
  const read = readTar(gunzipSync(bytes))
  return read.ok ? read.entries.map((e) => e.path).sort() : [`refused: ${read.why}`]
}

describe('buildShareArchive', () => {
  it('sends tracked files as they are on disk; never untracked or ignored ones', async () => {
    const dir = track(repoWith({ 'a.txt': 'one\n', '.gitignore': '.env\nbuild/\n', 'src/main.ts': 'export {}\n' }))
    writeTree(dir, { 'a.txt': 'one, edited\n', '.env': 'SECRET=1\n', 'build/out.js': 'x', 'notes.txt': 'untracked' })
    const built = await buildShareArchive(dir)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(namesIn(built.archive.bytes)).toEqual(['.gitignore', 'a.txt', 'src/main.ts'])
    const tar = readTar(gunzipSync(built.archive.bytes))
    const a = tar.ok ? tar.entries.find((e) => e.path === 'a.txt') : undefined
    expect(a?.kind === 'file' && a.data.toString('utf8')).toBe('one, edited\n')
    expect(built.archive.files).toBe(3)
    expect(built.archive.prefix).toBe('')
    expect(built.archive.baseTree).toMatch(/^[0-9a-f]{40}$/)
  })

  it('leaves symbolic links out, inside the tree or pointing outside, and a file deleted on disk', async () => {
    const outside = track(tempDir('outside'))
    writeFileSync(path.join(outside, 'secret'), 'keep me home')
    const dir = track(repoWith({ 'a.txt': 'a', 'gone.txt': 'g' }))
    symlinkSync(path.join(outside, 'secret'), path.join(dir, 'out-link'))
    symlinkSync('a.txt', path.join(dir, 'in-link'))
    sh(dir, 'add', 'out-link', 'in-link')
    sh(dir, 'commit', '-q', '-m', 'links')
    rmSync(path.join(dir, 'gone.txt'))
    const built = await buildShareArchive(dir)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(namesIn(built.archive.bytes)).toEqual(['a.txt'])
    expect([...built.archive.skipped].sort()).toEqual(['in-link', 'out-link'])
  })

  it('a workspace in a subfolder of a repository sends that folder, its paths from there', async () => {
    const top = track(repoWith({ 'other/x.txt': 'x', 'app/a.txt': 'a', 'app/lib/b.txt': 'b' }))
    const built = await buildShareArchive(path.join(top, 'app'))
    expect(built.ok && namesIn(built.archive.bytes)).toEqual(['a.txt', 'lib/b.txt'])
    expect(built.ok && built.archive.prefix).toBe('app/')
  })

  it('refuses above the compressed cap with a sentence', async () => {
    const { randomBytes } = await import('node:crypto')
    const dir = track(repoWith({ 'noise.bin': randomBytes(64 * 1024) }))
    const built = await buildShareArchive(dir, { ...ARCHIVE_LIMITS, compressed: 16 * 1024 })
    expect(built).toMatchObject({ ok: false, why: expect.stringMatching(/compressed/) })
  })

  it('refuses a folder that is not a git repository, telling the owner to make it one', async () => {
    const dir = track(tempDir('plain'))
    writeFileSync(path.join(dir, 'a.txt'), 'a')
    expect(await buildShareArchive(dir)).toEqual({ ok: false, why: NOT_GIT })
    expect(NOT_GIT).toMatch(/git init/)
  })

  it('the working tree hash moves with a tracked edit, not with an untracked file', async () => {
    const dir = track(repoWith({ 'a.txt': 'a' }))
    const place = await repoPlace(dir)
    if (!place) throw new Error('no place')
    const first = await workingTree(dir, place)
    writeFileSync(path.join(dir, 'new.txt'), 'untracked')
    expect(await workingTree(dir, place)).toBe(first)
    writeFileSync(path.join(dir, 'a.txt'), 'edited')
    expect(await workingTree(dir, place)).not.toBe(first)
    // The owner's own index is untouched.
    expect(sh(dir, 'status', '--porcelain')).toBe(' M a.txt\n?? new.txt\n')
  })
})

describe('extractSnapshot', () => {
  const archiveOf = (files: Record<string, string>): Buffer =>
    gzipSync(packTar(Object.entries(files).map(([name, data]) => ({ path: name, mode: name.endsWith('.sh') ? 0o755 : 0o644, data: Buffer.from(data) }))))

  it('unpacks into root/slug, commits it as snapshot by Cookrew, tags it', async () => {
    const root = track(tempDir('work'))
    const made1 = await extractSnapshot({ root, slug: 'my-app-abc123', archive: archiveOf({ 'a.txt': 'a', 'bin/go.sh': 'echo', '.gitignore': 'a.txt\n' }), replace: false })
    expect(made1.ok).toBe(true)
    if (!made1.ok) return
    expect(made1.dir).toBe(path.join(root, 'my-app-abc123'))
    expect(sh(made1.dir, 'log', '--format=%an <%ae> %s')).toBe(`${SNAPSHOT_AUTHOR.name} <${SNAPSHOT_AUTHOR.email}> snapshot\n`)
    expect(sh(made1.dir, 'rev-parse', 'cookrew-snapshot^{commit}').trim()).toBe(made1.base)
    // Ignored in its own .gitignore, but the owner tracked it: it is in the snapshot.
    expect(sh(made1.dir, 'ls-files').split('\n').filter(Boolean).sort()).toEqual(['.gitignore', 'a.txt', 'bin/go.sh'])
    // The executable bit is POSIX: Windows keeps none on disk.
    if (process.platform !== 'win32') expect(statSync(path.join(made1.dir, 'bin/go.sh')).mode & 0o111).not.toBe(0)
    expect(sh(made1.dir, 'status', '--porcelain')).toBe('')
  })

  it('a second share of the same slug is a question (409) unless replace, which swaps the tree', async () => {
    const root = track(tempDir('work'))
    const first = await extractSnapshot({ root, slug: 'app-abc123', archive: archiveOf({ 'old.txt': 'old' }), replace: false })
    expect(first.ok).toBe(true)
    expect(await extractSnapshot({ root, slug: 'app-abc123', archive: archiveOf({ 'new.txt': 'new' }), replace: false })).toEqual({ ok: false, status: 409, why: ALREADY_SHARED })
    const again = await extractSnapshot({ root, slug: 'app-abc123', archive: archiveOf({ 'new.txt': 'new' }), replace: true })
    expect(again.ok).toBe(true)
    expect(existsSync(path.join(root, 'app-abc123', 'old.txt'))).toBe(false)
    expect(readFileSync(path.join(root, 'app-abc123', 'new.txt'), 'utf8')).toBe('new')
    expect(sh(path.join(root, 'app-abc123'), 'log', '--format=%s')).toBe('snapshot\n')
  })

  it('writes nothing at all when one entry is bad, and refuses a bad slug', async () => {
    const root = track(tempDir('work'))
    const evil = gzipSync(Buffer.concat([packTar([{ path: 'fine.txt', mode: 0o644, data: Buffer.from('ok') }]).subarray(0, -1024), tarHeader('link', 0, 0o777, '2'), TAR_END]))
    const refused = await extractSnapshot({ root, slug: 'app-abc123', archive: evil, replace: false })
    expect(refused).toMatchObject({ ok: false, status: 400, why: expect.stringMatching(/symbolic link/) })
    expect(existsSync(path.join(root, 'app-abc123'))).toBe(false)
    expect(await extractSnapshot({ root, slug: '../etc', archive: archiveOf({ a: 'a' }), replace: false })).toMatchObject({ ok: false, status: 400 })
    expect(await extractSnapshot({ root, slug: 'app-abc123', archive: Buffer.from('not gzip'), replace: false })).toMatchObject({ ok: false, status: 400 })
  })
})
