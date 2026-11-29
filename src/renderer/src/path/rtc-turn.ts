/**
 * THE CONSOLE'S ICE SERVERS FOR THE DIRECT LINK, FROM THE MACHINE'S RELAY NODE.
 *
 * A Mac that holds a line at a relay node (relay-node-book.ts) answers with a
 * relay candidate at that node's TURN server (main/rtc-peer.ts). This phone
 * reaches it from its own public address, which it only offers when it has a
 * STUN server to learn it from. So, for a machine whose node the console
 * knows, the knock asks the node (GET /v1/turn, on the console's CALLER PASS
 * for it, relay-caller-pass.ts; never the console session) and hands the
 * browser that node's STUN server, and nothing else: no TURN credential, so no
 * allocation of this phone's is spent on a pair that cannot form
 * (shared/turn-grant.ts).
 *
 * Nothing is new for a machine with no node, nothing is when any of it
 * fails, and NOTHING AT ALL UNTIL TURNED ON (path/rtc-turn-flag.ts, off by
 * default): the knock is then today's, with no ICE server at all.
 */
import { RELAY_SESSION_HEADER } from '../../../shared/machine-relay'
import { stunServersFor, TURN_PATH } from '../../../shared/turn-grant'
import { createTurnGrantCache } from '../../../shared/turn-grant-cache'
import type { CallerPasses } from './relay-caller-pass'
import type { RelayNode } from './relay-node-book'
import { rtcTurnEnabled } from './rtc-turn-flag'

/** How long one ask of the node may take: the knock waits on it. */
export const CONSOLE_TURN_ASK_MS = 3_000

export interface ConsoleTurnDeps {
  /** relay-node-book.ts · relayNodeFor: the node this machine is reached at, and the passes to show it. */
  readonly nodeFor: (machineId: string) => { readonly node: RelayNode; readonly passes: CallerPasses } | null
  readonly http?: (url: string, init?: RequestInit) => Promise<Response>
  readonly now?: () => number
  readonly random?: () => number
  readonly askMs?: number
  /** Is the TURN path turned on here? The localStorage flag by default (off). */
  readonly enabled?: () => boolean
}

export interface ConsoleTurn {
  /** Does the console know this machine's node: is it reachable by TURN at all? */
  known(machineId: string | null): boolean
  /** The node's STUN servers for a knock on this machine; null when there are none to be had. */
  iceServers(machineId: string | null): Promise<RTCIceServer[] | null>
  clear(): void
}

export function createConsoleTurn(deps: ConsoleTurnDeps): ConsoleTurn {
  const cache = createTurnGrantCache({ now: deps.now, random: deps.random })
  const http = deps.http ?? ((url: string, init?: RequestInit): Promise<Response> => fetch(url, init))
  const askMs = deps.askMs ?? CONSOLE_TURN_ASK_MS
  const enabled = deps.enabled ?? ((): boolean => rtcTurnEnabled())

  const picked = (machineId: string | null): ReturnType<ConsoleTurnDeps['nodeFor']> => {
    if (machineId === null || !enabled()) return null
    try {
      return deps.nodeFor(machineId)
    } catch {
      return null
    }
  }

  const ask = (node: RelayNode, passes: CallerPasses) => async (): Promise<Response | null> => {
    const pass = await passes.get(node.id, node.origin)
    if (pass === null) return null
    const response = await http(`${node.origin}${TURN_PATH}`, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      headers: { [RELAY_SESSION_HEADER]: pass },
      redirect: 'error',
      signal: AbortSignal.timeout(askMs)
    })
    if (response.status === 401) passes.drop(node.id, pass)
    return response
  }

  const iceServers = async (machineId: string | null): Promise<RTCIceServer[] | null> => {
    const at = picked(machineId)
    if (at === null) return null
    try {
      const grant = await cache.get(`${at.node.id}\n${at.node.origin}`, ask(at.node, at.passes))
      const stun = grant === null ? [] : stunServersFor(grant)
      return stun.length === 0 ? null : stun.map((server) => ({ urls: [...server.urls] }))
    } catch {
      return null
    }
  }

  return { known: (machineId) => picked(machineId) !== null, iceServers, clear: () => cache.clear() }
}
