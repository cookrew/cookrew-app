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

/** A verified session, as the relay needs it and no more. */
const callerOf = (signed: Signed | null): RelayCaller | null =>
  signed === null
    ? null
    : {
        account: signed.account.username,
        tokenDevice: signed.claims.dev,
        device: { id: signed.device.id, name: signed.device.name },
        machines: signed.account.devices.map((device) => device.id)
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
      const session = request.headers[RELAY_SESSION_HEADER]
      if (typeof session !== 'string' || session === '') return null
      // The relay path is the console's as much as an app's: its kind of session is taken here.
      return callerOf(
        signedIn({ headers: { authorization: `Bearer ${session}` } } as IncomingMessage, v2, 'bearer', { console: true })
      )
    },
    isRetired: (account) => v2.accounts.isRetired(account),
    // Read at each request, as the relay always read it.
    get consoleOrigin() {
      return v2.consoleOrigin
    }
  }
}

export function createCanvasRelay(deps: CanvasRelayDeps): CanvasRelay {
  const { v2, ...bounds } = deps
  const relay = createRelay({ ...bounds, gate: sessionGate(v2) })
  const routes = createCanvasRoutes({ v2, lines: relay, now: deps.now ?? ((): number => Date.now()) })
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
    stop: () => relay.stop()
  }
}
