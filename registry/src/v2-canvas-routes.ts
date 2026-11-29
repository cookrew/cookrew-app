import type { IncomingMessage, ServerResponse } from 'node:http'
import { decodeSegment } from '../../relay/src/canvas'
import { refuse, signedIn, v2Json, type V2Identity } from './v2-http'
import { fleetPresence, type DesktopPresence } from './v2-fleet'
import { hostedView } from './hosted-scope'

/**
 * WHAT THE ACCOUNT PAGE ASKS ABOUT ITS OWN MACHINES' LINES.
 *
 * Questions about an account (its desktops, its fleet's standing), not about
 * moving frames, so they stay with the registry while the relay itself is
 * lifted out (relay/src/canvas.ts). They read the relay only for the two facts
 * it alone knows: is a line held, and when was it last seen.
 */

/** The relay's half of these answers. */
export interface CanvasLines {
  live(username: string, deviceId: string): boolean
  seenAt(username: string, deviceId: string): number | null
  readonly linksPerAccount: number
}

export interface CanvasRoutes {
  /**
   * Every desktop of the account — online now, and when its line was
   * last seen by this process (null: not since it started).
   */
  presence(username: string): Map<string, DesktopPresence>
  /** Answered it? False when the path is not one of these. */
  handle(request: IncomingMessage, response: ServerResponse, parts: string[]): boolean
}

export function createCanvasRoutes(deps: { v2: V2Identity; lines: CanvasLines; now: () => number }): CanvasRoutes {
  const { v2, lines } = deps

  /**
   * IS THAT MAC HOLDING A LINE? The one fact the picker cannot find out for
   * itself: a relay session is not something a page can probe without opening
   * one. Answered only about the reader's OWN desktops, and 404 for anything
   * else — an endpoint that said "not live" for a stranger's device id would
   * be a way to ask whether that device exists.
   */
  const relayStatus = (request: IncomingMessage, response: ServerResponse, raw: string): void => {
    const signed = signedIn(request, v2)
    if (signed === null) {
      refuse(response, 401, 'unauthenticated')
      return
    }
    const deviceId = (decodeSegment(raw) ?? '').toLowerCase()
    if (!signed.account.desktops.some((desktop) => desktop.deviceId === deviceId)) {
      refuse(response, 404, 'not_found')
      return
    }
    v2Json(response, 200, { live: lines.live(signed.account.username, deviceId) })
  }

  /** The account's desktops, each with its line's state — one read for the whole fleet. */
  const presence = (username: string): Map<string, DesktopPresence> => {
    const account = v2.accounts.get(username)
    const out = new Map<string, DesktopPresence>()
    for (const desktop of account?.desktops ?? []) {
      out.set(desktop.deviceId, {
        online: lines.live(username, desktop.deviceId),
        lastSeenAt: lines.seenAt(username, desktop.deviceId)
      })
    }
    return out
  }

  /**
   * ONE QUESTION FOR THE WHOLE FLEET, where the account page used to
   * ask relay-status once per desktop. The same gate and the same answer as
   * relay-status — only the reader's own desktops, never a stranger's — plus
   * the cap the relay holds them to, so a page can say "8 of 11 online".
   */
  const presenceRoute = (request: IncomingMessage, response: ServerResponse): void => {
    // The console draws which machines are up: its kind of session reads this.
    const signed = signedIn(request, v2, 'any', { console: true })
    if (signed === null) {
      refuse(response, 401, 'unauthenticated')
      return
    }
    // The same standing the list row gives (v2-fleet · standing), at one instant.
    // A hosted sandbox is told of its own desktop alone (hosted-scope.ts).
    const answer = fleetPresence(hostedView(signed.account, signed.device).desktops, presence(signed.account.username), lines.linksPerAccount, deps.now())
    response.setHeader('cache-control', 'private, no-store')
    v2Json(response, 200, answer)
  }

  return {
    presence,
    handle(request, response, parts) {
      const method = request.method ?? 'GET'
      if (
        method === 'GET' &&
        parts.length === 5 &&
        parts[0] === 'v2' &&
        parts[1] === 'me' &&
        parts[2] === 'desktops' &&
        parts[4] === 'relay-status'
      ) {
        relayStatus(request, response, parts[3])
        return true
      }
      if (method === 'GET' && parts.length === 3 && parts[0] === 'v2' && parts[1] === 'me' && parts[2] === 'presence') {
        presenceRoute(request, response)
        return true
      }
      return false
    }
  }
}
