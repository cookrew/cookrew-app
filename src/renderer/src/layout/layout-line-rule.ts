/**
 * THE RULE FOR WHICH LINE A CARD'S LAYOUT STREAM MAY TRAVEL, as arithmetic over facts.
 *
 * No page singletons here: layout-line.ts reads the plane, the link and the sealed session and composes this, so
 * the rule can be tested without a browser, a relay or a Mac. A layout list is the page's text, cheaper to keep
 * than pixels, so on the relay it may go only sealed; on the direct link or the LAN it is end-to-end encrypted
 * already.
 *
 * AND IT READS THE LINK, NOT THE PLANE'S WORD (0.7.13, 2026-12-06: every phone card said "Couldn't connect").
 * The data plane says `rtc` and moves back to the relay only after the link's own close has been heard; in that
 * window the layout stream dialled a line that had just died. `rtcLive` is what decides: a plane that says rtc
 * with no open link is the relay, exactly as the live view already treats it.
 */

/** How the sealed question stands for this machine (path/seal-plane.ts · SealOutcome). */
export type SealStanding = 'sealed' | 'old-mac' | 'no-code' | 'undecided'

export interface LayoutLineFacts {
  /** The direct data channel is open now and will carry this socket. */
  readonly rtc: boolean
  /** This page is on the relay: an empty origin under a machine's relay base. */
  readonly relay: boolean
  /** The machine's relay session is sealed. */
  readonly sealed: boolean
  /** The sealed question's standing on the relay; 'no-code' off it. */
  readonly seal: SealStanding
}

/** Everything the rule needs, read once by layout-line.ts (or handed whole by a test). */
export interface LayoutLineInput {
  readonly transport?: 'rtc'
  /** The link that is open, never the plane that merely says rtc (rtc-plane.ts · rtcLink). */
  readonly rtcLive: boolean
  /** The plane's origin; '' on the relay and on the direct link. */
  readonly origin: string
  /** The machine's relay address on this page; '' on a page the Mac serves itself. */
  readonly base: string
  readonly seal: SealStanding
}

export const layoutLineFactsFrom = (input: LayoutLineInput): LayoutLineFacts => {
  const rtc = input.transport === 'rtc' && input.rtcLive
  const relay = !rtc && input.origin === '' && input.base !== ''
  return { rtc, relay, sealed: relay && input.seal === 'sealed', seal: relay ? input.seal : 'no-code' }
}

/** Only sealed on the relay: the direct link, the LAN, or a sealed session; never the plain relay line. */
export const layoutLineAllowed = (facts: LayoutLineFacts): boolean => facts.rtc || !facts.relay || facts.sealed

/**
 * Which line to dial, or why not.
 *
 *   rtc        the direct link, open now.
 *   relay      the relay, because its session is sealed.
 *   direct     a page the Mac answers itself (no relay base): its own address.
 *   wait-seal  the relay is the only line and the sealed question has not been answered yet. WAIT for the try:
 *              calling the machine unsealed because a session is momentarily missing would strand the card on
 *              the picture for the life of the page (job 2, 2026-12-06).
 *   unsealed   the relay is the only line and this machine has no sealed session: the picture, never dialled.
 */
export type LayoutLineDecision = 'rtc' | 'relay' | 'direct' | 'wait-seal' | 'unsealed'

export const decideLayoutLine = (facts: LayoutLineFacts): LayoutLineDecision => {
  if (facts.rtc) return 'rtc'
  if (!facts.relay) return 'direct'
  if (facts.sealed) return 'relay'
  return facts.seal === 'undecided' ? 'wait-seal' : 'unsealed'
}
