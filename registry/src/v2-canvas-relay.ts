import type { IncomingMessage, ServerResponse } from 'node:http'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import {
  createCanvasRelay as createRelay,
  type CanvasRelayDeps as RelayDeps,
  type CanvasRelayStats
} from '../../relay/src/canvas'
import type { CanvasGate, RelayCaller } from '../../relay/src/gate'
import type { RelayHub } from '../../relay/src/hub'
import { signedIn, type Signed, type V2Identity } from './v2-http'
import { createCanvasRoutes } from './v2-canvas-routes'
import type { DesktopPresence } from './v2-fleet'
import { isSandbox } from './v2-accounts'

/** The caller the MCP edge hands the relay for one exchange (mcp-edge.ts). A symbol: no request can carry it. */
export const MCP_EDGE_CALLER: unique symbol = Symbol('cookrew.mcp-edge-caller')

/**
 * THE OWNER'S OWN CANVAS RELAY, AS THE REGISTRY MOUNTS IT.
 *
 * The relay itself lives in relay/src/canvas.ts and asks every identity
 * question of a gate. This file is the registry's side of that: the gate
 * built from a v2 session (`sessionGate`), the account routes that read the
 * relay (v2-canvas-routes.ts), and the same `createCanvasRelay({v2, …})` and
 * names it always had, so server.ts and every caller are unchanged.
 */

export {
  BODY_BUDGET,
  CANVAS_BODY_MAX,
  CANVAS_CHUNK,
  CANVAS_DEVICE_HEADER,
  CANVAS_DEVICE_NAME_HEADER,
  DEVICE_NAME_MAX,
  EXCHANGES_PER_LINK,
  GUEST_EXCHANGES_PER_ROOM,
  GUEST_HEADER,
  GUEST_ROOMS_PER_ACCOUNT,
  HEAD_DEADLINE_MS,
  IDLE_DEADLINE_MS,
  LINE_QUEUE_MAX,
  LINKS_PER_ACCOUNT,
  RECEIPT_EVERY_MS,
  RELAY_ANSWER_CSP,
  RELAY_CORS_HEADERS,
  RELAY_CORS_MAX_AGE,
  RELAY_CORS_METHODS,
  allowedRequestHeaders,
  callerDeviceHeaders,
  canvasName,
  crossSite,
  headerSafeName,
  isCanvasName,
  isGuestRoute,
  isPageType,
  oneAddress,
  relayAnswerHeaders,
  wantsReceipts
} from '../../relay/src/canvas'
export type { CanvasRelayStats }

export interface CanvasRelay {
  hub: RelayHub
  /** Is this account's desktop holding a line right now? */
  live(username: string, deviceId: string): boolean
  /**
   * Every desktop of the account — online now, and when its line was
   * last seen by this process (null: not since it started).
   */
  presence(username: string): ReadonlyMap<string, DesktopPresence>
  /**
   * The account was deleted: its desktops' lines end, and when they were seen is
   * forgotten. Forgotten by name, not by `deviceIds`: a device signed out earlier
   * is on no such list, and its sighting named the account in plain text.
   */
  hangUp(username: string, deviceIds: readonly string[]): void
  /** Answered it? False when the path belongs to somebody else. */
  handle(request: IncomingMessage, response: ServerResponse, parts: string[], url: URL): boolean
  stats(): CanvasRelayStats
  stop(): void
}

export type CanvasRelayDeps = Omit<RelayDeps, 'gate'> & { v2: V2Identity }

/**
 * A verified session, as the relay needs it and no more.
 *
 * A SANDBOX REACHES ONLY ITSELF among its account's machines (v2-sandbox.ts):
 * its `machines` is its own id, so the relay refuses it the owner's others
 * with the same not-found a stranger gets. ONE EXCEPTION, sealed only: the
 * host that vouched for it (`sandbox.by`), while that host is still a trusted
 * machine of the account, by its sealed session alone. That is the road to the
 * host's Magpie; the host serves a device peer nothing but the streams it
 * chose (canvas-seal-terminus.ts: magpie, and http only on routes it allows).
 */
const hostOf = (signed: Signed): readonly string[] => {
  const by = signed.device.sandbox?.by
  const host = by === undefined ? undefined : signed.account.devices.find((device) => device.id === by)
  return host !== undefined && host.kind === 'desktop' && host.machine === true && !isSandbox(host) ? [host.id] : []
}

const callerOf = (signed: Signed | null): RelayCaller | null =>
  signed === null
    ? null
    : {
        account: signed.account.username,
        tokenDevice: signed.claims.dev,
        device: { id: signed.device.id, name: signed.device.name },
        machines: isSandbox(signed.device) ? [signed.device.id] : signed.account.devices.map((device) => device.id),
        ...(isSandbox(signed.device) ? { sealedOnlyTo: hostOf(signed) } : {}),
        session: signed.claims.jti
      }

