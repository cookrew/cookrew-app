import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'

/**
 * HOW THE `cookrew` CLI REACHES THIS APP, on a given OS: the one place that
 * says so, for the app (socket-server.ts) and for the tests that exercise the
 * transport.
 *
 * macOS and Linux: a Unix-domain socket, claimed without stealing it
 * (socket-claim.ts). Windows under the native (MyGo) app: a named pipe
 * (cliPipeName), which the app narrows to this user before anything is told
 * of it (native/core/daemon · NarrowPipe). Windows under Electron: NOTHING, as
 * before — no socket file to bind or hard-link and no pipe it can make this
 * user's alone — so that app serves no CLI there and says why.
 */
export type CliTransport =
  | { readonly kind: 'unix-socket' }
  | { readonly kind: 'named-pipe' }
  | { readonly kind: 'none'; readonly reason: string }

export const CLI_NOT_ON_WINDOWS =
  'The cookrew CLI is not available on Windows yet: the app serves it over a Unix-domain socket, and has no Windows transport.'

/** mygo: this process is cookrewd under the native app (windows-panes.ts · runsAsDaemon). */
export function cliTransport(platform: NodeJS.Platform = process.platform, mygo = false): CliTransport {
  if (platform !== 'win32') return { kind: 'unix-socket' }
  return mygo ? { kind: 'named-pipe' } : { kind: 'none', reason: CLI_NOT_ON_WINDOWS }
}

/**
 * The CLI's named pipe on Windows: named for this user's runtime dir, spelled
 * out (realpath: no 8.3 short names) and lower-cased as Windows compares paths,
 * so the daemon and the CLI (cli/cookrew.mjs · guessedSocket, the same rule)
 * name the same pipe, and a sandbox's daemon (its own TEMP) its own.
 */
export function cliPipeName(runtimeDir: string): string {
  let dir = runtimeDir
  try {
    dir = realpathSync.native(runtimeDir)
  } catch {
    // Not there (yet): as given.
  }
  const id = createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16)
  return `\\\\.\\pipe\\cookrew-cli-${id}`
}
