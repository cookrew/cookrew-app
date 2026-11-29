import { mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseSharePatchWire } from '../src/shared/sandbox-share'
import { applySharePatch, conflictsOf, inspectPatch } from '../src/main/sandbox-share/apply'
import { buildShareArchive } from '../src/main/sandbox-share/archive'
import { buildSharePatch } from '../src/main/sandbox-share/patch-build'
import { modeProblem, numstatFiles } from '../src/main/sandbox-share/patch-check'
import { extractSnapshot } from '../src/main/sandbox-share/snapshot'
import { cleanup, lines, repoWith, sh, tempDir } from './support/share-git'

/**
 * THE PATCH BACK: made in the sandbox against its snapshot, checked on the
 * owner's side by the owner's git, applied clean or by a clean three-way merge,
 * refused with the conflicting files otherwise.
 */

const made: string[] = []
afterEach(() => cleanup(...made.splice(0)))
const track = (dir: string): string => {
  made.push(dir)
  return dir
}

/** The owner's repository shared into a fresh sandbox root: both folders, and the base the owner recorded. */
async function shared(files: Record<string, string | Buffer>, sub = ''): Promise<{ owner: string; dir: string; sandbox: string; baseTree: string; prefix: string }> {
  const top = track(repoWith(files))
  const dir = sub ? path.join(top, sub) : top
  const built = await buildShareArchive(dir)
  if (!built.ok) throw new Error(built.why)
  const root = track(tempDir('sandbox'))
  const snap = await extractSnapshot({ root, slug: 'ws-abc123', archive: built.archive.bytes, replace: false })
  if (!snap.ok) throw new Error(snap.why)
  return { owner: top, dir, sandbox: snap.dir, baseTree: built.archive.baseTree, prefix: built.archive.prefix }
}

async function patchOf(sandbox: string): Promise<Buffer> {
  const built = await buildSharePatch(sandbox)
  if (!built.ok) throw new Error(built.why)
  const wire = parseSharePatchWire(JSON.parse(JSON.stringify(built.answer)))
  if (!wire) throw new Error('unreadable')
  return Buffer.from(wire.patch, wire.encoding === 'base64' ? 'base64' : 'utf8')
}

describe('buildSharePatch (sandbox side)', () => {
  it('a modified file, a new untracked file, a deleted one, a commit made since: all against the snapshot', async () => {
    const { sandbox } = await shared({ 'a.txt': lines(), 'gone.txt': 'bye\n', '.gitignore': 'node_modules/\n' })
    writeFileSync(path.join(sandbox, 'a.txt'), lines({ 2: 'two' }))
    writeFileSync(path.join(sandbox, 'new.txt'), 'hello\n')
    rmSync(path.join(sandbox, 'gone.txt'))
    mkdirSync(path.join(sandbox, 'node_modules'))
    writeFileSync(path.join(sandbox, 'node_modules', 'dep.js'), 'ignored')
    writeFileSync(path.join(sandbox, 'committed.txt'), 'c\n')
    sh(sandbox, 'add', 'committed.txt')
    sh(sandbox, 'commit', '-q', '-m', 'agent commit')
    const built = await buildSharePatch(sandbox)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer.base).toBe(sh(sandbox, 'rev-parse', 'cookrew-snapshot').trim())
    expect([...built.answer.files].sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'a.txt', status: 'M', adds: 1, dels: 1 },
      { path: 'committed.txt', status: 'A', adds: 1, dels: 0 },
      { path: 'gone.txt', status: 'D', adds: 0, dels: 1 },
      { path: 'new.txt', status: 'A', adds: 1, dels: 0 }
    ])
    expect(built.answer.patch).not.toMatch(/node_modules/)
    // The sandbox's own index is not touched.
    expect(sh(sandbox, 'status', '--porcelain')).toContain('?? new.txt')
  })

  // Found end to end on Solis 2026-11-29: a run of python3 brought __pycache__/*.pyc back as a new file.
  it('leaves build junk out even with no .gitignore for it: bytecode caches, node_modules, .DS_Store', async () => {
    const { sandbox } = await shared({ 'calc.py': 'x = 1\n' })
    writeFileSync(path.join(sandbox, 'calc.py'), 'x = 2\n')
    for (const dir of ['__pycache__', 'pkg/__pycache__', 'node_modules', 'web/node_modules']) mkdirSync(path.join(sandbox, dir), { recursive: true })
    writeFileSync(path.join(sandbox, '__pycache__', 'calc.cpython-312.pyc'), Buffer.from([0, 1, 2]))
    writeFileSync(path.join(sandbox, 'pkg/__pycache__', 'm.cpython-312.pyc'), Buffer.from([3]))
    writeFileSync(path.join(sandbox, 'stray.pyc'), Buffer.from([4]))
    writeFileSync(path.join(sandbox, 'node_modules', 'dep.js'), 'x')
    writeFileSync(path.join(sandbox, 'web/node_modules', 'dep.js'), 'x')
    writeFileSync(path.join(sandbox, '.DS_Store'), 'x')
    writeFileSync(path.join(sandbox, 'new.py'), 'y = 1\n')
    const built = await buildSharePatch(sandbox)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer.files.map((f) => f.path).sort()).toEqual(['calc.py', 'new.py'])
  })

  it('a binary file comes as a git binary patch', async () => {
    const { sandbox } = await shared({ 'a.txt': 'a\n' })
    writeFileSync(path.join(sandbox, 'logo.bin'), Buffer.from([0, 1, 2, 255, 0, 9, 10, 0]))
    const built = await buildSharePatch(sandbox)
    expect(built.ok && built.answer.patch).toMatch(/GIT binary patch/)
    expect(built.ok && built.answer.files).toEqual([{ path: 'logo.bin', status: 'A', adds: null, dels: null }])
  })

  it('answers 413 with a sentence past the cap, 404 where there is no snapshot', async () => {
    const { sandbox } = await shared({ 'a.txt': 'a\n' })
    writeFileSync(path.join(sandbox, 'big.txt'), 'x'.repeat(50_000))
    expect(await buildSharePatch(sandbox, 10_000)).toMatchObject({ ok: false, status: 413, why: expect.stringMatching(/more than/) })
    const plain = track(repoWith({ 'a.txt': 'a' }))
    expect(await buildSharePatch(plain)).toMatchObject({ ok: false, status: 404 })
  })
})

