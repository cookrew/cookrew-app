/**
 * THE PATH BADGE, AS A FACT ABOUT THE ORIGIN.
 *
 * Top-left of the companion bar, where the hand mark used to be: one dot and
 * one word saying how this phone is currently talking to the Mac. The phone
 * does not have to be told which path it took — it is already ON it. The
 * origin the companion was served from IS the answer:
 *
 *   a private address or *.local   → the LAN
 *   100.64/10 or *.ts.net          → the tailnet
 *   the registry's own host        → the relay
 *
 * Liveness is the other half. A dead push channel means the word is a memory,
 * not a fact, so a failed channel reads OFFLINE and a reconnecting one reads
 * PROBING no matter which host is in the address bar.
 */

import { addressFromTrustedName } from './reach-names'

/**
 * A browser permission, in the four states local-network.ts reads.
 *
 * Spelled here rather than imported so this module stays shared code with no
 * renderer dependency; the two are pinned to each other by the badge tests.
 */
export type LocalNetworkPermission = 'unsupported' | 'granted' | 'denied' | 'prompt'

export type PathState = 'LAN' | 'TAILNET' | 'STUN' | 'TURN' | 'RELAY' | 'OFFLINE' | 'PROBING'

/**
 * Where the data plane runs, as a word: STUN is the direct link between public
 * addresses, TURN the direct link through the Mac's relay node (path/rtc-adopt.ts).
 */
export type PlaneWord = 'LAN' | 'TAILNET' | 'STUN' | 'TURN' | 'RELAY'

const PLANE_WORDS: Readonly<Record<string, PlaneWord>> = { lan: 'LAN', tailnet: 'TAILNET', stun: 'STUN', turn: 'TURN' }

/** The one mapping from a data plane's kind (renderer/data-plane.ts) to its word. */
export const planeWordOf = (kind: string): PlaneWord => (Object.hasOwn(PLANE_WORDS, kind) ? PLANE_WORDS[kind] : 'RELAY')

/** What the companion's transport knows about itself. */
export type PathLink = 'live' | 'reconnecting' | 'failed'

export type PathBadgeInput = {
  readonly origin: string
  readonly link: PathLink
  /** Where cookrew.dev lives, so its host can be recognised as the relay. */
  readonly registryOrigin?: string
  /** Where the account's other machines are: the console's first level, on the console. Absent anywhere else. */
  readonly machinesUrl?: string
  readonly desktopName?: string
  readonly latencyMs?: number | null
  /**
   * The companion is racing a better path right now.
   *
   * Separate from `link`, because the two are different facts: `reconnecting`
   * means the channel this page is using is down, and probing means it is up
   * and something better may exist. Both read PROBING, and a probe must never
   * be spelled as a failing transport — that would make an idle 30-second
   * check look like a dropped connection every 30 seconds.
   */
  readonly probing?: boolean
  /**
   * THIS PAGE WAS SERVED UNDER A RELAY PREFIX, so the relay is what is
   * carrying the data plane — whatever host the address bar shows.
   *
   * The origin alone cannot answer this: a relay can be fronted by any host
   * at all, and classifying by hostname would then read LAN off a page whose
   * every request is going through cookrew.dev.
   *
   * It says only "do not read the address bar"; WHICH path is carrying the
   * data plane is `plane`, below.
   */
  readonly relayed?: boolean
  /**
   * WHICH TRANSPORT IS ACTUALLY CARRYING THE DATA PLANE (phase C3).
   *
   * Only meaningful under a prefix, and it is the whole of the promise the
   * address bar can no longer keep: the page stays at cookrew.dev for the life
   * of the session while the requests underneath move onto the WebRTC link to
   * the Mac and back. The badge is then the only thing on screen telling the
   * truth about the transport, which is why it is a supplied FACT — read off
   * the store that composes the request URLs — and never re-derived here.
   *
   * Absent means the relay, because the shell arrived over the relay and a
   * plane that has not moved has not moved.
   */
  readonly plane?: PlaneWord
  /**
   * WHY THE PLANE STAYS ON THE RELAY although the Mac answered a direct link
   * (path/companion.ts): its answer did not prove itself (shared/rtc-bind.ts).
   * Read only while the word is RELAY; absent when nothing was refused.
   */
  readonly held?: DirectHeld | null
}

