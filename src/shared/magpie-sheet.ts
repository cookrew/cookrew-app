/**
 * MAGPIE'S SETTINGS, BUILT INTO COOKREW (owner 2026-11-29: "can Magpie's and
 * Magpie remote's settings page live inside Cookrew?").
 *
 * Magpie's own page (accounts, keys, groups, a Remote magpie provider) is
 * shown in a sheet of the app, in a <webview> of a session of its own, rather
 * than in a browser card on the canvas. It is Magpie's page as Magpie ships
 * it, so it never drifts from the Magpie installed; Cookrew keeps natively
 * only what is its own (the two switches, the default route, the routing
 * panel).
 *
 * The sheet's session is signed in by main, the way a card is
 * (main/magpie-card-open.ts): the page's key is a cookie main sets into this
 * session, held back from every other loopback port, and the renderer only
 * ever holds the bare address. This module is the policy both sides read:
 * which webview may carry the page, and where it may go once it is open.
 *
 * Pure: main's webview guard, the sheet and the tests read it.
 */

/** The sheet's session. Persistent, so Magpie's page keeps its own UI state between visits. */
export const SETTINGS_SHEET_PARTITION = 'persist:magpie-settings'

/** Magpie's page as main hands it out: loopback, a port, no path, query, fragment or credentials. */
const PAGE_RE = /^http:\/\/127\.0\.0\.1:(\d{2,5})\/$/

/** The port of a bare page address, or null for anything else. */
export function magpiePagePort(url: unknown): number | null {
  if (typeof url !== 'string') return null
  const m = PAGE_RE.exec(url)
  if (!m) return null
  const port = Number(m[1])
  return port > 0 && port < 65536 ? port : null
}

/**
 * Whether a webview may attach: in the sheet's session only Magpie's page, and
 * the page only there. `pass` = not the sheet's business (cards, guests).
 */
export function magpieSheetAttach(partition: string | undefined, src: string | undefined): 'magpie' | 'pass' | 'refuse' {
  if (partition !== SETTINGS_SHEET_PARTITION) return 'pass'
  return magpiePagePort(src) !== null ? 'magpie' : 'refuse'
}

const loopbackHttp = (url: string): URL | null => {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' ? u : null
  } catch {
    return null
  }
}

/**
 * Whether a navigation stays on the page it opened on: the same loopback
 * address and port. Before the first page has loaded (`current` empty or
 * about:blank) the address the sheet was attached with is the one being
 * loaded, and attaching checked it, so a loopback redirect then is the page's own.
 */
export function staysOnMagpie(current: string, next: string): boolean {
  const to = loopbackHttp(next)
  if (to === null) return false
  if (current === '' || current === 'about:blank') return true
  const from = loopbackHttp(current)
  return from !== null && from.host === to.host
}

/** Where a link the page opens goes instead: the system browser for the web, nowhere for the rest. */
export function outsideLink(url: string): string | null {
  return /^https?:\/\//i.test(url) ? url : null
}
