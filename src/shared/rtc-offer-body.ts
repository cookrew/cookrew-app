/**
 * THE BODY OF POST /api/rtc/offer, as the console writes it and the Mac reads it.
 *
 *   { sdp }               a knock as before TURN: the Mac answers on its LAN
 *                         and tailnet addresses and allocates nothing.
 *   { sdp, stun: true }   the FIRST STAGE off the LAN: as above, and the Mac
 *                         also offers its public (reflexive) address on those
 *                         interfaces, asked of its trusted relay node's STUN
 *                         server. Still nothing is allocated (main/rtc-peer.ts).
 *   { sdp, turn: true }   the SECOND STAGE (the phone is on a radio, or a knock
 *                         before was answered and never opened): the Mac may
 *                         also offer a relay candidate at its node's TURN
 *                         server. `turn` wins over `stun` when both are sent.
 *
 * Only `true` asks; anything else is the old knock, and a Mac that predates
 * a field ignores it. Neither field carries an address, so the relay that
 * reads the body learns which stage this is and nothing more.
 */

/** The largest offer SDP taken; the console's answer limit is the same (path/rtc-trust.ts). */
export const RTC_OFFER_SDP_MAX = 64_000

export interface RtcOfferBody {
  readonly sdp: string
  readonly turn?: true
  readonly stun?: true
}

/** What the Mac read: `stun` is present only when it is the stage asked for. */
export interface RtcOfferRead {
  readonly sdp: string
  readonly turn: boolean
  readonly stun?: true
}

export const rtcOfferBody = (sdp: string, turn: boolean, stun = false): RtcOfferBody =>
  turn ? { sdp, turn: true } : stun ? { sdp, stun: true } : { sdp }

export function readRtcOfferBody(body: unknown): RtcOfferRead | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const { sdp, turn, stun } = body as { sdp?: unknown; turn?: unknown; stun?: unknown }
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > RTC_OFFER_SDP_MAX) return null
  if (turn === true) return { sdp, turn: true }
  return stun === true ? { sdp, turn: false, stun: true } : { sdp, turn: false }
}