/**
 * IS THIS CALLER A GUEST OF THAT SANDBOX, NOW? (S6) Asked when a guest's
 * exchange opens and again whenever either account's standing changes: the
 * sandbox must still list the caller's account (v2-accounts.ts · guestRoom),
 * and the caller's own device must still be on it, not a sandbox (a sandbox
 * enters nothing), under a sitting that has not ended.
 */
function guestRoomOf(v2: V2Identity, caller: RelayCaller, deviceId: string): { owner: string } | null {
  const own = v2.accounts.get(caller.account)?.devices.find((d) => d.id === caller.tokenDevice)
  if (own === undefined || isSandbox(own)) return null
  if (caller.session === undefined || !v2.accounts.isLiveSession(caller.account, caller.session)) return null
  const room = v2.accounts.guestRoom(caller.account, deviceId)
  return room === null ? null : { owner: room.owner }
}

/**
 * THE RELAY'S GATE, FROM A v2 SESSION: the exact questions the relay asked
 * of `signedIn` before it was lifted out, with the same arguments.
 */
export function sessionGate(v2: V2Identity): CanvasGate {
  return {
    // A desktop's own line: its session as a cookie or a Bearer, never a console's.
    line: (request) => callerOf(signedIn(request, v2)),
    /**
     * THE SESSION ON THE RELAY PATH: its own header, and nothing else. Not a
     * cookie (another site can make a browser send one) and not `Authorization`
     * (that is the caller's credential at the machine, and crosses unread).
     */
    caller: (request) => {
      // A person's MCP endpoint, admitted by its own token at the edge (mcp-edge.ts): set in this
      // process on the request object, never read from anything the caller sent.
      const edge = (request as IncomingMessage & { [MCP_EDGE_CALLER]?: RelayCaller })[MCP_EDGE_CALLER]
      if (edge !== undefined) return edge
      const session = request.headers[RELAY_SESSION_HEADER]
      if (typeof session !== 'string' || session === '') return null
      // The relay path is the console's as much as an app's: its kind of session is taken here.
      return callerOf(
        signedIn({ headers: { authorization: `Bearer ${session}` } } as IncomingMessage, v2, 'bearer', { console: true })
      )
    },
    isRetired: (account) => v2.accounts.isRetired(account),
    // The registry is the one that holds guest lists, so it is the one gate that admits a guest.
    guestRoom: (caller, deviceId) => guestRoomOf(v2, caller, deviceId),
    // Read at each request, as the relay always read it.
    get consoleOrigin() {
      return v2.consoleOrigin
    }
  }
}

/**
 * A COMPUTER THAT HOLDS ITS LINE IS LISTED, whether or not it has filed itself.
 * Builds up to 0.8.318 filed nothing without a certificate to name, which an
 * ordinary Windows PC cannot make: it was online here and in nobody's list. A
 * computer whose owner turned reachability off holds no line. Name only; what it
 * files itself later replaces this. A sandbox is its room's to file.
 */
function listHeldLine(v2: V2Identity, caller: RelayCaller): boolean {
  const account = v2.accounts.get(caller.account)
  const device = account?.devices.find((d) => d.id === caller.tokenDevice)
  if (account == null || device === undefined || device.kind !== 'desktop' || isSandbox(device)) return false
  if (account.desktops.some((d) => d.deviceId === device.id)) return false
  return v2.accounts.putDesktop(caller.account, device.id, { name: device.name, workspaces: [] }).ok
}

export function createCanvasRelay(deps: CanvasRelayDeps): CanvasRelay {
  const { v2, ...bounds } = deps
  const relay = createRelay({
    ...bounds,
    gate: sessionGate(v2),
    lineOpened: (caller) => {
      if (listHeldLine(v2, caller)) deps.log?.(`desktop ${caller.tokenDevice.slice(0, 8)}: listed by its line, having filed nothing`)
    }
  })
  const routes = createCanvasRoutes({ v2, lines: relay, now: deps.now ?? ((): number => Date.now()) })
  // A guest's long stream ends with the guest's standing, not after it (review M2): asked whenever an account changes.
  const unwatch = v2.accounts.watchStanding((username) => relay.recheckGuests(username))
  return {
    hub: relay.hub,
    live: (username, deviceId) => relay.live(username, deviceId),
    presence: (username) => routes.presence(username),
    hangUp: (username, deviceIds) => relay.hangUp(username, deviceIds),
    // One mount in server.ts, as before: the relay's paths and the account's
    // questions about its lines never share a path, so which asks first is moot.
    handle: (request, response, parts, url) =>
      relay.handle(request, response, parts, url) || routes.handle(request, response, parts),
    stats: () => relay.stats(),
    stop: () => {
      unwatch()
      relay.stop()
    }
  }
}
