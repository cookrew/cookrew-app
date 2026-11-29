import type { V2Account, V2Device } from './v2-accounts'

/**
 * WHAT A HOSTED SANDBOX MAY ASK FOR, AND WHAT IT IS SHOWN (Cookrew Cloud).
 *
 * A hosted sandbox (V2Device.sandbox.hostedBy) is the user's own device, but
 * the VM runs on a PROVIDER's machine: whoever operates that machine can read
 * the VM's session. So that session opens the VM itself and nothing of the
 * user's account, by locks that judge the credential EACH HOST CHOSE (a
 * review found the first version read the bearer the auth host then set
 * aside, and served the VM's cookie the owner's page):
 *
 *   SIGNED  signedIn (v2-http.ts) refuses a hosted session for anything off the
 *           list, on every host, page and route: the one place a credential
 *           becomes an identity.
 *   ASK     the same list, asked ahead of the routes once the host has chosen
 *           (server.ts, auth-host.ts · hostedOutOfScope), so the answer is a
 *           403 sandbox_device rather than a 401. As a console session's is
 *           (console-scope.ts): its own boot (its desktop
 *         record, its line and relay passes, its model pass, renewal,
 *         signing out, push for itself) and the four reads below. Everything
 *         else is 403 sandbox_device, so a route added tomorrow is refused to
 *         it until somebody decides otherwise.
 *   SHOW  /v2/me, /v2/me/devices, /v2/me/desktops and /v2/me/presence answer
 *         from `hostedView`: the account as if the VM were its only device.
 *         Its own row stays whole (the room on the VM reads its guests), and
 *         so do the username, display name, avatar and skin.
 *
 * The canvas relay already holds every sandbox to itself (v2-canvas-relay.ts
 * · callerOf), and its path reads the session from its own header, so it is
 * not judged here. A sandbox of the user's own host is not touched: its boot
 * lists the owner's desktops to find the host's Magpie.
 */

const DEVICE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

/** [method, path, and whether the path's device id must be the VM's own]. */
const HOSTED_ROUTES: readonly [method: string, path: RegExp, own?: true][] = [
  // The four reads, trimmed by hostedView.
  ['GET', /^\/v2\/me$/],
  ['GET', /^\/v2\/me\/devices$/],
  ['GET', /^\/v2\/me\/desktops$/],
  ['GET', /^\/v2\/me\/presence$/],
  // Its own desktop record and its own relay line (relay/src/canvas.ts names the line by the device id).
  ['PUT', new RegExp(`^/v2/me/desktops/(${DEVICE})$`), true],
  ['GET', new RegExp(`^/v2/canvas/link/(${DEVICE})$`), true],
  ['POST', new RegExp(`^/v2/canvas/link/(${DEVICE})$`), true],
  ['POST', new RegExp(`^/v2/canvas/link/(${DEVICE})/pass$`), true],
  // A standalone relay's pass, which names the sandbox alone (v2-relay-pass.ts), and where those relays are.
  ['POST', /^\/v2\/me\/relay-pass$/],
  ['GET', /^\/v2\/me\/relay-nodes$/],
  ['GET', /^\/v2\/relay\/keys$/],
  // Its own model pass, and the offers it is for.
  ['GET', /^\/v2\/me\/official-models$/],
  ['POST', /^\/v2\/me\/official-models$/],
  ['DELETE', /^\/v2\/me\/official-models$/],
  ['GET', /^\/v2\/providers$/],
  // Keeping its session going, and ending it.
  ['GET', /^\/v2\/sessions\/renew-nonce$/],
  ['POST', /^\/v2\/sessions\/renew$/],
  ['POST', /^\/v2\/sessions\/current$/],
  ['DELETE', /^\/v2\/sessions\/current$/],
  ['GET', /^\/v2\/keys$/],
  ['GET', /^\/v2\/keys\/models$/],
  // Push for itself: the key, its own subscription (v2-push-routes.ts lets a sandbox take away only its own).
  ['GET', /^\/v2\/me\/push\/key$/],
  ['POST', /^\/v2\/me\/push\/subscriptions$/],
  ['DELETE', /^\/v2\/me\/push\/subscriptions\/[A-Za-z0-9_-]{22}$/]
]

/** Is this device a sandbox a provider hosts? */
export const isHosted = (device: V2Device | undefined | null): boolean => device?.sandbox?.hostedBy !== undefined

/** May a hosted sandbox ask this (a request's url, query and all)? `deviceId` is its own, for the routes that name one. */
export function hostedMayAsk(method: string, url: string, deviceId: string): boolean {
  const pathname = url.split('?')[0]
  const asked = method === 'HEAD' ? 'GET' : method
  return HOSTED_ROUTES.some(([allowed, path, own]) => {
    if (allowed !== asked) return false
    const found = path.exec(pathname)
    return found !== null && (own !== true || found[1] === deviceId)
  })
}

/**
 * THE ACCOUNT AS A HOSTED SANDBOX SEES IT: itself as the only device and the
 * only desktop, its own sittings, and no factors, rescue codes, links or
 * email. Any other device's account is answered as it is.
 */
export function hostedView(account: V2Account, device: V2Device): V2Account {
  if (!isHosted(device)) return account
  return {
    ...account,
    devices: account.devices.filter((d) => d.id === device.id),
    desktops: account.desktops.filter((d) => d.deviceId === device.id),
    sessions: account.sessions.filter((s) => s.dev === device.id),
    recovery: [],
    links: [],
    email: null
  }
}
