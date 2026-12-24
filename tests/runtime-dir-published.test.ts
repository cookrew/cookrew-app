// See postmortem/2026-12-20-agents-cannot-reach-the-app-after-an-update.md.
import { describe, expect, it } from 'vitest'
import { publishedRuntimeDir } from '../src/main/runtime-dir'

const facts = (owners: Record<string, number>, pointer: string | Error, platform = 'darwin') => ({
  platform,
  uid: 501,
  ownerOf: (dir: string) => owners[dir] ?? null,
  read: () => {
    if (pointer instanceof Error) throw pointer
    return pointer
  }
})

describe('publishedRuntimeDir: a restart keeps the socket where panes have it', () => {
  it('is the dir the app published last time, whatever TMPDIR this launch has', () => {
    const dir = '/Users/a/.config/alma/scratch/cookrew-runtime'
    expect(publishedRuntimeDir('/p', facts({ [dir]: 501 }, `${dir}/cookrew.sock\n`))).toBe(dir)
  })

  it('is nothing when the dir is gone, another user\'s, not a runtime dir, or there is no pointer', () => {
    const dir = '/tmp/cookrew-runtime'
    expect(publishedRuntimeDir('/p', facts({}, `${dir}/cookrew.sock`))).toBeNull()
    expect(publishedRuntimeDir('/p', facts({ [dir]: 0 }, `${dir}/cookrew.sock`))).toBeNull()
    expect(publishedRuntimeDir('/p', facts({ '/tmp/elsewhere': 501 }, '/tmp/elsewhere/cookrew.sock'))).toBeNull()
    expect(publishedRuntimeDir('/p', facts({ [dir]: 501 }, `${dir}/other.sock`))).toBeNull()
    expect(publishedRuntimeDir('/p', facts({ [dir]: 501 }, 'cookrew-runtime/cookrew.sock'))).toBeNull()
    expect(publishedRuntimeDir('/p', facts({ [dir]: 501 }, new Error('ENOENT')))).toBeNull()
  })

  it('is nothing on Windows, where the pointer names a pipe', () => {
    const dir = 'C:/t/cookrew-runtime'
    expect(publishedRuntimeDir('/p', facts({ [dir]: 501 }, `${dir}/cookrew.sock`, 'win32'))).toBeNull()
  })
})
