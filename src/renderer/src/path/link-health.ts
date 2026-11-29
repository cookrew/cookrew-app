/**
 * IS A PUBLIC LINK USABLE? (2026-11-29, replacing the TURN latency gate)
 *
 * The order is strict: a direct STUN link, then TURN, then HTTPS. A link is
 * never refused for being slower than HTTPS; it is refused when it does not
 * answer. Before a `direct:stun` or `turn:<node>` link carries the plane, its
 * own ping must come back (rtc-link.ts · sampleRtt). After that the link's
 * heartbeat and the plane's health watchdog judge it, as for any link.
 */
import type { RtcLink } from './rtc-link'

export type LinkVerdict = { readonly ok: true; readonly p50: number } | { readonly ok: false; readonly why: string }

/** The reason a link that never answered its ping is closed with (and the report says). */
export const LINK_NO_PONG = 'no pong'
/** Pings asked; one pong is enough. Each waits up to RTC_CHECK_MS (rtc-link.ts). */
export const HEALTH_PINGS = 2
export const HEALTH_GAP_MS = 250

export const checkLinkHealth = async (link: Pick<RtcLink, 'sampleRtt'>): Promise<LinkVerdict> => {
  const p50 = await link.sampleRtt(HEALTH_PINGS, HEALTH_GAP_MS).catch(() => null)
  return p50 === null ? { ok: false, why: LINK_NO_PONG } : { ok: true, p50 }
}
