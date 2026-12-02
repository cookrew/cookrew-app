/**
 * THE STATE ROOT: where this instance keeps what makes it THIS instance on the account —
 * its account.json and session, its machine keys, its workspaces, its agents' registry,
 * the keys its callers use, its socket — `~/.cookrew` for the app in use.
 *
 * One machine runs two Cookrews, each with its own account: the app in use, and the side
 * copy beside it (`native/connect_desktop.go` · sideBundle, identifier …app.side). Those
 * two may not share the root, or signing in to one would sign in to both and their
 * workspaces would be one book. So the root is asked for, never spelled:
 *
 *   COOKREW_HOME   this instance's root, set by whatever launched the daemon — the side
 *                  copy gives its own (`~/Library/Application Support/cookrew-side/cookrew`),
 *                  the app in use leaves it unset, which is `~/.cookrew`, as every build
 *                  before this one had it.
 *
 * HOME stays the person's real home: the agents keep their own logins, git and ssh.
 */
import { homedir } from 'node:os'
import path from 'node:path'

export const COOKREW_HOME_ENV = 'COOKREW_HOME'

/** The state root of this instance: `COOKREW_HOME`, else `~/.cookrew`. */
export function cookrewHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[COOKREW_HOME_ENV]
  return override && override.length > 0 ? path.resolve(override) : path.join(homedir(), '.cookrew')
}
