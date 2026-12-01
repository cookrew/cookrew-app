// Electron's half of the share poster (poster-ipc.ts holds the rules).
import { app, clipboard, dialog, nativeImage, ShareMenu, type BrowserWindow } from 'electron'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { PosterDeps } from './poster-ipc'

/**
 * THE SHARED PICTURES ARE NOT KEPT. A share writes the whole conversation to a
 * scratch file for the share menu to read; one folder, swept on launch and at
 * quit, so they do not accumulate in the temp directory after the app closes.
 */
const SCRATCH = 'cookrew-share'

function sweepScratch(): void {
  void rm(path.join(app.getPath('temp'), SCRATCH), { recursive: true, force: true }).catch(() => undefined)
}

let sweeping = false

export function electronPosterDeps(window: () => BrowserWindow | null): PosterDeps {
  const home = homedir()
  if (!sweeping) {
    sweeping = true
    sweepScratch()
    app.on('before-quit', sweepScratch)
  }
  return {
    platform: process.platform,
    copyPng: (png) => {
      const image = nativeImage.createFromBuffer(png)
      // A truncated body can pass the signature check and decode to nothing.
      if (image.isEmpty()) return false
      clipboard.writeImage(image)
      return true
    },
    pickSavePath: async (fileName) => {
      const owner = window()
      const options = {
        title: 'Save the picture',
        defaultPath: path.join(app.getPath('downloads'), fileName),
        filters: [{ name: 'PNG picture', extensions: ['png'] }]
      }
      const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
      return picked.canceled || !picked.filePath ? null : picked.filePath
    },
    writeFile: (target, data) => writeFile(target, data),
    // One folder, one file per name: a share menu reads the file after the call returns.
    scratchPath: async (fileName) => {
      const dir = path.join(app.getPath('temp'), SCRATCH)
      await mkdir(dir, { recursive: true })
      return path.join(dir, fileName)
    },
    shareFile: (target) => {
      const owner = window()
      const menu = new ShareMenu({ filePaths: [target] })
      menu.popup(owner ? { window: owner } : {})
    },
    display: (target) => (target.startsWith(home + path.sep) ? `~${target.slice(home.length)}` : target)
  }
}
