/**
 * A RELAY NODE'S TURN ANSWER, AS BOTH ENDS OF THE DIRECT LINK READ IT.
 *
 * GET <node origin>/v1/turn, with a caller pass in the relay's own header
 * (relay/src/turn/route.ts), answers
 *   200 { iceServers: [{ urls, username, credential }], username, credential, ttlSeconds }
 * credentials coturn checks against its own copy of the secret
 * (relay/src/turn/credentials.ts). Read here into what each end may use:
 *
 *   THE MAC holds the relay candidate (main/rtc-peer.ts): ONE plain-UDP TURN
 *   url with its credential. werift takes the first `turn:` it finds, and a
 *   `stun:` beside it would make it gather this Mac's public address, which
 *   the Mac never offers (`relayServerFor`).
 *
 *   THE PHONE reaches that relay candidate from its own host, srflx or prflx
 *   address: coturn refuses its own public address as a peer, so a phone relay
 *   candidate at the same node can never pair, and each one would spend an
 *   allocation of the account's quota. So the phone gets STUN only, and no
 *   credential (`stunServersFor`).
 *
 * Bounded and closed: a url that is not stun/turn/turns at a plain host, a
 * credential past any real size, or a lifetime outside reason is no grant.
 */

/** Where a node answers TURN credentials (relay/src/http-routes.ts). */
export const TURN_PATH = '/v1/turn'
/** Fraction of a credential's life it is used for, from its arrival; a new one is asked for from here. */
export const TURN_REUSE_UNTIL = 0.8

const TTL_MIN_S = 60
const TTL_MAX_S = 24 * 60 * 60
const SERVERS_MAX = 8
const URLS_MAX = 8
const URL_MAX = 256
const SECRET_MAX = 512
/** scheme:host[:port][?transport=udp|tcp], the host a name or a bracketed IPv6 literal. */
const ICE_URL = /^(stun|turn|turns):([A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\])(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/

export interface TurnServer {
  readonly urls: readonly string[]
  readonly username: string
  readonly credential: string
}

export interface TurnGrant {
  readonly servers: readonly TurnServer[]
  /** By this end's clock, from the answer's arrival. */
  readonly reuseUntil: number
}

/** A server as the phone's browser takes it: STUN, no credential. */
export interface StunServer {
  readonly urls: readonly string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isSecret = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= SECRET_MAX

const urlsOf = (raw: unknown): readonly string[] => {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.slice(0, URLS_MAX) : []
  return list.filter((url): url is string => typeof url === 'string' && url.length <= URL_MAX && ICE_URL.test(url))
}

const serverOf = (raw: unknown): TurnServer | null => {
  if (!isRecord(raw) || !isSecret(raw.username) || !isSecret(raw.credential)) return null
  const urls = urlsOf(raw.urls)
  return urls.length === 0 ? null : { urls, username: raw.username, credential: raw.credential }
}

/** The 200's body as a grant, or null for anything that is not one. */
export function readTurnGrant(body: unknown, receivedAt: number): TurnGrant | null {
  if (!isRecord(body) || !Array.isArray(body.iceServers)) return null
  const ttl = body.ttlSeconds
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl < TTL_MIN_S || ttl > TTL_MAX_S) return null
  const servers = body.iceServers.slice(0, SERVERS_MAX).flatMap((raw) => {
    const server = serverOf(raw)
    return server === null ? [] : [server]
  })
  if (servers.length === 0) return null
  return { servers, reuseUntil: receivedAt + ttl * 1000 * TURN_REUSE_UNTIL }
}

interface ParsedUrl {
  readonly scheme: string
  readonly host: string
  readonly port: string | undefined
  readonly transport: string | undefined
}

const parse = (url: string): ParsedUrl | null => {
  const match = ICE_URL.exec(url)
  return match === null ? null : { scheme: match[1], host: match[2], port: match[3], transport: match[4] }
}

const isPlainUdpTurn = (url: ParsedUrl): boolean => url.scheme === 'turn' && (url.transport === undefined || url.transport === 'udp')

/** The Mac's server: the first plain-UDP TURN url alone, with its credential; null when the node offers none. */
export function relayServerFor(grant: TurnGrant): TurnServer | null {
  for (const server of grant.servers) {
    const url = server.urls.find((one) => {
      const parsed = parse(one)
      return parsed !== null && isPlainUdpTurn(parsed)
    })
    if (url !== undefined) return { urls: [url], username: server.username, credential: server.credential }
  }
  return null
}

/**
 * The phone's servers: the node's STUN urls, or, where it lists none, STUN at
 * the address of its plain-UDP TURN url (coturn answers a Binding on the port
 * it listens on). Never a credential. Empty when there is neither.
 */
export function stunServersFor(grant: TurnGrant): readonly StunServer[] {
  const all = grant.servers.flatMap((server) => server.urls)
  const listed = all.filter((url) => parse(url)?.scheme === 'stun')
  const derived = all.flatMap((url) => {
    const parsed = parse(url)
    return parsed !== null && isPlainUdpTurn(parsed) ? [`stun:${parsed.host}${parsed.port === undefined ? '' : `:${parsed.port}`}`] : []
  })
  const chosen = [...new Set(listed.length > 0 ? listed : derived)]
  return chosen.length === 0 ? [] : [{ urls: chosen }]
}
