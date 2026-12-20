import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * WHERE THE SOCKET AND THE CLI LIVE. Fixed, not per process, so a session's baked
 * paths stay valid across restarts.
 *
 * On macOS the temp dir is the user's own. On Linux it is /tmp, shared: a second
 * user hit EACCES on the first's dir and got a black screen (round 2, bug 13). So
 * Linux gets a dir per user, except for the user who already owns the old one:
 * their panes have that path baked in. In a shared tmp a name can be planted, so
 * a per-user dir somebody else holds is a stop, not a dir to use.
 */

export interface RuntimeDirFacts {
  tmp: string
  platform: string
  /** Null where the platform has no uid. */
  uid: number | null
  /** Who owns this path; null when it does not exist. */
  ownerOf: (dir: string) => number | null
}

export function runtimeDirFor({ tmp, platform, uid, ownerOf }: RuntimeDirFacts): string {
  const shared = path.join(tmp, 'cookrew-runtime')
  if (platform !== 'linux' || uid === null || ownerOf(shared) === uid) return shared
  const own = `${shared}-${uid}`
  const owner = ownerOf(own)
  if (owner !== null && owner !== uid) throw Object.assign(new Error(`${own} belongs to another user`), { code: 'EACCES', path: own })
  return own
}

/** Who owns a path, a link as itself: a planted link must not borrow its target's owner. Null when absent. */
export function ownerOf(dir: string): number | null {
  try {
    return lstatSync(dir).uid
  } catch {
    return null
  }
}

/**
 * The runtime dir the app published last time (~/.cookrew/socket names its
 * socket), when it is still there and still this user's. The temp dir comes
 * from TMPDIR, and that is whoever launched the app's (an agent's shell points
 * it at its own scratch dir): a launch with another TMPDIR moved the socket
 * out from under every running pane, and each `cookrew` there failed with
 * ENOENT. Keeping the published dir keeps their baked path valid. A test run
 * with its own HOME has its own pointer, so it stays apart as before.
 */
export function publishedRuntimeDir(
  pointer: string,
  { platform, uid, ownerOf: owner, read = (file) => readFileSync(file, 'utf8') }: Omit<RuntimeDirFacts, 'tmp'> & { read?: (file: string) => string }
): string | null {
  if (platform === 'win32') return null
  let socket: string
  try {
    socket = read(pointer).trim()
  } catch {
    return null
  }
  if (!path.isAbsolute(socket) || path.basename(socket) !== 'cookrew.sock') return null
  const dir = path.dirname(socket)
  if (!path.basename(dir).startsWith('cookrew-runtime')) return null
  const holder = owner(dir)
  if (holder === null || (uid !== null && holder !== uid)) return null
  return dir
}
