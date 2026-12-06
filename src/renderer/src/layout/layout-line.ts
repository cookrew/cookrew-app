/**
 * THE LINE A CARD'S LAYOUT STREAM TRAVELS ON: `/api/browser/<id>/layout`, beside the live view's `/stream`,
 * opened the way every socket of this page is (rtc-plane.ts · openWebSocket): the direct data channel, the Mac's
 * own address on the LAN or tailnet, or the relay's socket bridge, with the pairing credential added by whichever
 * it is.
 *
 * A layout list is the page's text, which is easier to read in bulk off a line than pixels are, so it never goes
 * through cookrew.dev's relay in the clear: on the relay it goes only when this machine's session is sealed
 * (path/seal-plane.ts), and otherwise the card stays the picture and says why.
 *
 * THE PLANE'S WORD IS NOT THE LINK (0.7.13, 2026-12-06). `dataPlane().transport === 'rtc'` survives the link's
 * death until its close is heard; a layout run that trusted it dialled a line that had already gone and reported
 * "Couldn't connect". The facts ask `rtcLink()` — the link that is OPEN — so a dead direct line reads as the
 * relay, which is where the live view has already fallen back.
 */
import { layoutSocketPath } from '../../../shared/layout-wire'
import { apiPath, clientBase } from '../api-base'
import { dataPlane } from '../data-plane'
import { rtcLink } from '../rtc-plane'
import { sealOutcome } from '../path/seal-plane'
import { layoutLineFactsFrom, type LayoutLineFacts } from './layout-line-rule'

export { decideLayoutLine, layoutLineAllowed, layoutLineFactsFrom } from './layout-line-rule'
export type { LayoutLineDecision, LayoutLineFacts, LayoutLineInput, SealStanding } from './layout-line-rule'

/**
 * The card's layout socket; `gzip` asks the Mac to compress lists and deltas (only a phone that can open them
 * asks: layout-inflate.ts · canInflate).
 */
export const layoutPath = (browserId: string, gzip: boolean): string => layoutSocketPath(browserId, gzip)

/** The URL the sealed question is asked of this card (seal-plane.ts · sealOutcome, probeSettled). */
export const layoutSealUrl = (browserId: string): string => apiPath(layoutPath(browserId, true))

/**
 * The facts as this page stands now, for one card. `rtcLive` is the OPEN direct link; a test may hand it in
 * (a plane that says rtc with no link is the relay — see layout-line-rule.ts).
 */
export function layoutLineFacts(browserId: string, rtcLive: boolean = rtcLink() !== null): LayoutLineFacts {
  const plane = dataPlane()
  const base = clientBase()
  const rtc = plane.transport === 'rtc' && rtcLive
  const relay = !rtc && plane.origin === '' && base !== ''
  // Only the relay has a sealed question, and only it is asked (viaSeal starts the try; a direct line never does).
  const seal = relay ? sealOutcome(layoutSealUrl(browserId)) : 'no-code'
  return layoutLineFactsFrom({ transport: plane.transport, rtcLive, origin: plane.origin, base, seal })
}
