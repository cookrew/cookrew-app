/**
 * FROM THE RELAY ONTO THE DIRECT LINK, AND BACK (path/rtc-link.ts).
 *
 * On the relay, open a link; when the Mac names the address it runs on, the
 * plane becomes LAN or TAILNET by that fact, with the relay's URLs kept and
 * every request and stream carried on the data channel (rtc-plane.ts). When
 * the link closes — the phone left the Wi-Fi, the Mac quit, a network
 * change — the plane falls back to the relay, which never went away.
 *
 * An address the Mac names that is neither LAN nor tailnet is not adopted:
 * the badge says what the path is, and "direct" with no network is a guess.
 *
 * Pure over its deps, so the rule is testable without a browser.
 */

import type { DataPlane } from '../data-plane'
import type { PathReportProbe } from '../../../shared/path-report'
import { isLanHostname, isTailnetHostname } from '../../../shared/path-badge'
import type { RtcLink } from './rtc-link'
import type { LinkVerdict } from './link-health'

/** What a link runs on, by the Mac's word for it. */
export type LinkNetwork = 'lan' | 'tailnet' | 'stun' | 'turn' | 'other'

/** The Mac's name for a link that opened between public addresses learned by STUN (path/rtc-stun.ts). */
export const STUN_VIA = 'direct:stun'

/**
 * The Mac names a link by the address it answered on; on the relay candidate
 * at its node's TURN server, `turn:<node>` (main/rtc-peer.ts · turnVia); and
 * on a pair of public STUN addresses, `direct:stun`. Any other public address
 * is no name for a path. STUN is its own path: never LAN, never TURN.
 */
export const classifyLinkVia = (via: string): LinkNetwork => {
  if (via === STUN_VIA) return 'stun'
  if (/^turn:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(via)) return 'turn'
  if (isTailnetHostname(via)) return 'tailnet'
  return isLanHostname(via) ? 'lan' : 'other'
}

/** The attempt's row in the path report. */
export type RtcRow = PathReportProbe & {
  readonly kind: 'rtc'
  readonly outcome: 'answered' | 'timeout' | 'closed' | 'unbound'
}

/** The Mac answered, and the answer did not prove it came from the Mac (shared/rtc-bind.ts). */
export interface RtcUnbound {
  readonly unbound: string
}

/** No link, and why: no answer, or an answer whose link never opened (path/rtc-link.ts · failed). */
export interface RtcTimedOut {
  readonly timedOut: string
}

export interface RtcAdoptDeps {
  readonly connect: () => Promise<RtcLink | RtcUnbound | RtcTimedOut | null>
  readonly plane: () => DataPlane
  readonly adopt: (plane: DataPlane) => void
  readonly fallBack: () => void
  readonly setLink: (link: RtcLink | null) => void
  /** The link the page holds now. Absent, an adopted link is taken to be it until it closes. */
  readonly current?: () => RtcLink | null
  readonly classify: (address: string) => LinkNetwork
  /** How an adopted link ended, as a row for the next report: the evidence for a flapping badge. */
  readonly ended?: (row: RtcRow) => void
  /**
   * Is the machine this link is opened to still the one the page talks to.
   * A link takes a second or two to open, and on the console another machine
   * can be entered meanwhile: the link is then the last machine's, and adopted
   * it would carry everything meant for the next one. Absent, always.
   */
  readonly live?: () => boolean
  /**
   * Does a public link answer (path/link-health.ts)? Asked of STUN and TURN
   * links only, before adopting: one that does not is closed with the gate's
   * reason and the plane stays on HTTPS. Never a latency comparison. Absent,
   * such a link is adopted like any other.
   */
  readonly healthGate?: (link: RtcLink) => Promise<LinkVerdict>
  readonly now?: () => number
}

/** One attempt: the row for the path report, and the plane moved when it answered. */
export const adoptRtcLink = async (deps: RtcAdoptDeps): Promise<RtcRow> => {
  const now = deps.now ?? ((): number => performance.now())
  const started = now()
  const row = (outcome: RtcRow['outcome'], name: string): RtcRow => ({
    kind: 'rtc',
    name,
    outcome,
    ms: Math.round(now() - started)
  })
  const live = (): boolean => deps.live?.() !== false
  const link = await deps.connect().catch(() => null)
  if (!link) return row('timeout', 'webrtc')
  if ('timedOut' in link) return row('timeout', `webrtc: ${link.timedOut}`)
  // Not adopted: the relay stays the plane, and the report says why.
  if ('unbound' in link) return row('unbound', `webrtc: ${link.unbound}`)
  if (!live()) {
    link.close()
    return row('closed', link.via)
  }
  const network = deps.classify(link.via)
  // Whatever moved while the link was opening (a name that answered first)
  // wins: this is the way in when nothing else is.
  if (network === 'other' || deps.plane().kind !== 'relay') {
    link.close()
    return row('answered', link.via)
  }
  if ((network === 'stun' || network === 'turn') && deps.healthGate) {
    const verdict: LinkVerdict = await deps.healthGate(link).catch(() => ({ ok: false as const, why: 'the gate failed' }))
    if (!live() || deps.plane().kind !== 'relay') {
      link.close()
      return row('closed', link.via)
    }
    if (!verdict.ok) {
      link.close(verdict.why)
      return row('answered', `${link.via}: ${verdict.why}`)
    }
  }
  deps.setLink(link)
  link.onClose(() => {
    const end = link.ended()
    // How it ended is evidence for the machine it was opened to, and for no other.
    if (end && live()) {
      const rtt = end.rtt ? ` (pong ${end.rtt.p50}/${end.rtt.max} ms)` : ''
      deps.ended?.({ kind: 'rtc', name: `${link.via} closed: ${end.reason}${rtt}`, outcome: 'closed', ms: end.afterMs })
    }
    // A link the page no longer holds takes nothing with it: the one held
    // now, and the plane riding it, may be another machine's.
    if (deps.current && deps.current() !== link) return
    deps.setLink(null)
    if (deps.plane().transport === 'rtc') deps.fallBack()
  })
  deps.adopt({ origin: '', kind: network, transport: 'rtc' })
  return row('answered', link.via)
}