describe('patch checks (owner side)', () => {
  const header = (from: string, to: string): string => `diff --git a/${from} b/${to}\n`

  it('refuses a symbolic link or submodule in any header', () => {
    expect(modeProblem(`${header('l', 'l')}new file mode 120000\nindex 0000000..1111111\n`)).toMatch(/symbolic link/)
    expect(modeProblem(`${header('l', 'l')}old mode 100644\nnew mode 120000\n`)).toMatch(/symbolic link/)
    expect(modeProblem(`${header('l', 'l')}index 1111111..2222222 120000\n`)).toMatch(/symbolic link/)
    expect(modeProblem(`${header('s', 's')}new file mode 160000\n`)).toMatch(/submodule/)
    expect(modeProblem(`${header('a', 'a')}old mode 100644\nnew mode 100755\nindex 1..2 100755\n`)).toBeNull()
  })

  it('reads numstat -z records, a rename with both paths', () => {
    expect(numstatFiles(Buffer.from('1\t2\ta.txt\0-\t-\tbin.png\0'))).toEqual({
      files: [{ path: 'a.txt', adds: 1, dels: 2 }, { path: 'bin.png', adds: null, dels: null }],
      paths: ['a.txt', 'bin.png']
    })
    expect(numstatFiles(Buffer.from('0\t0\t\0old.txt\0new.txt\0'))).toEqual({ files: [{ path: 'new.txt', adds: 0, dels: 0 }], paths: ['old.txt', 'new.txt'] })
    expect(numstatFiles(Buffer.from('garbage\0'))).toBeNull()
  })

  it('refuses paths outside the workspace or in .git, read by git itself', async () => {
    const mk = (target: string): Buffer => Buffer.from(`diff --git a/${target} b/${target}\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/${target}\n@@ -0,0 +1 @@\n+x\n`)
    for (const target of ['.git/hooks/pre-commit', 'sub/.GIT/config', '../outside.txt']) {
      const checked = await inspectPatch(mk(target))
      expect(checked.ok, target).toBe(false)
    }
    // Not a git diff (a sandbox makes none other): refused unread.
    const absolute = Buffer.from('--- /dev/null\n+++ /etc/evil\n@@ -0,0 +1 @@\n+x\n')
    expect(await inspectPatch(absolute)).toMatchObject({ ok: false, why: expect.stringMatching(/not a git diff/) })
    expect(await inspectPatch(Buffer.from(''))).toMatchObject({ ok: false, why: expect.stringMatching(/no changes/) })
    const fine = await inspectPatch(mk('src/new.ts'))
    expect(fine).toMatchObject({ ok: true, files: [{ path: 'src/new.ts', adds: 1, dels: 0 }] })
  })

  it('names conflicted files under the workspace folder', () => {
    expect(conflictsOf("Applied patch to 'app/a.txt' with conflicts.\nU app/a.txt\nU app/b.txt\n", 'app/')).toEqual(['a.txt', 'b.txt'])
  })
})

