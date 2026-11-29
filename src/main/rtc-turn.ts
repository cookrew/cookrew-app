/**
 * THIS MAC'S TURN SERVER FOR THE DIRECT LINK — the relay node it holds its
 * line at (relay-pass-line.ts), asked on a CALLER PASS (relay-caller-pass.ts).
 *
 * Off the LAN the phone cannot reach this Mac's published addresses, and
 * without a server both ends were built with `iceServers: []`: the link opened
 * in under a fifth of the sessions away from home (2026-11-29). With the
 * node's TURN server the answer carries one more candidate, the relay
 * candidate this Mac holds there (rtc-peer.ts), and the phone reaches it from
 * its own public address.
 *
 * THE SESSION NEVER GOES TO THE NODE. What is shown is the caller pass, in the
 * relay's own header, for that node, at the origin the node line names — and
 * a pass for another origin is not shown at all. A pass the node refuses (401)
 * is let go, so the next ask mints afresh.
 *
 * NEVER THROWS, AND NOTHING IS TODAY: no line held, no pass, a node that runs
 * no TURN or refuses, a network that cannot reach it — the answer is then
 * exactly what it was, LAN and tailnet only. Credentials are reused until 80%
 * of their life (shared/turn-grant-cache.ts). Neither a pass nor a credential
 * is ever logged.
 */
import { RELAY_SESSION_HEADER } from '../shared/machine-relay'
import { relayServerFor, TURN_PATH, type TurnServer } from '../shared/turn-grant'
import { createTurnGrantCache } from '../shared/turn-grant-cache'
import { isTrustedRtcNode, isTrustedTurnUrl, TRUSTED_TURN_URL } from './rtc-trusted-node'

/** How long one ask of the node may take. */
export const RTC_TURN_ASK_MS = 4_000

/** The node line this Mac holds (relay-pass-line.ts · HeldNodeLine). */
export interface RtcTurnNode {
  readonly id: string
  readonly origin: string
}

/** A caller pass, as much of it as this needs (relay-caller-pass.ts · HeldCallerPass). */
export interface RtcTurnPass {
  readonly token: string
  readonly origin: string
  readonly jti: string
}

export interface RtcTurnDeps {
  /** The node this Mac holds its line at now; null with none. */
  readonly node: () => RtcTurnNode | null
  /** A caller pass for that node; null when none may be had now. */
  readonly pass: (node: string) => Promise<RtcTurnPass | null>
  /** The node refused this pass. */
  readonly drop: (node: string, jti: string) => void
  readonly http?: (url: string, init: RequestInit) => Promise<Response>
  readonly now?: () => number
  readonly random?: () => number
  readonly askMs?: number
}

/** What one answer configures werift with: the node, for the link's name, and its one TURN server. */
export interface RtcTurnServers {
  readonly node: string
  readonly iceServers: readonly TurnServer[]
}

export interface RtcTurn {
  /** The node's TURN server for the next answer; null for an answer as today. */
  servers(): Promise<RtcTurnServers | null>
  clear(): void
}

export function createRtcTurn(deps: RtcTurnDeps): RtcTurn {
  const cache = createTurnGrantCache({ now: deps.now, random: deps.random })
  const http = deps.http ?? ((url: string, init: RequestInit): Promise<Response> => fetch(url, init))
  const askMs = deps.askMs ?? RTC_TURN_ASK_MS

  const ask = (node: RtcTurnNode) => async (): Promise<Response | null> => {
    const pass = await deps.pass(node.id)
    // A pass that names another origin than the line is not this node's to see.
    if (pass === null || pass.origin !== node.origin) return null
    const response = await http(`${node.origin}${TURN_PATH}`, {
      method: 'GET',
      headers: { [RELAY_SESSION_HEADER]: pass.token },
      redirect: 'error',
      signal: AbortSignal.timeout(askMs)
    })
    if (response.status === 401) deps.drop(node.id, pass.jti)
    return response
  }

  const servers = async (): Promise<RtcTurnServers | null> => {
    try {
      const node = deps.node()
      // Only the trusted node is asked; any other is no TURN, and no pass is spent.
      if (node === null || !isTrustedRtcNode(node)) return null
      const grant = await cache.get(`${node.id}\n${node.origin}`, ask(node))
      const server = grant === null ? null : relayServerFor(grant)
      // The endpoint is the trusted one, never the grant's: its credentials, at the fixed address.
      if (server === null || !server.urls.every(isTrustedTurnUrl)) return null
      return { node: node.id, iceServers: [{ urls: [TRUSTED_TURN_URL], username: server.username, credential: server.credential }] }
    } catch {
      return null
    }
  }

  return { servers, clear: () => cache.clear() }
}
