import { heldScope, machineScope, registerScopeState, scopeBase } from '../machine-scope'
import { onSealPinned, sealedFetchFor } from './seal-plane'
import { clientBase } from '../api-base'
import { cookrew, isRemoteMode } from '../api'
import { authHeaders } from '../auth-gate'
import { PATH_REPORT_ROUTE } from '../../../shared/path-report'
import { currentBrowser } from '../browser-family'
import { createPathReporter, postPathReport } from './report'
import { adoptRtcLink, classifyLinkVia, type RtcRow } from './rtc-adopt'
import { publicStunFor } from './rtc-stun'
import { checkLinkHealth, type LinkVerdict } from './link-health'
import type { RtcLink } from './rtc-link'
import { RTC_EVERY_MS, RTC_QUICK_MS, RTC_REFUSED_EVERY_MS, boundKnock, heldAfter, knockGapAfter } from './rtc-trust'
import { lastOfferSealOutcome, postRtcOffer } from './rtc-offer'
import { heldRtcLink, rtcLink, setRtcLink } from '../rtc-plane'
import { planeWordOf, type PlaneWord } from '../../../shared/path-badge'
import { pageContext } from './page-context'
import type { PathReport } from '../../../shared/path-report'
import { dataPlane, fallBackToRelay, setDataPlane, subscribeDataPlane } from '../data-plane'
import { localNetworkState } from '../local-network'
import { localNetworkGate, setLocalNetwork } from '../local-network-gate'
import { HOLD_REPEAT_WINDOW_MS, KEEPS_PER_WINDOW, planeHealth, setPlaneLiveProbe, type LinkHealth } from '../plane-health'
import { followDataPlane } from '../plane-streams'
import { onStreamDeath } from '../stream-watch'
import { forgetLatency, setDirectHeld, subscribePathLink } from '../path-link'
import { startRaceLoop } from './race-loop'
import { memberRoom } from '../room-scope'
import { browserConnection, leaveDirectPlane, onCellular, watchNetworkMoves } from './radio'

/**
 * THE NEARER PATH, PLUGGED INTO A REAL PHONE.
 *
 * A companion under the relay base (the console, and the phone page, which is
 * the same bundle) reaches its Mac two ways and no others: over the relay,
 * which is how the page arrived, and over the WebRTC link it knocks open by
 * itself (path/rtc-adopt.ts). The page never leaves cookrew.dev; the DATA
 * PLANE moves onto the link and back, and the badge is the only thing that
 * changes on screen.
 *
 * NO NAMES (2026-11-16). The Mac's per-machine names under d.cookrew.dev, the
 * race that probed them, the registry's zone and verify routes that vouched
 * for them, and the navigating switch a root-served page ran onto a bare LAN
 * address are all gone. A page a Mac serves itself is already on the Mac and
 * stays where it is.
 *
 * IT DOES NOTHING ON THE DESKTOP, and nothing on a page the Mac serves itself.
 */

/** The word the badge, the store and the report all use for where this ended up. */
const settledPlane = (): PlaneWord => planeWordOf(dataPlane().kind)

/**
 * READ THE LOCAL-NETWORK PERMISSION, AND TELL THE REST OF THE APP.
 *
 * One local read per race, no request: the report carries it to the Mac.
 * Nothing on screen draws it (the WebRTC link does not need it).
 */
const readLocalNetwork = async (): Promise<void> => {
  setLocalNetwork(await localNetworkState().catch(() => 'unsupported' as const))
}

/**
 * ONE REPORT PER RACE, TO THE MAC, ONLY ON THE SEALED RELAY ROAD.
 *
 * Built once at start rather than per race, because the one-at-a-time guards
 * live inside it (path/report.ts). The sender is always sealedFetchFor: the
 * direct RTC plane does not carry seal proof and the server refuses it. The
 * URL deliberately uses the relay base even if an origin plane returns.
 */
const pathReporter = (): ReturnType<typeof createPathReporter> =>
  createPathReporter({
    post: (report) =>
      postPathReport(report, {
        url: `${clientBase()}${PATH_REPORT_ROUTE}`,
        headers: authHeaders(),
        // The report names the Mac's addresses: the sealed session or nothing,
        // never planeFetch, which goes plain when no session is pinned (path/report.ts).
        sealed: sealedFetchFor
      })
  })
let tellTheDesktop = pathReporter()

