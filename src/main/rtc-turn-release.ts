/**
 * GIVE A TURN ALLOCATION BACK WHEN ITS PEER ENDS.
 *
 * werift's close (0.25.1, ice/src/turn/protocol.ts · TurnProtocol.close) stops
 * the refresh loop and closes the socket, and that is all: coturn keeps the
 * allocation for the rest of its lifetime (600 s), counted against the
 * account's user-quota and the node's total-quota. A Mac whose phones knock
 * every couple of minutes would hold the node's whole quota for everyone.
 *
 * So before the peer closes, each TURN client it holds sends Refresh with
 * LIFETIME 0 (RFC 8656 §7.2: a zero lifetime deletes the allocation) through
 * the client's own requestWithRetry, which signs it with the allocation's key
 * and answers a stale nonce. Best effort and bounded: a node that does not
 * answer within `timeoutMs` keeps the allocation to its lifetime, as before.
 *
 * werift does not expose its TURN clients; they are read off the peer's ICE
 * connections by shape (`connection.protocols[].turn`), and a peer with none
 * there, or a werift that moved them, releases nothing and throws nothing.
 */
import type { Message } from 'werift'
import { werift } from './werift-lazy'

/** How long a release may take before the peer is closed anyway. */
export const RTC_TURN_RELEASE_MS = 1_000

interface TurnClientLike {
  readonly server: unknown
  readonly refreshHandle?: { readonly resolve?: () => void }
  readonly requestWithRetry: (request: Message, addr: unknown, signal?: AbortSignal) => Promise<unknown>
}

const isTurnClient = (value: unknown): value is TurnClientLike =>
  typeof value === 'object' && value !== null && typeof (value as { requestWithRetry?: unknown }).requestWithRetry === 'function'

/** The TURN clients a peer's ICE connections hold. */
const turnClientsOf = (pc: unknown): readonly TurnClientLike[] => {
  const transports = (pc as { iceTransports?: unknown } | null)?.iceTransports
  if (!Array.isArray(transports)) return []
  return transports.flatMap((transport) => {
    const protocols = (transport as { connection?: { protocols?: unknown } } | null)?.connection?.protocols
    if (!Array.isArray(protocols)) return []
    return protocols.flatMap((protocol) => {
      const turn = (protocol as { turn?: unknown } | null)?.turn
      return isTurnClient(turn) ? [turn] : []
    })
  })
}

const releaseOne = async (client: TurnClientLike, timeoutMs: number): Promise<boolean> => {
  // No refresh may race the release and give the allocation another lifetime.
  client.refreshHandle?.resolve?.()
  const { classes, Message, methods } = await werift()
  const request = new Message(methods.REFRESH, classes.REQUEST)
  request.setAttribute('LIFETIME', 0)
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      abort.abort()
      resolve(false)
    }, timeoutMs)
  })
  try {
    const sent = client.requestWithRetry(request, client.server, abort.signal).then(
      () => true,
      () => false
    )
    return await Promise.race([sent, late])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** Release every TURN allocation this peer holds: how many the node confirmed. Never throws. */
export async function releaseTurnAllocations(pc: unknown, timeoutMs: number = RTC_TURN_RELEASE_MS): Promise<number> {
  try {
    const released = await Promise.all(turnClientsOf(pc).map((client) => releaseOne(client, timeoutMs)))
    return released.filter(Boolean).length
  } catch {
    return 0
  }
}
