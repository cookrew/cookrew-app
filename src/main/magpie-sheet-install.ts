/**
 * THE MAGPIE SHEET'S WEBVIEW, KEPT TO MAGPIE'S PAGE (shared/magpie-sheet.ts).
 *
 *   attach   in the sheet's session only Magpie's bare loopback page, with no
 *            preload and no Node: the page is Magpie's, never this app's
 *   open     it stays on that address and port; a link elsewhere opens in the
 *            system browser, a popup never opens in the app
 *
 * The session's cookie is held back from every other loopback port by main's
 * guard (index.ts magpieSession.guardPartition), so a page it was sent to on
 * another port would get no key either.
 */
import { session, shell, type WebContents } from 'electron'
import { SETTINGS_SHEET_PARTITION, magpieSheetAttach, outsideLink, staysOnMagpie } from '../shared/magpie-sheet'

/** Is this webContents the Magpie sheet's page (its session is the sheet's). */
function isMagpieSheet(contents: WebContents): boolean {
  return contents.session === session.fromPartition(SETTINGS_SHEET_PARTITION)
}

const openOutside = (url: string): void => {
  const link = outsideLink(url)
  if (link !== null) void shell.openExternal(link)
}

/** Per window that may hold webviews: the sheet's session takes Magpie's page and nothing else. */
export function guardMagpieSheetWebviews(contents: WebContents): void {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    const verdict = magpieSheetAttach(params.partition, params.src)
    if (verdict === 'refuse') {
      event.preventDefault()
      return
    }
    if (verdict !== 'magpie') return
    delete webPreferences.preload
    webPreferences.contextIsolation = true
    webPreferences.nodeIntegration = false
    webPreferences.sandbox = true
  })
  contents.on('did-attach-webview', (_event, guest) => {
    if (!isMagpieSheet(guest)) return
    const keep = (event: Electron.Event, url: string): void => {
      if (staysOnMagpie(guest.getURL(), url)) return
      event.preventDefault()
      openOutside(url)
    }
    guest.on('will-navigate', keep)
    guest.on('will-redirect', keep)
    guest.setWindowOpenHandler(({ url }) => {
      openOutside(url)
      return { action: 'deny' }
    })
  })
}