/**
 * THE ORDER (2026-11-29), STRICT: HTTPS from the first request and always
 * underneath; a direct link first (LAN/tailnet, plus the public STUN path when
 * the machine is at the Hong Kong node, path/rtc-stun.ts); TURN through that
 * node only on a bounded second knock; HTTPS whenever both fail. A link is
 * taken when it answers a ping (path/link-health.ts), never for being faster
 * than HTTPS, and never kept from the plane for being slower.
 *
 * THE SECOND KNOCK IS OWED BY EVIDENCE: the first was answered and PROVED by
 * the Mac's signature, and its link never opened or opened unusable. A refused
 * answer owes nothing (the relay could be in the middle), and neither does a
 * silence. The TURN knock is made once; whatever it does, the next one is the
 * ordinary knock after the ordinary gap.
 */
let turnOwed = false
/**
 * A TURN link that opened and failed its health check: TURN is not asked for
 * again until then, so a broken allocation is not made every knock. Health
 * only; latency never sets it. A network move or another machine clears it.
 */
export const TURN_UNHEALTHY_COOLDOWN_MS = 10 * 60_000
let turnUnhealthyUntil = 0
/** May a knock on this machine ask for TURN: the public paths apply and TURN did not just fail its health. */
const turnUsable = (machineId: string | null): boolean => publicStunFor(machineId) !== null && Date.now() >= turnUnhealthyUntil
/**
 * Moves with each network change: a knock that started on the last network
 * learned nothing about this one, so it neither adopts nor owes a retry.
 */
let networkEpoch = 0

/** The gate on a public link (path/link-health.ts): it pongs, or it is closed and the plane stays on HTTPS. */
const healthGate = async (link: RtcLink): Promise<LinkVerdict> => {
  const verdict = await checkLinkHealth(link)
  if (!verdict.ok && classifyLinkVia(link.via) === 'turn') turnUnhealthyUntil = Date.now() + TURN_UNHEALTHY_COOLDOWN_MS
  return verdict
}

/** After a link ends, the race that knocks it open again waits this long (the plane moves first). */
const RACE_AFTER_END_MS = 300
let lastRtcAt = 0
/**
 * One WebRTC attempt per this long at most: each one opens a peer on the Mac
 * (RTC_EVERY_MS), and longer after a refused answer (path/rtc-trust.ts).
 */
let rtcGapMs = RTC_EVERY_MS
/** Knocks in a row that were answered by silence: the first few wait RTC_QUICK_MS (path/rtc-trust.ts). */
let quietKnocks = 0

/**
 * A reason to knock now rather than after the gap (the network moved, the Mac
 * said its addresses did), unless the last answer was refused: the reach push
 * rides the relay, which could send one whenever it liked and so cut the wait
 * after a refusal short. A change of machine resets both (below).
 */
const owedAKnock = (): void => {
  if (rtcGapMs !== RTC_REFUSED_EVERY_MS) lastRtcAt = 0
}
/** How the last adopted link ended, carried by the next report and then dropped. */
let lastEnd: RtcRow | null = null
/** When an ended link let the next knock skip the gap, within HOLD_REPEAT_WINDOW_MS. */
let quickKnocks: readonly number[] = []

// All of the above is ONE machine's: the last report sent to it (and so what
// the next one may leave out), and when it was last knocked on. Kept across a
// change of machine, the last knock would hold the next machine's direct link
// back for two minutes it never earned.
registerScopeState('path switch memory', () => {
  tellTheDesktop = pathReporter()
  lastRtcAt = 0
  rtcGapMs = RTC_EVERY_MS
  quietKnocks = 0
  lastEnd = null
  quickKnocks = []
  turnOwed = false
  turnUnhealthyUntil = 0
  networkEpoch += 1
})

/**
 * THE DIRECT LINK BY WEBRTC (path/rtc-adopt.ts), tried on the relay only and
 * at most every two minutes after one that did not open. When it opens, the
 * plane is LAN, TAILNET, STUN or TURN by the Mac's word and the data moves
 * onto it; its row rides the path report. `onEnd` hears when an adopted link
 * ends. The page is never held for it: every request rides HTTPS meanwhile.
 */
