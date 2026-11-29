/**
 * THE BODY OF POST /api/rtc/offer, as the console writes it and the Mac reads it.
 *
 *   { sdp }               a knock as before TURN: the Mac answers on its LAN
 *                         and tailnet addresses and allocates nothing.
 *   { sdp, turn: true }   this knock is OFF THE LAN (the phone is on a radio,
 *                         or a knock without TURN was answered and never
 *                         opened): the Mac may also offer a relay candidate
 *                         at its node's TURN server (main/rtc-peer.ts).
 *
 * Only `true` asks; a Mac that predates the field ignores it. The field
 * carries no address, so the relay that reads the body learns one bit.
 */

/** The largest offer SDP taken; the console's answer limit is the same (path/rtc-trust.ts). */
export const RTC_OFFER_SDP_MAX = 64_000

export interface RtcOfferBody {
  readonly sdp: string
  readonly turn?: true
}

export const rtcOfferBody = (sdp: string, turn: boolean): RtcOfferBody => (turn ? { sdp, turn: true } : { sdp })

export function readRtcOfferBody(body: unknown): { readonly sdp: string; readonly turn: boolean } | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const { sdp, turn } = body as { sdp?: unknown; turn?: unknown }
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > RTC_OFFER_SDP_MAX) return null
  return { sdp, turn: turn === true }
}
