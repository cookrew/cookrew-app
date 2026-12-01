import { execFile } from 'node:child_process'
import type { UpdateInstaller } from './update-check'

/**
 * WHETHER THIS BUILD CAN REPLACE ITSELF, AND THE SEAM ONTO electron-updater.
 *
 * A Mac installs an update only over a build signed with a real identity, so an
 * ad hoc build must not try. The portable Windows exe has no installer to run,
 * and on Linux only an AppImage can swap itself. Everything else stays on the
 * release page (update-check.ts).
 */

export interface InstallFacts {
  readonly platform: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly execPath: string
  /** What `codesign -dvv` says about a bundle. */
  describeSignature(bundle: string): Promise<string>
}

const describeSignature = (bundle: string): Promise<string> =>
  new Promise((resolve, reject) => {
    // codesign writes its description to stderr.
    execFile('/usr/bin/codesign', ['-dvv', bundle], { timeout: 10_000 }, (error, _stdout, stderr) => (error ? reject(error) : resolve(String(stderr))))
  })

async function macSigned(facts: InstallFacts): Promise<boolean> {
  const bundle = /^(.*\.app)\/Contents\/MacOS\//.exec(facts.execPath)?.[1]
  if (!bundle) return false
  const description = await facts.describeSignature(bundle).catch(() => '')
  // Squirrel installs only a release that meets the running build's requirement.
  // Releases are team-signed under a requirement naming only the team
  // (electron-builder.yml), so any team identity, development or Developer ID,
  // accepts the next one; an ad hoc build has no Authority and stays put.
  return /^Authority=/m.test(description)
}

export async function canUpdateItself(facts: InstallFacts): Promise<boolean> {
  if (facts.platform === 'darwin') return macSigned(facts)
  if (facts.platform === 'win32') return facts.env.PORTABLE_EXECUTABLE_DIR === undefined
  return facts.env.APPIMAGE !== undefined
}

/**
 * Under the native shell (cookrewd launched by the MyGo app from its bundle),
 * the shell installs updates itself (native/core/update): main still asks
 * GitHub and publishes update:status, with no installer of its own. Only the
 * daemon's electron answers this; Electron's app never has it.
 */
export const shellInstallsUpdates = (app: unknown): boolean =>
  (app as { shellInstallsUpdates?: unknown } | null)?.shellInstallsUpdates === true

type Updater = typeof import('electron-updater').autoUpdater

/**
 * electron-updater is CommonJS with a getter for this export, which ESM cannot
 * see as a named one: in the packaged main process it hangs off `default`.
 */
export const autoUpdaterOf = (module: { autoUpdater?: Updater; default?: { autoUpdater?: Updater } }): Updater => {
  const found = module.autoUpdater ?? module.default?.autoUpdater
  if (!found) throw new Error('electron-updater has no autoUpdater')
  return found
}

/** Loaded only when asked: importing electron-updater reads the packaged app. */
const updater = async (): Promise<Updater> => {
  const autoUpdater = autoUpdaterOf(await import('electron-updater'))
  autoUpdater.autoDownload = false
  // A quit the owner chose installs what is ready; it is never a surprise restart.
  autoUpdater.autoInstallOnAppQuit = true
  return autoUpdater
}

export function electronUpdateInstaller(): UpdateInstaller {
  return {
    supported: () => canUpdateItself({ platform: process.platform, env: process.env, execPath: process.execPath, describeSignature }),
    async fetch() {
      const autoUpdater = await updater()
      const found = await autoUpdater.checkForUpdates()
      if (!found?.isUpdateAvailable) return null
      await autoUpdater.downloadUpdate()
      return found.updateInfo.version
    },
    install() {
      void updater().then((autoUpdater) => autoUpdater.quitAndInstall())
    }
  }
}
