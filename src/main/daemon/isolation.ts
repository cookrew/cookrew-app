/**
 * WHEN cookrewd MAY BOOT (D0 of the move off Electron).
 *
 * The daemon is the whole main process. If it can reach the live herdr
 * session (its name is hard-coded) or shares the live app's userData, it can
 * take the live app's session claim and reap its panes: a second instance
 * once closed 56 of them. Until the daemon replaces the app for real, it boots
 * only when it is provably on its own: its own userData, and no herdr on its
 * PATH. Pure, so the rule is tested without booting anything.
 */
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

export interface IsolationInput {
  readonly env: Readonly<Record<string, string | undefined>>
  /** The live app's userData (~/Library/Application Support/cookrew). */
  readonly liveUserData: string
  /** Does this file exist (injected for tests). */
  readonly exists?: (file: string) => boolean
  /** This daemon's own entry file (entry.ts's bundle, out/daemon/index.js). */
  readonly entry?: string
  /** The system (process.platform; injected for tests). */
  readonly platform?: NodeJS.Platform
}

/** A regular file is there (a folder or nothing is not). */
const fileAt = (file: string): boolean => statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

/**
 * THE APP'S OWN DAEMON (P8: the MyGo app replaces Electron). Inside the shipped
 * Cookrew.app the daemon IS the live app: its userData and herdr are its own.
 * Its entry is then `<…>.app/Contents/Resources/app/out/daemon/index.js` (a plain
 * node's bundle: the app unpacked, scripts/mygo-graft.cjs) or, as 0.7.x shipped,
 * `<…>/Resources/app.asar/out/daemon/index.js` — places no checkout has; this
 * returns that bundle's Resources folder, or null.
 *
 * On Linux the shipped app is a folder (scripts/mygo-graft-linux.cjs): the entry is
 * `<dir>/resources/app/out/daemon/index.js` with the daemon's node at `<dir>/cookrewd`.
 * A checkout's resources/ holds no app/, and no cookrewd beside it, so the runtime's
 * presence is part of the answer there.
 */
export function bundledResources(entry: string, platform: NodeJS.Platform = process.platform, isFile: (file: string) => boolean = fileAt): string | null {
  const posix = entry.split(path.sep).join('/')
  const match = /^(.*\.app\/Contents\/Resources)\/app(?:\.asar)?\/out\/daemon\/index\.js$/.exec(posix)
  if (match) return match[1]
  // Windows under MyGo (native/WINDOWS.md): Cookrew.exe and cookrewd.exe beside
  // electron-builder's resources folder, the app unpacked in it (or app.asar).
  if (platform === 'win32') {
    const win = /^(.*\/resources)\/app(?:\.asar)?\/out\/daemon\/index\.js$/i.exec(posix)
    return win ? win[1].split('/').join(path.sep) : null
  }
  if (platform !== 'linux') return null
  const folder = /^(.*)\/resources\/app\/out\/daemon\/index\.js$/.exec(posix)
  // A file, as native/core/daemon · linuxBundleOf asks: a folder by that name is no runtime.
  if (!folder || !isFile(`${folder[1]}/cookrewd`)) return null
  return `${folder[1]}/resources`
}

/**
 * The live app's userData, which only the bundle's own daemon may use: where Electron
 * kept it — ~/Library/Application Support/cookrew on the Mac, %APPDATA%\Cookrew on
 * Windows (its productName; Windows does not tell case apart), $XDG_CONFIG_HOME/cookrew
 * (~/.config/cookrew) on Linux, as Electron reads XDG.
 */
export function liveUserDataOf(platform: NodeJS.Platform, home: string, env: Readonly<Record<string, string | undefined>>): string {
  if (platform === 'win32') return path.win32.join(env.APPDATA ?? path.win32.join(home, 'AppData', 'Roaming'), 'Cookrew')
  if (platform !== 'linux') return path.join(home, 'Library', 'Application Support', 'cookrew')
  const config = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config')
  return path.join(config, 'cookrew')
}

/** Why this daemon must not boot here; empty when it may. */
export function isolationProblems(input: IsolationInput): readonly string[] {
  const exists = input.exists ?? existsSync
  const { env } = input
  const problems: string[] = []
  // The release boot (COOKREWD_RELEASE=1, set by the bundle's own launcher) is
  // the live app, and only from inside a bundle: a checkout cannot claim it.
  if (env.COOKREWD_RELEASE === '1') {
    if (input.entry !== undefined && bundledResources(input.entry, input.platform ?? process.platform, input.exists ?? fileAt) !== null) return problems
    problems.push('COOKREWD_RELEASE is set outside Cookrew.app: only the bundle\'s own daemon runs as the live app')
    return problems
  }
  const userData = env.COOKREWD_USER_DATA
  if (!userData) {
    problems.push('COOKREWD_USER_DATA is not set: the daemon would share the live app\'s userData')
  } else if (path.resolve(userData) === path.resolve(input.liveUserData)) {
    problems.push('COOKREWD_USER_DATA is the live app\'s own userData')
  }
  if (env.COOKREWD_ALLOW_HERDR !== '1') {
    const reachable = (env.PATH ?? '')
      .split(path.delimiter)
      .filter((dir) => dir.length > 0)
      .map((dir) => path.join(dir, 'herdr'))
      .filter((file) => exists(file))
    if (reachable.length > 0) problems.push(`herdr is reachable on PATH (${reachable.join(', ')}): the live fleet's session could be taken`)
    if (env.HERDR_SOCKET_PATH || env.HERDR_SESSION) problems.push('HERDR_SOCKET_PATH or HERDR_SESSION is set: the daemon would speak to a live herdr')
  }
  return problems
}
