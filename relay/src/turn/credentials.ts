import { createHmac } from 'node:crypto'

/**
 * TURN CREDENTIALS, made the way coturn's `use-auth-secret` checks them (the
 * "TURN REST API" draft, draft-uberti-behave-turn-rest-00):
 *
 *   username   = <expiry, unix seconds>:<tag>
 *   credential = base64(HMAC-SHA1(static-auth-secret, username))
 *
 * coturn recomputes the credential from the username and its own copy of the
 * secret, and refuses a username whose expiry has passed. So the relay keeps
 * no record of what it issued, and nothing but the secret could make one.
 *
 * The tag is 16 hex of HMAC-SHA256(secret, "cookrew-turn-account:" + account):
 * the same for every device of an account and every time it asks. That is
 * what makes user-quota a quota: coturn 4.6.0 counts allocations under the
 * part of the username after the ':' (userdb.c · get_real_username), so the
 * expiry changing on every call buys nothing, and neither does another
 * device of the same account (relay/test/turn-coturn.test.ts). Nobody reading
 * coturn's logs learns which account it was.
 *
 * The expiry bounds how long a credential may open a NEW allocation. coturn
 * checks it when a client first authenticates and refreshes on the key it
 * derived then, so a call is not cut when it passes; a client asks again
 * before each new connection or ICE restart.
 */

export interface IceServer {
  readonly urls: readonly string[]
  readonly username: string
  readonly credential: string
}

export interface TurnCredentials {
  /** Ready for `new RTCPeerConnection({ iceServers })`. */
  readonly iceServers: readonly IceServer[]
  readonly username: string
  readonly credential: string
  readonly ttlSeconds: number
}

export interface TurnIssuer {
  /** Credentials counted against this account's quota at coturn. */
  issue(account: string): TurnCredentials
}

export interface TurnIssuerDeps {
  readonly secret: string
  /** The public host name, as it appears in a URL (an IPv6 literal in brackets). */
  readonly host: string
  readonly port: number
  readonly tlsPort: number
  readonly ttlSeconds: number
  readonly now?: () => number
}

const TAG_DOMAIN = 'cookrew-turn-account:'
const TAG_LENGTH = 16

export const turnPassword = (secret: string, username: string): string =>
  createHmac('sha1', secret).update(username, 'utf8').digest('base64')

export const accountTag = (secret: string, account: string): string =>
  createHmac('sha256', secret).update(`${TAG_DOMAIN}${account}`, 'utf8').digest('hex').slice(0, TAG_LENGTH)

export function createTurnIssuer(deps: TurnIssuerDeps): TurnIssuer {
  const now = deps.now ?? Date.now
  const urls = [
    `stun:${deps.host}:${deps.port}`,
    `turn:${deps.host}:${deps.port}?transport=udp`,
    `turns:${deps.host}:${deps.tlsPort}?transport=tcp`
  ]
  return {
    issue: (account) => {
      const expiry = Math.floor(now() / 1000) + deps.ttlSeconds
      const username = `${expiry}:${accountTag(deps.secret, account)}`
      const credential = turnPassword(deps.secret, username)
      return { iceServers: [{ urls, username, credential }], username, credential, ttlSeconds: deps.ttlSeconds }
    }
  }
}