describe('applySharePatch (owner side)', () => {
  it('applies clean when the owner’s files are as shared: edits, new, deleted and binary files', async () => {
    const s = await shared({ 'a.txt': lines(), 'gone.txt': 'bye\n' })
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 5: 'five' }))
    writeFileSync(path.join(s.sandbox, 'new.txt'), 'hello\n')
    writeFileSync(path.join(s.sandbox, 'pic.bin'), Buffer.from([0, 255, 1, 0]))
    rmSync(path.join(s.sandbox, 'gone.txt'))
    const patch = await patchOf(s.sandbox)
    const applied = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch })
    expect(applied).toEqual({ ok: true, how: 'clean', files: 4 })
    expect(readFileSync(path.join(s.dir, 'a.txt'), 'utf8')).toBe(lines({ 5: 'five' }))
    expect(readFileSync(path.join(s.dir, 'new.txt'), 'utf8')).toBe('hello\n')
    expect(readFileSync(path.join(s.dir, 'pic.bin'))).toEqual(Buffer.from([0, 255, 1, 0]))
    expect(existsSync(path.join(s.dir, 'gone.txt'))).toBe(false)
    // Nothing committed, nothing staged: the owner reviews it in git as their own edit.
    expect(sh(s.owner, 'log', '--format=%s')).toBe('first\n')
    expect(sh(s.owner, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('a workspace in a subfolder: the patch lands in that folder', async () => {
    const s = await shared({ 'app/a.txt': lines(), 'other.txt': 'x\n' }, 'app')
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 1: 'one' }))
    const applied = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch: await patchOf(s.sandbox) })
    expect(applied).toMatchObject({ ok: true, how: 'clean' })
    expect(readFileSync(path.join(s.owner, 'app', 'a.txt'), 'utf8')).toBe(lines({ 1: 'one' }))
  })

  it('the owner’s files changed since: a clean three-way merge applies, and the owner’s index is untouched', async () => {
    const s = await shared({ 'a.txt': lines() })
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 1: 'sandbox one' }))
    // Inside the hunk's context, so the patch alone no longer applies; far enough apart to merge.
    writeFileSync(path.join(s.dir, 'a.txt'), lines({ 4: 'owner four' }))
    const applied = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch: await patchOf(s.sandbox) })
    expect(applied).toEqual({ ok: true, how: '3way', files: 1 })
    expect(readFileSync(path.join(s.dir, 'a.txt'), 'utf8')).toBe(lines({ 1: 'sandbox one', 4: 'owner four' }))
    expect(sh(s.owner, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('a three-way apply removes what the sandbox deleted and adds what it made', async () => {
    const s = await shared({ 'a.txt': lines(), 'gone.txt': 'bye\n' })
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 1: 'sandbox one' }))
    rmSync(path.join(s.sandbox, 'gone.txt'))
    writeFileSync(path.join(s.sandbox, 'made.txt'), 'new\n')
    writeFileSync(path.join(s.dir, 'a.txt'), lines({ 4: 'owner four' }))
    const applied = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch: await patchOf(s.sandbox) })
    expect(applied).toEqual({ ok: true, how: '3way', files: 3 })
    expect(existsSync(path.join(s.dir, 'gone.txt'))).toBe(false)
    expect(readFileSync(path.join(s.dir, 'made.txt'), 'utf8')).toBe('new\n')
  })

  it('refuses a conflict, naming the files, and writes nothing', async () => {
    const s = await shared({ 'a.txt': lines(), 'b.txt': lines() })
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 3: 'sandbox three' }))
    writeFileSync(path.join(s.sandbox, 'b.txt'), lines({ 9: 'sandbox nine' }))
    writeFileSync(path.join(s.dir, 'a.txt'), lines({ 3: 'owner three' }))
    const applied = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch: await patchOf(s.sandbox) })
    expect(applied).toMatchObject({ ok: false, conflicts: ['a.txt'] })
    expect(readFileSync(path.join(s.dir, 'a.txt'), 'utf8')).toBe(lines({ 3: 'owner three' }))
    expect(readFileSync(path.join(s.dir, 'b.txt'), 'utf8')).toBe(lines())
  })

  it('refuses when it does not apply and the owner’s files did not change (no merge to try)', async () => {
    const s = await shared({ 'a.txt': lines() })
    writeFileSync(path.join(s.sandbox, 'a.txt'), lines({ 2: 'two' }))
    // Its context no longer matches the file it names, which is just as it was shared.
    const patch = Buffer.from((await patchOf(s.sandbox)).toString('utf8').replace(' line 1\n', ' not line 1\n'))
    const refused = await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch })
    expect(refused).toMatchObject({ ok: false, why: expect.stringMatching(/do not apply to your files/) })
    expect(readFileSync(path.join(s.dir, 'a.txt'), 'utf8')).toBe(lines())
  })

  it('refuses a symbolic link from the sandbox before git applies anything', async () => {
    const s = await shared({ 'a.txt': 'a\n' })
    symlinkSync('/etc/passwd', path.join(s.sandbox, 'passwd'))
    const patch = await patchOf(s.sandbox)
    expect(await applySharePatch({ dir: s.dir, baseTree: s.baseTree, prefix: s.prefix, patch })).toMatchObject({ ok: false, why: expect.stringMatching(/symbolic link/) })
    expect(existsSync(path.join(s.dir, 'passwd'))).toBe(false)
  })

  it('refuses a folder that is no longer a git repository', async () => {
    const dir = track(tempDir('plain'))
    expect(await applySharePatch({ dir, baseTree: null, prefix: '', patch: Buffer.from('x') })).toMatchObject({ ok: false, why: expect.stringMatching(/not a git repository/) })
  })
})
