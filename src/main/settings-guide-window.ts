import path from 'node:path'
import { app, BrowserWindow, ipcMain, nativeImage, screen, shell, type IpcMainEvent, type NativeImage } from 'electron'
import { GUIDE, GUIDE_SIZE, guideHtml, guidePlace, type GuidePane } from './settings-guide'

/**
 * THE GUIDE'S WINDOW (settings-guide.ts says what it shows). One at a time:
 * asking for another page moves it there. It floats above System Settings,
 * offers the app itself to drag (`startDrag` of the .app bundle, which the
 * Privacy lists take as an added row), and closes once `granted` says yes.
 */

export interface SettingsGuideDeps {
  /** The preload that gives the panel its three acts. */
  readonly preload: string
  /** The app's icon as a PNG, to show and to drag. */
  readonly iconPath: string
  /** Is that page's switch on now; null when it cannot be told (notifications). */
  readonly granted: (pane: GuidePane) => boolean | null
  /** A test notification, from the panel. */
  readonly test: () => void
}

export interface SettingsGuide {
  open: (pane: GuidePane) => Promise<void>
  close: () => void
}

/** electron-builder.yml · appId: the page's address names the app by it. */
const BUNDLE_ID = 'dev.cookrew.app'
const WATCH_MS = 1000
/** The guide gives up watching after this long; the panel stays until closed. */
const WATCH_FOR_MS = 10 * 60_000

/** The running app's bundle: /Applications/Cookrew.app, or Electron.app in development. */
export const bundlePath = (): string => path.resolve(app.getPath('exe'), '..', '..', '..')

export function createSettingsGuide(deps: SettingsGuideDeps): SettingsGuide {
  let win: BrowserWindow | null = null
  let watch: ReturnType<typeof setInterval> | null = null
  let icon: NativeImage | null = null

  const stopWatch = (): void => {
    if (watch !== null) clearInterval(watch)
    watch = null
  }
  const close = (): void => {
    stopWatch()
    if (win && !win.isDestroyed()) win.close()
    win = null
  }
  // The app's own PNG (extraResources), never app.getFileIcon: on macOS 27 that call
  // brings Electron 42 down with a SIGTRAP (found 2026-11-29).
  const iconOf = async (): Promise<NativeImage> => {
    if (icon) return icon
    const image = nativeImage.createFromPath(deps.iconPath)
    icon = image.isEmpty() ? nativeImage.createEmpty() : image
    return icon
  }
  const fromPanel = (event: IpcMainEvent): boolean => win !== null && !win.isDestroyed() && event.sender === win.webContents

  ipcMain.on('guide:drag', (event) => {
    if (!fromPanel(event)) return
    void iconOf().then((image) => {
      try {
        event.sender.startDrag({ file: bundlePath(), icon: image.isEmpty() ? image : image.resize({ width: 64, height: 64 }) })
      } catch (error) {
        console.error('The guide could not start a drag:', error)
      }
    })
  })
  ipcMain.on('guide:close', (event) => {
    if (fromPanel(event)) close()
  })
  ipcMain.on('guide:test', (event) => {
    if (fromPanel(event)) deps.test()
  })

  const show = async (pane: GuidePane): Promise<void> => {
    const image = await iconOf()
    const face = image.isEmpty() ? null : image.resize({ width: 80, height: 80 }).toDataURL()
    const work = screen.getPrimaryDisplay().workArea
    const at = guidePlace(work)
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        ...GUIDE_SIZE,
        ...at,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        show: false,
        transparent: false,
        hasShadow: true,
        webPreferences: { preload: deps.preload, contextIsolation: true, sandbox: true, nodeIntegration: false }
      })
      // Above System Settings, which takes the front as it opens.
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      win.on('closed', () => {
        stopWatch()
        win = null
      })
    }
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(guideHtml(pane, face))}`)
    win.showInactive()
  }

  return {
    async open(pane) {
      try {
        await shell.openExternal(GUIDE[pane].url(BUNDLE_ID))
        if (process.platform !== 'darwin') return
        await show(pane)
        stopWatch()
        const since = Date.now()
        watch = setInterval(() => {
          if (Date.now() - since > WATCH_FOR_MS) return stopWatch()
          // Switched on: the panel's work is done.
          if (deps.granted(pane) === true) close()
        }, WATCH_MS)
      } catch (error) {
        console.error('The System Settings guide could not open:', error)
      }
    },
    close
  }
}
