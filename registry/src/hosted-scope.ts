import type { IncomingMessage } from 'node:http'
import type { V2Account, V2Device } from './v2-accounts'
import { sessionTokenOf, type V2Identity } from './v2-http'

/**
 * WHAT A HOSTED SANDBOX MAY ASK FOR, AND WHAT IT IS SHOWN (Cookrew Cloud).
 *
 * A hosted sandbox (V2Device.sandbox.hostedBy) is the user's own device, but
 * the VM runs on a PROVIDER's machine: whoever operates that machine can read
 * the VM's session. So that session opens the VM itself and nothing of the
 * user's account, by two locks:
 *
 *   ASK   an allow-list, checked once ahead of every route (server.ts), as a
 *         console session's is (console-scope.ts): its own boot (its desktop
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
  // Push for itself: the key, its own subscription (v2-push-routes.ts lets a sandbox take away only its own).
  ['GET', /^\/v2\/me\/push\/key$/],
  ['POST', /^\/v2\/me\/push\/subscriptions$/],
  ['DELETE', /^\/v2\/me\/push\/subscriptions\/[A-Za-z0-9_-]{22}$/]
]

/** Is this device a sandbox a provider hosts? */
export const isHosted = (device: V2Device | undefined | null): boolean => device?.sandbox?.hostedBy !== undefined

/** May a hosted sandbox ask this? `deviceId` is its own, for the routes that name one. */
export function hostedMayAsk(method: string, pathname: string, deviceId: string): boolean {
  return HOSTED_ROUTES.some(([allowed, path, own]) => {
    if (allowed !== method) return false
    const found = path.exec(pathname)
    return found !== null && (own !== true || found[1] === deviceId)
  })
}

/**
 * True when this request carries a hosted sandbox's session and asks for
 * something outside its list. The session is verified (unlike the console's
 * mark, a hosted device is a fact of the store, not of the token), and a
 * session that does not verify is left to the route, which refuses it.
 */
export function hostedScopeRefuses(v2: V2Identity, request: IncomingMessage, method: string, pathname: string): boolean {
  if (pathname === '/api/m' || pathname.startsWith('/api/m/')) return false
  const token = sessionTokenOf(request)
  if (token === null) return false
  const claims = v2.tokens.verify(token, 'session')
  if (claims === null) return false
  const device = v2.accounts.get(claims.sub)?.devices.find((d) => d.id === claims.dev)
  if (!isHosted(device)) return false
  return !hostedMayAsk(method === 'HEAD' ? 'GET' : method, pathname, claims.dev)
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
