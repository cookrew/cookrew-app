/**
 * THE ONE RELAY NODE THE DIRECT LINK TAKES STUN AND TURN FROM.
 *
 * The node's id and its exact https origin come from the line this Mac holds
 * (relay-pass-line.ts · nodes(), the registry's word). The ADDRESS the Mac
 * sends STUN and TURN to is never taken from that line or from a grant: it is
 * fixed here. A held line at any other node, at an origin that is not exactly
 * this one, or a grant naming another host or port, gets neither.
 */

export const TRUSTED_RTC_NODE_ID = 'hkg-1'
export const TRUSTED_RTC_NODE_ORIGIN = 'https://relay-hkg.cookrew.dev'
export const TRUSTED_RTC_HOST = 'relay-hkg.cookrew.dev'
/** coturn's plain listener: Binding for STUN, Allocate for TURN, on UDP. */
export const TRUSTED_RTC_PORT = 3478
export const TRUSTED_TURN_URL = `turn:${TRUSTED_RTC_HOST}:${TRUSTED_RTC_PORT}?transport=udp`

export interface RtcNodeLine {
  readonly id: string
  readonly origin: string
}

export const isTrustedRtcNode = (node: RtcNodeLine | null | undefined): boolean =>
  node !== null && node !== undefined && node.id === TRUSTED_RTC_NODE_ID && node.origin === TRUSTED_RTC_NODE_ORIGIN

/** Where werift sends STUN, when a held line is at the trusted node; null otherwise. */
export function trustedStunAddress(nodes: readonly RtcNodeLine[]): readonly [string, number] | null {
  return nodes.some(isTrustedRtcNode) ? [TRUSTED_RTC_HOST, TRUSTED_RTC_PORT] : null
}

/** A grant's url, if it is the trusted plain-UDP TURN server (transport udp or unstated). */
export const isTrustedTurnUrl = (url: string): boolean =>
  url === TRUSTED_TURN_URL || url === `turn:${TRUSTED_RTC_HOST}:${TRUSTED_RTC_PORT}`
