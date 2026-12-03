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
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface IsolationInput {
  readonly env: Readonly<Record<string, string | undefined>>
  /** The live app's userData (~/Library/Application Support/cookrew). */
  readonly liveUserData: string
  /** Does this file exist (injected for tests). */
  readonly exists?: (file: string) => boolean
  /** This daemon's own entry file (entry.ts's bundle, out/daemon/index.js). */
  readonly entry?: string
}

/**
 * THE APP'S OWN DAEMON (P8: the MyGo app replaces Electron). Inside the shipped
 * Cookrew.app the daemon IS the live app: its userData and herdr are its own.
 * Its entry is then `<…>.app/Contents/Resources/app/out/daemon/index.js` (a plain
 * node's bundle: the app unpacked, scripts/mygo-graft.cjs) or, as 0.7.x shipped,
 * `<…>/Resources/app.asar/out/daemon/index.js` — places no checkout has; this
 * returns that bundle's Resources folder, or null.
 */
export function bundledResources(entry: string, platform: NodeJS.Platform = process.platform): string | null {
  const shape = entry.split(path.sep).join('/')
  const match = /^(.*\.app\/Contents\/Resources)\/app(?:\.asar)?\/out\/daemon\/index\.js$/.exec(shape)
  if (match) return match[1]
  // Windows under MyGo (native/WINDOWS.md): Cookrew.exe and cookrewd.exe beside
  // electron-builder's resources folder, the app unpacked in it (or app.asar).
  if (platform !== 'win32') return null
  const win = /^(.*\/resources)\/app(?:\.asar)?\/out\/daemon\/index\.js$/i.exec(shape)
  return win ? win[1].split('/').join(path.sep) : null
}

/**
 * The live app's userData, the one an isolated daemon must never take: where
 * Electron kept it, ~/Library/Application Support/cookrew on the Mac and
 * %APPDATA%\Cookrew on Windows (its productName; Windows does not tell case apart).
 */
export function liveUserDataOf(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === 'win32') return path.win32.join(env.APPDATA ?? path.win32.join(home, 'AppData', 'Roaming'), 'Cookrew')
  return path.join(home, 'Library', 'Application Support', 'cookrew')
}

/** Why this daemon must not boot here; empty when it may. */
export function isolationProblems(input: IsolationInput): readonly string[] {
  const exists = input.exists ?? existsSync
  const { env } = input
  const problems: string[] = []
  // The release boot (COOKREWD_RELEASE=1, set by the bundle's own launcher) is
  // the live app, and only from inside a bundle: a checkout cannot claim it.
  if (env.COOKREWD_RELEASE === '1') {
    if (input.entry !== undefined && bundledResources(input.entry) !== null) return problems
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