/**
 * A direct link that answered and was not taken: the Mac's Cookrew sends no
 * binding (`old-mac`), this browser cannot check one (`browser`), the binding
 * did not prove the answer is the Mac's (`unproved`), this page holds no
 * sealed session to the Mac so no offer may be sent (`unpaired` / `sealing`),
 * or the offer was answered and the link never opened (`ice`).
 */
export type DirectHeld = 'old-mac' | 'browser' | 'unproved' | 'unpaired' | 'sealing' | 'ice' | 'sealedOnly'

export type PathBadgeView = {
  readonly state: PathState
  readonly word: PathState
  readonly pulsing: boolean
  readonly sentence: string
  readonly desktopName: string | null
  readonly latencyMs: number | null
  readonly switchDesktopUrl: string | null
}

/**
 * ONLY FOR RECOGNISING THE RELAY, never for building a link.
 *
 * Classifying an origin needs a guess about where the relay lives and a wrong
 * guess costs one word on a badge. Sending somebody to another machine needs
 * a FACT: `switchDesktopUrl` is the console's own first level when the page is
 * the console (`machinesUrl`), and null everywhere else, where the sheet
 * offers nothing rather than a guess at a site.
 */
export const DEFAULT_REGISTRY_ORIGIN = 'https://api.cookrew.dev'
/** Where a browser pairs with a machine by the code its New device → A phone shows (console/ConsolePairPage.tsx). */
export const DEFAULT_CONSOLE_ORIGIN = 'https://console.cookrew.dev'

const PATH_SENTENCES: Record<PathState, string> = {
  LAN: 'Direct over this Wi-Fi.',
  TAILNET: 'Via your tailnet.',
  // No server carries the packets: the two ends found each other's public addresses.
  STUN: 'Direct to your Mac over the public internet, encrypted end to end.',
  // The relay node forwards the link's packets and cannot read them: DTLS ends at the Mac.
  TURN: 'Direct to your Mac through its relay node, encrypted end to end.',
  // One sentence, and no reasons: the phone tries the direct link by itself
  // (WebRTC, path/rtc-adopt.ts), so on the relay there is nothing for the
  // reader to fix and no cause worth guessing at. The Mac reads the evidence.
  RELAY: 'Via cookrew.dev relay. It goes direct by itself when your Mac can be reached from here.',
  OFFLINE: 'Not reachable right now.',
  PROBING: 'Looking for the best way to your Mac.'
}

/**
 * The relay's sentence when a direct link answered and was refused. The
 * default one promises to go direct "when your Mac can be reached", which is
 * untrue here: it was reached, and the link was not taken on purpose.
 */
export const PATH_BADGE_COPY: Readonly<Record<DirectHeld, string>> = {
  'old-mac': 'Via cookrew.dev relay. Update Cookrew on your Mac to go direct: this version cannot prove a direct link is its own.',
  browser: 'Via cookrew.dev relay. This browser cannot check your Mac\'s signature, so it does not go direct.',
  unproved: 'Via cookrew.dev relay. A direct link answered but could not prove it was your Mac, so it was not used.',
  // The page's own state, not the Mac's: no offer may leave without a sealed session.
  unpaired: 'Via cookrew.dev relay. This browser has no sealed session with your Mac; pair it from the Mac once to go direct.',
  sealing: 'Via cookrew.dev relay. The sealed session to your Mac has not been confirmed yet.',
  ice: 'Via cookrew.dev relay. Your Mac answered, but the direct link never opened (its addresses did not connect from here).',
  // Sealed-only on the Mac: every plain relayed request is refused until this
  // device holds a sealed code (Seal 2), so the badge says what to do.
  sealedOnly: 'Via cookrew.dev relay. Your Mac now refuses plain connections. Pair this device with it once (on the Mac: New device → A phone, then type its code at console.cookrew.dev/pair) to continue.'
}

