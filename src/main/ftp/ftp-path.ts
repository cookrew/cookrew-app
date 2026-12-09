/**
 * PATHS IN THE FTP TREE (ftp-server.ts). The tree is virtual: `/` holds the
 * machine's workspaces, each a folder of its file artifacts. A path is read
 * against the session's folder and kept inside `/`: `..` at the top stays at
 * the top, nothing names a place on the disk.
 */

/** A name a segment may be: no separators, no NUL, not `.` or `..`, at most 255 bytes. */
export function isPlainName(name: string): boolean {
  return (
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    !/[/\\\0\r\n]/.test(name) &&
    Buffer.byteLength(name, 'utf8') <= 255
  )
}

/** `arg` read from `cwd`, as segments under `/`; null for a name no tree may hold. */
export function resolvePath(cwd: readonly string[], arg: string): string[] | null {
  const start = arg.startsWith('/') ? [] : [...cwd]
  for (const part of arg.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      start.pop()
      continue
    }
    if (!isPlainName(part)) return null
    start.push(part)
  }
  return start
}

/** Segments as the client is shown them: `/`, `/my-space`, `/my-space/app.apk`. */
export const shownPath = (segments: readonly string[]): string => `/${segments.join('/')}`

/** A path in a 257 reply: inner quotes doubled (RFC 959 §7). */
export const quotedPath = (segments: readonly string[]): string => `"${shownPath(segments).replace(/"/g, '""')}"`
