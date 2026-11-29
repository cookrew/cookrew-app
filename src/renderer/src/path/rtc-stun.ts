/**
 * THE PUBLIC STUN PATH (2026-11-29): the second way direct, after LAN/tailnet.
 *
 * A machine the registry advertises at the Hong Kong node (exactly `hkg-1` at
 * https://relay-hkg.cookrew.dev, on this page's allow-list, relay-node-book.ts)
 * gets a first knock that hands the browser that node's STUN server and tells
 * the Mac `stun: true`, so both ends offer their public addresses and the link
 * may open across the internet with no relay in the middle. The Mac names such
 * a link `direct:stun` (rtc-adopt.ts).
 *
 * BINDING STUN IS PUBLIC: the server answers anyone, so no credential is
 * fetched and no caller pass is spent. The TURN relay, if a second knock asks
 * for it, is allocated by the Mac; this browser still only uses STUN.
 *
 * Off with the opt-out (rtc-turn-flag.ts).
 */
import { relayNodeAdvertised, type RelayNode } from './relay-node-book'
import { rtcTurnEnabled } from './rtc-turn-flag'

export const HK_STUN_NODE: RelayNode = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }

export const HK_STUN_SERVERS: readonly RTCIceServer[] = [{ urls: 'stun:relay-hkg.cookrew.dev:3478' }]

/** The STUN servers for a knock on this machine, or null when the public paths do not apply. */
export const publicStunFor = (machineId: string | null, enabled: () => boolean = () => rtcTurnEnabled()): readonly RTCIceServer[] | null => {
  if (machineId === null || !enabled()) return null
  return relayNodeAdvertised(machineId, HK_STUN_NODE) ? HK_STUN_SERVERS : null
}
