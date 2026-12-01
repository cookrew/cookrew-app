/**
 * THE LINE A CARD'S REPLICA TRAVELS ON: the card's replica socket on the Mac
 * (`/api/browser/<id>/replica`, beside the live view's `/stream`), opened the
 * way every socket of this page is (rtc-plane.ts · openWebSocket): the direct
 * data channel, the Mac's own address on the LAN or tailnet, or the relay's
 * socket bridge, with the pairing credential added by whichever it is.
 *
 * A replica is the page's text and markup, which is easier to read in bulk off
 * a line than pixels are, so it never goes through cookrew.dev's relay in the
 * clear: on the relay it goes only when this machine's session is sealed
 * (path/seal-plane.ts), and otherwise the card stays the picture and says why.
 */
import { replicaSocketPath, type ReplicaEncoding } from '../../../shared/replica-wire'
import { apiPath, clientBase } from '../api-base'
import { dataPlane } from '../data-plane'
import { sealOutcome } from '../path/seal-plane'

/**
 * The card's replica socket; `gzip` asks the Mac to compress the snapshot and
 * the batches (only a phone that can open them asks: replica-inflate.ts ·
 * canInflate); `tellsNative` promises an `rnative` once each copy is drawn, so
 * the Mac's tiles wait for it; `dataLow` asks for the low-data tile plan
 * (path/replica-data-flag.ts). An old Mac ignores all three and is drawn as
 * always.
 */
export const replicaPath = (browserId: string, encoding: ReplicaEncoding = 'plain', tellsNative = false, dataLow = false): string =>
  replicaSocketPath(browserId, encoding, tellsNative, dataLow)

export interface ReplicaLineFacts {
  /** The plane is the direct data channel (STUN or TURN, end-to-end encrypted). */
  readonly rtc: boolean
  /** Requests go through cookrew.dev's relay. */
  readonly relay: boolean
  /** This machine's relay session is sealed. */
  readonly sealed: boolean
}

export const replicaLineAllowed = (facts: ReplicaLineFacts): boolean => facts.rtc || !facts.relay || facts.sealed

/** The facts as this page stands now, for one card. */
export function replicaLineFacts(browserId: string): ReplicaLineFacts {
  const plane = dataPlane()
  const rtc = plane.transport === 'rtc'
  const relay = !rtc && plane.origin === '' && clientBase() !== ''
  return { rtc, relay, sealed: relay && sealOutcome(apiPath(replicaPath(browserId))) === 'sealed' }
}