const rtcKnock = async (onEnd: () => void, live: () => boolean, retry: (delay: number | null) => void): Promise<RtcRow[]> => {
  if (typeof RTCPeerConnection !== 'function' || dataPlane().kind !== 'relay') return []
  const at = Date.now()
  if (at - lastRtcAt < rtcGapMs) return []
  lastRtcAt = at
  // THE ANSWER CROSSES THE RELAY: it is set only when the Mac's device
  // signature verifies over this page's offer (path/rtc-trust.ts), for the
  // machine in scope AS THIS KNOCK STARTS. One that does not is no link, and a row.
  // The offer and answer carry both sides' addresses: inside the sealed
  // session whenever this page has one (path/rtc-offer.ts, lane LAN step 2).
  const machineId = machineScope().machineId
  const epoch = networkEpoch
  // Still this knock's machine, network and relay plane: asked again AFTER the
  // offer is gathered, before anything is posted. Gathering takes seconds,
  // and postRtcOffer addresses the machine in scope when it is called: a knock
  // whose machine was left meanwhile would hand its offer to the next one.
  const current = (): boolean => live() && epoch === networkEpoch && dataPlane().kind === 'relay'
  // The public STUN server, when the machine is at the Hong Kong node and the
  // page has not opted out. Public: nothing is fetched for it.
  const stun = publicStunFor(machineId)
  // TURN only on the second knock, owed by the first's evidence (above).
  const turn = turnOwed && turnUsable(machineId)
  turnOwed = false
  const knock = boundKnock({
    machineId,
    post: (sdp) => (current() ? postRtcOffer(sdp, turn ? { turn: true } : { stun: stun !== null }) : Promise.resolve(null)),
    ...(stun !== null ? { ice: async () => stun } : {})
  })
  const probe = await adoptRtcLink({
    connect: knock.connect,
    live,
    current: heldRtcLink,
    plane: dataPlane,
    adopt: setDataPlane,
    fallBack: fallBackToRelay,
    setLink: setRtcLink,
    // A link that ended, however it ended (the Mac restarted, the Wi-Fi
    // blinked, the watchdog gave it up), is knocked open again at once rather
    // than after the two-minute gap: the gap is for a Mac that never answered,
    // not for one that just did. Before 2026-10-24 only a link that closed
    // itself got this; one the watchdog let go waited the full gap on RELAY.
    // A link that keeps ending gets the gap back after KEEPS_PER_WINDOW.
    ended: (row) => {
      lastEnd = row
      const at = Date.now()
      quickKnocks = quickKnocks.filter((knocked) => at - knocked < HOLD_REPEAT_WINDOW_MS)
      if (quickKnocks.length < KEEPS_PER_WINDOW) {
        quickKnocks = [...quickKnocks, at]
        lastRtcAt = 0
      }
      onEnd()
    },
    classify: classifyLinkVia,
    healthGate
  }).catch(() => null)
  // Only for the machine and network this knock was for: the badge's reason
  // for the relay (path-link.ts), how long until the next knock, and whether
  // the TURN knock is owed.
  if (live() && epoch === networkEpoch) {
    const held = heldAfter(knock.verdict())
    if (held !== undefined) setDirectHeld(held)
    const verdict = knock.verdict()
    // Answered, and the link never opened: the row's name carries the stage (rtc-link.ts).
    if (!verdict.verified && verdict.refused === null) {
      // Answered and never opened, or no offer at all: the page can say which.
      if (probe !== null && /never opened/.test(probe.name)) setDirectHeld('ice')
      else {
        const seal = lastOfferSealOutcome()
        if (seal === 'no-code' || seal === 'old-mac') setDirectHeld('unpaired')
        else if (seal === 'undecided') setDirectHeld('sealing')
      }
    }
    quietKnocks = !verdict.verified && verdict.refused === null ? quietKnocks + 1 : 0
    rtcGapMs = knockGapAfter(verdict, rtcGapMs, quietKnocks)
    // The wait runs from the refusal: a push that landed while the knock was
    // out (the relay knows when one is) zeroed the clock it started on.
    if (knock.verdict().refused !== null) lastRtcAt = Date.now()
    const quick = !verdict.verified && verdict.refused === null && rtcGapMs === RTC_QUICK_MS
    retry(quick ? Math.max(0, lastRtcAt + rtcGapMs - Date.now()) : null)
    // The Mac proved itself and no direct link came of it (never opened, or
    // opened and unusable): the knock that asks for TURN is owed now, once.
    const neverOpened = probe !== null && probe.outcome === 'timeout' && /never opened/.test(probe.name)
    const unusable = probe !== null && probe.outcome === 'answered' && dataPlane().transport !== 'rtc'
    if (!turn && verdict.verified && (neverOpened || unusable) && dataPlane().kind === 'relay' && turnUsable(machineId)) {
      turnOwed = true
      lastRtcAt = 0
      retry(RACE_AFTER_END_MS)
    }
  }
  return probe ? [probe] : []
}

/** The race's report to the Mac, with the WebRTC attempt's row when one ran. */
const reportRace = async (report: PathReport, rtc: readonly RtcRow[]): Promise<void> => {
  const ended = lastEnd ? [lastEnd] : []
  lastEnd = null
  const probes = [...ended, ...rtc]
  // The plane AFTER the attempt: a link that opened makes this LAN, and a
  // report that still said RELAY would read as a link that never came up.
  await tellTheDesktop(probes.length > 0 ? { ...report, plane: settledPlane(), probes } : report)
}

