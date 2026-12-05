/**
 * THE LINE A CARD'S LAYOUT STREAM TRAVELS ON: `/api/browser/<id>/layout`, beside the live view's `/stream`,
 * opened the way every socket of this page is (rtc-plane.ts · openWebSocket): the direct data channel, the Mac's
 * own address on the LAN or tailnet, or the relay's socket bridge, with the pairing credential added by whichever
 * it is.
 *
 * A layout list is the page's text, which is easier to read in bulk off a line than pixels are, so it never goes
 * through cookrew.dev's relay in the clear: on the relay it goes only when this machine's session is sealed
 * (path/seal-plane.ts), and otherwise the card stays the picture and says why.
 */
import { layoutSocketPath } from '../../../shared/layout-wire'
import { apiPath, clientBase } from '../api-base'
import { dataPlane } from '../data-plane'
import { sealOutcome } from '../path/seal-plane'

/**
 * The card's layout socket; `gzip` asks the Mac to compress lists and deltas (only a phone that can open them
 * asks: layout-inflate.ts · canInflate).
 */
export const layoutPath = (browserId: string, gzip: boolean): string => layoutSocketPath(browserId, gzip)

export interface LayoutLineFacts {
  /** The plane is the direct data channel (STUN or TURN, end-to-end encrypted). */
  readonly rtc: boolean
  /** Requests go through cookrew.dev's relay. */
  readonly relay: boolean
  /** This machine's relay session is sealed. */
  readonly sealed: boolean
}

export const layoutLineAllowed = (facts: LayoutLineFacts): boolean => facts.rtc || !facts.relay || facts.sealed

/** The facts as this page stands now, for one card. */
export function layoutLineFacts(browserId: string): LayoutLineFacts {
  const plane = dataPlane()
  const rtc = plane.transport === 'rtc'
  const relay = !rtc && plane.origin === '' && clientBase() !== ''
  return { rtc, relay, sealed: relay && sealOutcome(apiPath(layoutPath(browserId, true))) === 'sealed' }
}
