/**
 * Is a call from the owner's own window? The owner checks for main's IPC
 * handlers, which the MyGo app reaches over the owner link (daemon/electron-shim
 * builds the owner event these are asked about).
 *
 * The owner's grant surface that used to live here (OwnerGrant: enrol, revoke,
 * export) was the React renderer's and went with it; agent-export.ts is the
 * record the call gate reads, and tests/grant-surface-shape.test.ts still keeps
 * every listener away from its writers.
 */

/**
 * THE WINDOW CAN BE NAVIGATED, AND ITS PRELOAD GOES WITH IT. isOwnerSender
 * proves the sender is the owner's window, not that the owner's page is in it:
 * a link followed in a note would load a stranger's page into that same top
 * frame with the same bridge. So a surface that matters also asks what the
 * frame shows. On a dev server the origin is the page; on disk, the file.
 */
export function isOwnerPage(frameUrl: string | undefined, appUrl: string | null): boolean {
  if (typeof frameUrl !== 'string' || appUrl === null) return false
  try {
    const frame = new URL(frameUrl)
    const app = new URL(appUrl)
    if (frame.protocol !== app.protocol) return false
    return frame.protocol === 'file:' ? frame.pathname === app.pathname : frame.origin === app.origin
  } catch {
    return false
  }
}

/**
 * Is this IPC sender the owner's own window, top frame?
 *
 * The app renders content it does not trust. A browser card hosts arbitrary
 * pages; an install page comes from a registry; a preset can ship a URL. If any
 * of those can reach this channel then "owner-only IPC" is the listener hole
 * wearing different clothes — the grant would be reachable by whoever the owner
 * happened to browse to.
 *
 * So the check is positive: the sender must BE the main window's webContents,
 * and the frame must be the TOP frame — an iframe inside the owner's own page
 * is still not the owner. Anything else is refused, including a sender this
 * function cannot identify, because an unidentifiable sender on the surface
 * that decides who reaches the internet is not a tie to break generously.
 */
export function isOwnerSender(
  sender: unknown,
  senderFrame: { parent: unknown } | null | undefined,
  ownerWebContents: unknown
): boolean {
  if (ownerWebContents === undefined || ownerWebContents === null) return false
  if (sender !== ownerWebContents) return false
  // No frame at all means it could not be proven to be the top one.
  if (!senderFrame) return false
  return senderFrame.parent === null
}