/** What a race reports: the WebRTC rows, and nothing when there are none. */
const reportLinkRows = (rtc: readonly RtcRow[]): void => {
  if (rtc.length === 0 && !lastEnd) return
  void reportRace(
    {
      at: Date.now(),
      plane: settledPlane(),
      permission: localNetworkGate(),
      browser: currentBrowser(),
      attempts: [],
      context: pageContext()
    },
    rtc
  )
}

/** window, as the watchers here need it. */
const listen = (event: string, listener: () => void): (() => void) => {
  window.addEventListener(event, listener)
  return () => window.removeEventListener(event, listener)
}

const startPlaneSwitch = (): (() => void) => {
  const health = planeHealth()
  // Set by the loop at start; the ONE-AT-A-TIME guard stays the loop's, so a
  // push from the Mac cannot start a second race beside the timer's.
  let raceNow: () => void = () => undefined
  // A link that ended while the page is in front is knocked open again within
  // a second, not at the next minute's race.
  // One asked for while a race is running is run when it is done; the loop
  // would drop it (one at a time).
  let soon: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let racing = false
  let again = false
  let stopped = false
  // THIS SWITCHER IS FOR ONE MACHINE, the one in scope when it started. A race
  // waits on the network for seconds; one that comes back after the switcher
  // was stopped, or after another machine was entered, has learned something
  // about a machine the page no longer talks to. It adopts nothing, reports
  // nothing and remembers nothing.
  const sameMachine = heldScope()
  const live = (): boolean => !stopped && sameMachine()
  const raceSoon = (): void => {
    if (stopped || document.visibilityState !== 'visible' || soon !== null) return
    soon = setTimeout(() => {
      soon = null
      if (racing) again = true
      else raceNow()
    }, RACE_AFTER_END_MS)
  }
  // Only quick silent retries need their own clock; normal and refused gaps stay
  // on the minute loop. The guarded race handles overlap and stale machines.
  const retry = (delay: number | null): void => {
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
    if (delay === null) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (live() && document.visibilityState === 'visible') raceSoon()
    }, delay)
  }
  // The watchdog asks the link before it gives up the plane (plane-health.ts).
  setPlaneLiveProbe((reason) => (dataPlane().transport === 'rtc' ? (rtcLink()?.probe(reason) ?? null) : null))
  // The link store announces on EVERY change it holds — latency, the
  // desktop's name — and only the transport's own state is evidence about the
  // plane. Without this the latency recorded by each successful request would
  // read as "the channel is live" and quietly disarm the watchdog that is
  // waiting to see whether a dropped stream comes back.
  let lastLink: LinkHealth | null = null
  /** One race: the link, and a report of how it went. */
  const racePlane = async (): Promise<void> => {
    // Asked for by something that outlived the switcher: there is no race to
    // run, and none to charge the next machine's two-minute knock for.
    if (!live()) return
    // THE LINK FIRST: it opens in about a second where it opens at all.
    // A hold means the plane just failed; the race after the hold knocks.
    // ON A RADIO THERE IS NO LAN TO KNOCK ON (path/radio.ts): a Mac's own
    // candidates are its LAN addresses, and a knock from 5G spent ~10 s of
    // gathering and waiting to learn it. WebRTC over the tailnet never opened
    // from a phone (cookrew-webrtc-lan). A MAC AT THE HONG KONG NODE is the
    // exception: the first knock offers public STUN addresses (path/rtc-stun.ts),
    // and the TURN knock may follow it. Never TURN first, on a radio or not.
    const radioOnly = onCellular() && publicStunFor(machineScope().machineId) === null
    const knocked = health.held() || radioOnly ? [] : await rtcKnock(raceSoon, live, retry)
    if (!live()) return
    // A local read and no request; the report below carries it to the Mac.
    await readLocalNetwork()
    if (!live()) return
    // The link's rows reach the Mac; a race that tried nothing reports nothing.
    reportLinkRows(knocked)
  }

  const offs: (() => void)[] = [
    () => setPlaneLiveProbe(null),
    () => {
      stopped = true
      if (soon !== null) clearTimeout(soon)
      if (retryTimer !== null) clearTimeout(retryTimer)
    },
    followDataPlane(),
    // The badge's latency is a measurement of the path it was taken on, and
    // the smoothing that keeps it steady within a path makes it a lie across
    // one. So a switch drops it and the next request re-establishes it.
    subscribeDataPlane(forgetLatency),
    // A STREAM THAT WENT SILENT ON A DIRECT PLANE is the path dying under it
    // (Tailscale down, the Wi-Fi gone), or the stream stuck behind bulk on a
    // link that is fine. The link is asked, which takes a ping, and the plane
    // given up only when it does not answer — no grace on top of the silence.
    // A stream that never opened is one failed connect; a phone that slept
    // blames nothing (stream-watch.ts).
    onStreamDeath((why) => {
      if (dataPlane().kind === 'relay') return
      if (why === 'silent') health.suspect('a stream went silent')
      else if (why === 'never-opened') health.note(false)
    }),
    // AND RACE AGAIN THE MOMENT A HOLD ENDS. The loop ticks once a minute, so
    // a link that came back waited up to a minute past its hold.
    (() => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const off = subscribeDataPlane((next) => {
        if (timer !== null) clearTimeout(timer)
        timer = null
        if (next.kind !== 'relay' || !health.held()) return
        timer = setTimeout(() => {
          timer = null
          raceNow()
        }, Math.max(0, health.holdEndsAt() - Date.now()) + 250)
      })
      return () => {
        off()
        if (timer !== null) clearTimeout(timer)
      }
    })(),
    // A plane that is no longer the link (the health watchdog fell back) lets
    // the link go, so the Mac's peer is freed.
    // Its end row says why: the watchdog's reason when it gave the plane up.
    subscribeDataPlane((next) => {
      if (next.transport !== 'rtc') rtcLink()?.close((health.held() ? health.lastReason() : null) ?? 'the plane moved')
    }),
    () => rtcLink()?.close('the page left'),
    // Back to the front: a link that died while the phone slept is found in
    // seconds (path/rtc-link.ts · check), not when the heartbeat gets to it.
    listen('visibilitychange', () => {
      if (document.visibilityState === 'visible') rtcLink()?.check()
    }),
    // The push channel is the first thing to notice a plane that has died, so
    // its state is fed to the health watchdog rather than only to the badge.
    subscribePathLink((state) => {
      if (state.link === lastLink) return
      lastLink = state.link
      health.link(state.link)
    }),
    // THE PHONE MOVED NETWORKS (Wi-Fi to 5G fires no `online`): a direct
    // plane proved on the last network is let go now, not when the heartbeat
    // notices 5-15 s later, and the race after it finds what this one offers
    // (path/radio.ts). Reads caught by the move go again on the relay
    // (plane-fetch.ts), so the views keep their numbers.
    watchNetworkMoves(
      () => {
        if (!live()) return
        // A new network is owed a knock now, not two minutes after the last one,
        // starting from the top of the order; a knock still out was for the last one.
        owedAKnock()
        turnOwed = false
        turnUnhealthyUntil = 0
        networkEpoch += 1
        leaveDirectPlane({ plane: dataPlane, link: heldRtcLink, fallBack: fallBackToRelay }, 'the network changed')
        raceSoon()
      },
      { connection: browserConnection(), on: listen }
    ),
    // THE MAC SAID ITS ADDRESSES MOVED (it woke on another Wi-Fi). Its link
    // candidates are new, so the knock is owed now rather than after the gap.
    cookrew().onReachChanged?.(() => {
      if (!live()) return
      owedAKnock()
      raceNow()
    }) ?? ((): void => undefined),
    // THE MAC WAS JUST FOUND TO SPEAK SEALED (path/seal-plane.ts). A knock
    // skipped while that was undecided (path/rtc-offer.ts) is owed now, not
    // after the gap. Only for the machine in scope; a refusal's wait holds.
    onSealPinned((base) => {
      if (!live() || base !== scopeBase()) return
      owedAKnock()
      raceNow()
    }),
    startRaceLoop({
      ready: (run) => void (raceNow = run),
      race: async () => {
        racing = true
        try {
          await racePlane()
        } finally {
          racing = false
          if (again) {
            again = false
            raceSoon()
          }
        }
      }
    })
  ]
  return () => offs.forEach((off) => off())
}

/**
 * Start looking for a nearer path, or answer with a no-op teardown.
 *
 * Called once at boot. The guards are here rather than at the call site so
 * main.tsx does not have to know what a path is. Only a page under the relay
 * base looks: a page the Mac serves itself is already talking to the Mac, and
 * it stays where it is — nothing here ever navigates.
 */
export const startCompanionPathSwitch = (): (() => void) => {
  // A room's member holds no key for the sandbox: the relay, on the guest line, is the one way there (room-scope.ts).
  if (!isRemoteMode() || clientBase() === '' || memberRoom() !== null) return (): void => undefined
  return startPlaneSwitch()
}
