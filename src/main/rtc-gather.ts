/**
 * WHAT WERIFT GATHERS FOR AN ANSWER, held to what this Mac publishes.
 *
 * werift 0.25.1's defaults do not keep to it on their own (ice/src/ice.js):
 *
 *   - With no STUN server configured (`iceServers: []`, or TURN only) the ICE
 *     connection falls back to stun.l.google.com:19302 and queries it from
 *     every socket it gathers. The answer filtered those candidates out, but
 *     the queries went out on every answer.
 *   - Every host socket is bound to the wildcard address unless
 *     `iceInterfaceAddresses` names one address, which then binds EVERY socket
 *     to it. A wildcard socket's STUN query leaves by the routing table (a
 *     VPN's tunnel, say), so its reflexive address need not be that of the
 *     interface the candidate is named after.
 *
 * So: `quietDefaultStun` clears the fallback before gathering, always. For the
 * first stage with STUN, `gatherReflexive` gathers each published host itself,
 * one socket BOUND TO THAT ADDRESS each, with the trusted node's STUN server
 * for those sockets only; werift's own gather then finds those addresses taken
 * and gathers the rest without STUN. What came back is checked: only a socket
 * actually bound to its published address may vouch for a reflexive candidate.
 *
 * These reach werift internals by shape (`connection.stunServer`, `options`,
 * `protocols`, `getCandidatePromises`). A werift that moves them gets no STUN
 * at all, never STUN from somewhere else (tests/rtc-host-priority.test.ts).
 */
import type { RTCPeerConnection } from 'werift'

type Address = [string, number]

interface ProtocolLike {
  readonly localIp?: string
  readonly localCandidate?: { readonly type?: string; readonly port?: number }
  readonly getExtraInfo?: () => readonly [string, number]
}

interface GatherConnection {
  stunServer?: Address
  options: Record<string, unknown>
  readonly protocols: readonly ProtocolLike[]
  readonly getCandidatePromises: (addresses: string[], timeoutSeconds?: number) => Promise<unknown>[]
}

const connectionsOf = (pc: RTCPeerConnection): readonly unknown[] => {
  try {
    return pc.iceTransports.map((transport) => (transport as unknown as { connection?: unknown }).connection)
  } catch {
    return []
  }
}

const hasStunField = (value: unknown): value is { stunServer?: Address } =>
  typeof value === 'object' && value !== null && 'stunServer' in value

const isGatherConnection = (value: unknown): value is GatherConnection => {
  if (!hasStunField(value)) return false
  const shape = value as Partial<GatherConnection>
  return typeof shape.getCandidatePromises === 'function' && typeof shape.options === 'object' && shape.options !== null && Array.isArray(shape.protocols)
}

/**
 * No STUN server werift picked by itself. Before setLocalDescription. True only
 * when there was a connection and every one was quieted: false means werift's
 * insides moved, and the answer must not go out (it would ask Google's STUN).
 */
export function quietDefaultStun(pc: RTCPeerConnection): boolean {
  const connections = connectionsOf(pc)
  if (connections.length === 0 || !connections.every(hasStunField)) return false
  for (const connection of connections) (connection as { stunServer?: Address }).stunServer = undefined
  return true
}

/** "address port" of a host socket bound to exactly its published address. */
const boundSocketOf = (protocol: ProtocolLike, hosts: ReadonlySet<string>): string | null => {
  const ip = protocol.localIp
  if (ip === undefined || !hosts.has(ip) || protocol.localCandidate?.type !== 'host') return null
  try {
    const [boundIp, boundPort] = protocol.getExtraInfo?.() ?? []
    return boundIp === ip && boundPort === protocol.localCandidate.port ? `${ip} ${boundPort}` : null
  } catch {
    return null
  }
}

const settleWithin = async (promises: readonly Promise<unknown>[], ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => void (timer = setTimeout(resolve, ms)))
  try {
    await Promise.race([Promise.allSettled(promises).then(() => undefined), late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Gather each published IPv4 host on a socket bound to it, and ask `stun` for
 * its reflexive address. Before setLocalDescription. Resolves to the sockets
 * (`"address port"`) whose reflexive candidate may be offered; empty when
 * werift's shape is not the one this was written against.
 */
export async function gatherReflexive(
  pc: RTCPeerConnection,
  hosts: readonly string[],
  stun: readonly [string, number],
  ms: number
): Promise<ReadonlySet<string>> {
  const connections = connectionsOf(pc).filter(isGatherConnection)
  const published = new Set(hosts)
  const pending = connections.flatMap((connection) => {
    const before = connection.options
    connection.stunServer = [stun[0], stun[1]]
    try {
      // werift reads the bind address and the STUN server synchronously, at
      // each call: one call per host binds that host's socket to it alone.
      return hosts.flatMap((host) => {
        connection.options = { ...before, interfaceAddresses: { udp4: host } }
        return connection.getCandidatePromises([host], ms / 1000)
      })
    } catch {
      return []
    } finally {
      connection.options = before
      connection.stunServer = undefined
    }
  })
  await settleWithin(pending, ms)
  return new Set(
    connections.flatMap((connection) => connection.protocols.flatMap((protocol) => boundSocketOf(protocol, published) ?? []))
  )
}
