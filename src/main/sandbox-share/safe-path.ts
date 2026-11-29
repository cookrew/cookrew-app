import path from 'node:path'

/**
 * A PATH FROM AN ARCHIVE OR A PATCH, RELATIVE TO THE SHARED FOLDER. Read on
 * both sides from bytes the other side sent, so nothing is assumed: no
 * absolute path, no drive, no `..`, nothing under a `.git` folder (any case:
 * the Mac's disk does not tell `.GIT` from `.git`), no NUL. `a/./b` and `a//b`
 * read as `a/b`.
 */

export const PATH_MAX = 4096

/** The path made plain; null when it may not be written. */
export function safeRelativePath(raw: string): string | null {
  if (raw === '' || raw.length > PATH_MAX || raw.includes('\0')) return null
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) return null
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.length === 0) return null
  if (parts.some((part) => part === '..' || part.toLowerCase() === '.git')) return null
  return parts.join('/')
}

/** `relative` under `root`, checked once more after resolving; null if it would land outside. */
export function insideRoot(root: string, relative: string): string | null {
  const base = path.resolve(root)
  const target = path.resolve(base, relative)
  return target.startsWith(`${base}${path.sep}`) ? target : null
}
