/**
 * THE FOLDERS THIS COMPUTER SHARES WITH ITS OWN DEVICES (owner, 2026-11-23).
 *
 * A workspace's directories are shared already: that is where agents write. The
 * owner may name MORE folders — a documents folder, a media library — and this
 * computer then answers for them the way a NAS would: a device lists them and
 * reads their files over the sealed link, and renders or saves locally.
 *
 * WHAT IS SHARED IS THE OWNER'S TO SAY, never a client's: the list lives on this
 * computer (`~/.cookrew/shared-roots.json`), a device can only ask for a path
 * INSIDE one of these roots, and the path is resolved (links followed) before it
 * is answered. A root is not "the disk": it is one folder, named by the person
 * whose files they are.
 */

export interface SharedRootsFile {
  /** Absolute paths, as the owner typed them. Relative or empty entries are ignored. */
  readonly roots?: readonly unknown[]
}

/** The main process reads these rules; a page has no `process`, and gets the POSIX ones. */
const ON_WINDOWS = typeof process !== 'undefined' && process.platform === 'win32'

/**
 * An absolute path, as this computer writes one. Everywhere that is `/…`; on
 * Windows it is also a drive (`C:\…`, `C:/…`) or a share (`\\server\…`), the
 * way its workspace directories and the owner's folders are spelled there. A device
 * path (`\\?\…`, `\\.\…`) is no folder a person shares.
 */
export function absoluteRoot(value: string, windows = ON_WINDOWS): boolean {
  if (value.startsWith('/')) return true
  return windows && (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/?.]/.test(value))
}

/** The file's shape, kept simple on purpose: a person may write it by hand. */
export function parseSharedRoots(raw: unknown, windows = ON_WINDOWS): string[] {
  const list = (raw as SharedRootsFile | null | undefined)?.roots
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    const value = entry.trim()
    if (!absoluteRoot(value, windows)) continue
    if (!out.includes(value)) out.push(value)
  }
  return out
}

/** Workspace directories first (they are always shared), then the owner's own, once each. */
export function sharedRoots(workspaceDirs: readonly string[], granted: readonly string[], windows = ON_WINDOWS): string[] {
  const out: string[] = []
  for (const dir of [...workspaceDirs, ...granted]) {
    if (typeof dir !== 'string' || dir.trim() === '' || !absoluteRoot(dir, windows)) continue
    if (!out.includes(dir)) out.push(dir)
  }
  return out
}

/**
 * A path a device asked for, as a relative path inside a root; null when it could
 * leave it. On Windows a backslash separates too, a `:` names a drive or a file's
 * hidden stream, and a part of only dots is `..` once Windows trims it.
 */
export function safeRelative(asked: string, windows = ON_WINDOWS): string | null {
  if (typeof asked !== 'string') return null
  if (asked.includes('\0')) return null
  const parts = asked.split(windows ? /[\\/]/ : '/').filter((part) => part !== '' && part !== '.')
  if (parts.some((part) => part === '..')) return null
  if (windows && parts.some((part) => part.includes(':') || /^[. ]+$/.test(part))) return null
  return parts.join('/')
}

/** Is this resolved path inside that resolved root? `sep` is the one the resolved paths use (path.sep). */
export function inside(root: string, file: string, sep = '/'): boolean {
  const clean = root.endsWith(sep) ? root : `${root}${sep}`
  return file === root || file.startsWith(clean)
}
