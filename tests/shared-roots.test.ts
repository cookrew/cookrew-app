import { describe, expect, it } from 'vitest'
import { inside, parseSharedRoots, safeRelative, sharedRoots } from '../src/shared/shared-roots'

describe('the owner’s shared folders', () => {
  it('are absolute paths, once each, and nothing else', () => {
    expect(parseSharedRoots({ roots: ['/Users/x/Documents', '/Users/x/Documents', 'relative', '', 7, null, '/Users/x/Media'] }))
      .toEqual(['/Users/x/Documents', '/Users/x/Media'])
    expect(parseSharedRoots({ roots: 'nope' })).toEqual([])
    expect(parseSharedRoots(null)).toEqual([])
  })

  it('include the workspace’s own directories first', () => {
    expect(sharedRoots(['/w/one', '/w/two'], ['/Users/x/Documents', '/w/one']))
      .toEqual(['/w/one', '/w/two', '/Users/x/Documents'])
  })

  it('are spelled the way Windows writes them on Windows: a drive or a share, and only there', () => {
    const typed = ['C:\\Users\\x\\Documents', 'D:/Media', '\\\\nas\\photos', '/Users/x/Media', 'C:relative', 'Documents']
    expect(parseSharedRoots({ roots: typed }, true)).toEqual(['C:\\Users\\x\\Documents', 'D:/Media', '\\\\nas\\photos', '/Users/x/Media'])
    expect(parseSharedRoots({ roots: typed }, false)).toEqual(['/Users/x/Media'])
    // Device paths are not folders a person shares: a share is \\\\server\\name.
    expect(parseSharedRoots({ roots: ['\\\\?\\C:\\x', '\\\\.\\PhysicalDrive0', '\\\\.\\pipe\\x'] }, true)).toEqual([])
    expect(sharedRoots(['C:\\work'], ['C:\\work', 'E:\\Media'], true)).toEqual(['C:\\work', 'E:\\Media'])
    expect(sharedRoots(['C:\\work'], [], false)).toEqual([])
  })
})

describe('a path a device asks for', () => {
  it('is relative, with . and empty parts dropped', () => {
    expect(safeRelative('a/b.txt')).toBe('a/b.txt')
    expect(safeRelative('/a//b/./c.txt')).toBe('a/b/c.txt')
    expect(safeRelative('')).toBe('')
  })

  it('is refused when it could leave the root', () => {
    expect(safeRelative('../etc/passwd')).toBeNull()
    expect(safeRelative('a/../../etc/passwd')).toBeNull()
    expect(safeRelative('a\0b')).toBeNull()
  })

  it('on Windows, is split at either slash and refused when a part could leave the root or name a stream', () => {
    expect(safeRelative('sub\\a.txt', true)).toBe('sub/a.txt')
    expect(safeRelative('..\\..\\secret.txt', true)).toBeNull()
    expect(safeRelative('a\\..\\..\\x', true)).toBeNull()
    expect(safeRelative('C:secret.txt', true)).toBeNull()
    expect(safeRelative('a.txt:hidden', true)).toBeNull()
    expect(safeRelative('...', true)).toBeNull()
    // Elsewhere a backslash is a letter of a name.
    expect(safeRelative('a\\b.txt', false)).toBe('a\\b.txt')
  })

  it('is checked against the resolved root', () => {
    expect(inside('/Users/x/Documents', '/Users/x/Documents/a.txt')).toBe(true)
    expect(inside('/Users/x/Documents', '/Users/x/Documents')).toBe(true)
    expect(inside('/Users/x/Documents', '/Users/x/Documentsx')).toBe(false)
    expect(inside('/Users/x/Documents', '/Users/x/Other/a.txt')).toBe(false)
  })

  it('is checked with the separator the resolved paths use', () => {
    expect(inside('C:\\Users\\x\\Documents', 'C:\\Users\\x\\Documents\\a.txt', '\\')).toBe(true)
    expect(inside('C:\\Users\\x\\Documents', 'C:\\Users\\x\\Documentsx\\a.txt', '\\')).toBe(false)
    expect(inside('C:\\', 'C:\\a.txt', '\\')).toBe(true)
    // A backslash is no separator on POSIX: a sibling named `Documents\x` is not inside.
    expect(inside('/Users/x/Documents', '/Users/x/Documents\\x')).toBe(false)
  })
})
