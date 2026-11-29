import { describe, expect, it } from 'vitest'
import { safeRelativePath } from '../src/main/sandbox-share/safe-path'
import { readTar } from '../src/main/sandbox-share/tar-read'
import { BLOCK, packTar, paxRecord, TAR_END, tarHeader } from '../src/main/sandbox-share/tar-write'

/**
 * A SHARE'S TAR (sandbox side): read whole and checked before anything is
 * written. Regular files and folders only; nothing that leaves the folder.
 */

const pad = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)])
const entry = (name: string, type: string, data = Buffer.alloc(0), mode = 0o644): Buffer => Buffer.concat([tarHeader(name, data.length, mode, type), pad(data)])
const tarOf = (...entries: Buffer[]): Buffer => Buffer.concat([...entries, TAR_END])

describe('safeRelativePath', () => {
  it('keeps a plain path, made plain', () => {
    expect(safeRelativePath('src/a.ts')).toBe('src/a.ts')
    expect(safeRelativePath('./src//a.ts')).toBe('src/a.ts')
    expect(safeRelativePath('.github/workflows/ci.yml')).toBe('.github/workflows/ci.yml')
    expect(safeRelativePath('.gitignore')).toBe('.gitignore')
  })

  it('refuses absolute, a drive, .., .git in any case, NUL, empty', () => {
    for (const bad of ['/etc/passwd', '\\\\host\\x', 'C:/x', '../x', 'a/../../x', 'a/..', '.git/config', 'sub/.GIT/hooks/pre-commit', '.Git', 'a\0b', '', '.', './']) {
      expect(safeRelativePath(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('readTar', () => {
  it('reads back what packTar wrote: modes, long and non-ASCII names through PAX', () => {
    const long = `${'deep/'.repeat(40)}file.txt`
    const tar = packTar([
      { path: 'a.txt', mode: 0o644, data: Buffer.from('hello') },
      { path: 'bin/run.sh', mode: 0o755, data: Buffer.from('#!/bin/sh\n') },
      { path: long, mode: 0o644, data: Buffer.from('far down') },
      { path: 'docs/café.md', mode: 0o644, data: Buffer.from('é') }
    ])
    const read = readTar(tar)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.entries.map((e) => e.path)).toEqual(['a.txt', 'bin/run.sh', long, 'docs/café.md'])
    expect(read.entries.map((e) => (e.kind === 'file' ? [e.mode, e.data.toString('utf8')] : null))).toEqual([
      [0o644, 'hello'],
      [0o755, '#!/bin/sh\n'],
      [0o644, 'far down'],
      [0o644, 'é']
    ])
  })

  it('a setuid or odd mode comes out as 644 or 755', () => {
    const read = readTar(tarOf(entry('x', '0', Buffer.from('x'), 0o4777), entry('y', '0', Buffer.from('y'), 0o600)))
    expect(read.ok && read.entries.map((e) => (e.kind === 'file' ? e.mode : 0))).toEqual([0o755, 0o644])
  })

  it('refuses a path that leaves the folder: .., absolute, .git, through a PAX path too', () => {
    for (const name of ['../evil', 'a/../../evil', '/etc/cron.d/x', '.git/hooks/post-checkout']) {
      const read = readTar(tarOf(entry(name, '0', Buffer.from('x'))))
      expect(read.ok, name).toBe(false)
    }
    const pax = Buffer.from(paxRecord('path', '../../outside'))
    const read = readTar(tarOf(entry('PaxHeader', 'x', pax), entry('safe-looking', '0', Buffer.from('x'))))
    expect(read).toMatchObject({ ok: false })
  })

  it('refuses links, devices and FIFOs, and says which', () => {
    const cases: [string, RegExp][] = [
      ['2', /symbolic link/],
      ['1', /hard link/],
      ['3', /character device/],
      ['4', /block device/],
      ['6', /FIFO/],
      ['L', /GNU long name/]
    ]
    for (const [type, words] of cases) {
      const read = readTar(tarOf(entry('ok.txt', '0', Buffer.from('fine')), entry('link', type)))
      expect(read.ok, type).toBe(false)
      if (!read.ok) expect(read.why).toMatch(words)
    }
  })

  it('refuses a PAX record other than path (a size or a link target)', () => {
    for (const key of ['size', 'linkpath']) {
      const read = readTar(tarOf(entry('PaxHeader', 'x', Buffer.from(paxRecord(key, '10'))), entry('a', '0', Buffer.from('a'))))
      expect(read.ok, key).toBe(false)
    }
  })

  it('refuses a duplicate, and a file that another entry treats as a folder (either order)', () => {
    expect(readTar(tarOf(entry('a', '0', Buffer.from('1')), entry('a', '0', Buffer.from('2'))))).toMatchObject({ ok: false })
    expect(readTar(tarOf(entry('a', '0', Buffer.from('1')), entry('a/b', '0', Buffer.from('2'))))).toMatchObject({ ok: false })
    expect(readTar(tarOf(entry('a/b', '0', Buffer.from('2')), entry('a', '0', Buffer.from('1'))))).toMatchObject({ ok: false })
    expect(readTar(tarOf(entry('d/', '5'), entry('d/f', '0', Buffer.from('ok'))))).toMatchObject({ ok: true })
  })

  it('refuses a damaged header, a cut-short body, a missing end, and limits past their count', () => {
    const good = entry('a.txt', '0', Buffer.from('hello'))
    const damaged = Buffer.from(good)
    damaged[0] = 0x62
    expect(readTar(tarOf(damaged))).toMatchObject({ ok: false })
    expect(readTar(good.subarray(0, BLOCK + 2))).toMatchObject({ ok: false })
    expect(readTar(good)).toMatchObject({ ok: false })
    const many = tarOf(entry('a', '0', Buffer.from('1')), entry('b', '0', Buffer.from('2')), entry('c', '0', Buffer.from('3')))
    expect(readTar(many, { files: 2, bytes: 1000 })).toMatchObject({ ok: false })
    expect(readTar(many, { files: 10, bytes: 2 })).toMatchObject({ ok: false })
  })
})