/** Strip brackets so an IPv6 literal from a URL can be matched as an address. */
const bareHost = (host: string): string => host.replace(/^\[/, '').replace(/]$/, '').toLowerCase()

const ipv4Parts = (host: string): number[] | null => {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN))
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? numbers : null
}

/**
 * 100.64/10 — the CGNAT range Tailscale hands out. It is NOT a private range
 * in the RFC 1918 sense, and calling it one would paint a tailnet hop green as
 * if it were the same Wi-Fi.
 */
export const isTailnetHostname = (host: string): boolean => {
  const h = bareHost(host)
  if (h.endsWith('.ts.net')) return true
  // fd7a:115c:a1e0::/48 is Tailscale's ULA block.
  if (h.startsWith('fd7a:115c:a1e0')) return true
  const v4 = ipv4Parts(h)
  return !!v4 && v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127
}

export const isLanHostname = (host: string): boolean => {
  const h = bareHost(host)
  if (isTailnetHostname(h)) return false
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true
  const v4 = ipv4Parts(h)
  if (v4) {
    if (v4[0] === 10 || v4[0] === 127) return true
    if (v4[0] === 192 && v4[1] === 168) return true
    if (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) return true
    if (v4[0] === 169 && v4[1] === 254) return true
    return false
  }
  if (h.includes(':')) {
    // Unique-local (fc00::/7) and link-local (fe80::/10), minus the tailnet
    // block already claimed above.
    if (/^f[cd]/.test(h)) return true
    if (/^fe[89ab]/.test(h)) return true
    if (h === '::1') return true
  }
  return false
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).hostname
  } catch {
    return ''
  }
}

/** The transport-blind reading: what the address bar alone says. */
export const classifyOrigin = (
  origin: string,
  registryOrigin: string = DEFAULT_REGISTRY_ORIGIN
): PathState => {
  const host = hostOf(origin)
  if (!host) return 'OFFLINE'
  /**
   * A MAC'S OWN NAME IS THE ADDRESS IT SPELLS, NOT THE ZONE IT SITS IN.
   *
   * The console never reaches a Mac by name (2026-11-16), but until the
   * desktop stops handing its names out (lane LAN step D) a phone can still
   * load the page a Mac serves itself at `192-168-2-40.<id>.d.cookrew.dev`,
   * and every byte of that page stays on the Wi-Fi. Calling it RELAY is the
   * one reading the badge exists to prevent. Goes with the names.
   */
  const spelled = addressFromTrustedName(host)
  if (spelled !== null) return isTailnetHostname(spelled) ? 'TAILNET' : isLanHostname(spelled) ? 'LAN' : 'RELAY'
  const registryHost = hostOf(registryOrigin)
  if (registryHost && bareHost(host) === bareHost(registryHost)) return 'RELAY'
  if (isTailnetHostname(host)) return 'TAILNET'
  if (isLanHostname(host)) return 'LAN'
  // A public name that is not the registry: something is fronting the desktop,
  // and the only honest word for a path we cannot name is the relay's.
  return 'RELAY'
}

export const pathBadgeView = (input: PathBadgeInput): PathBadgeView => {
  const registryOrigin = input.registryOrigin ?? DEFAULT_REGISTRY_ORIGIN
  const state: PathState =
    input.link === 'failed'
      ? 'OFFLINE'
      : input.link === 'reconnecting' || input.probing === true
        ? 'PROBING'
        : input.relayed === true
          ? // A dead or reconnecting channel still outranks this: OFFLINE is a
            // fact about the transport, and the plane is a fact about the path.
            (input.plane ?? 'RELAY')
          : classifyOrigin(input.origin, registryOrigin)
  return {
    state,
    word: state,
    pulsing: state === 'PROBING',
    sentence: state === 'RELAY' && input.held ? PATH_BADGE_COPY[input.held] : PATH_SENTENCES[state],
    desktopName: input.desktopName ?? null,
    latencyMs: typeof input.latencyMs === 'number' ? input.latencyMs : null,
    switchDesktopUrl: input.machinesUrl ?? null
  }
}
