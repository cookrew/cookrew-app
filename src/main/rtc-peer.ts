/**
 * THE MAC'S END OF A WEBRTC LINK — a direct path no resolver, no proxy rule
 * and no certificate authority stands in.
 *
 * The companion on cookrew.dev cannot reach this Mac on the home Wi-Fi: the
 * trusted name is redirected by the phone's proxy or resolver, and the bare
 * address has no certificate the phone trusts (2026-10-17, the owner's
 * iPhone). WebRTC needs neither. The phone sends an offer over the relay it
 * is already on; this Mac answers with candidates on exactly the addresses
 * it publishes (its LAN address first, then its tailnet address), ICE finds
 * the direct pair, and DTLS is authenticated by the fingerprints in the two
 * SDPs.
 *
 * THE RELAY READS BOTH SDPs, so the fingerprints alone would let it swap them
 * and sit in the middle. The answer therefore goes out with a binding
 * (shared/rtc-bind.ts · `bind`): the offer's fingerprints as this Mac received
 * them and the answer's, signed by this Mac's account device key. The console
 * sets the answer only when that verifies over its own offer, for the machine
 * whose id is the key's hash. This proves the Mac to the console; the console
 * is proved to the Mac as before, by the token on every request it carries.
 *
 * Probe round (P0): one data channel, `cookrew-probe`, that answers a ping
 * with this Mac's device id. Since round P1 the link carries the data plane
 * too: requests and streams on `cookrew-bridge`, and each WebSocket (the
 * browser card's live view) on a channel of its own.
 */

import type { RTCDataChannel, RTCPeerConnection } from 'werift'
import { BRIDGE_BODY_MAX, createCanvasBridge, loopbackDialer, RELAY_MARKER, type BridgeDialer } from './canvas-bridge'
import { dialLoopbackSocket, type LoopbackSocket, type LoopbackSocketDeps } from './ws-client'
import { createJoiner, socketPathOf, splitMessage } from '../shared/rtc-socket-chunks'
import { RELAY_DEVICE_HEADER, RELAY_DEVICE_NAME_HEADER } from './relay-device'
import { decodeFrame, encodeFrame } from '../shared/relay-frame'
import { createRtcOutbox, type RtcOutbox } from './rtc-outbox'
import { isBrowserFrame } from './socket-bridge'
import { makeRtcBind, type RtcBind, type RtcBindSigner } from '../shared/rtc-bind'
import { DIRECT_LINE_MARKER } from './seal-proof'
import { ATTACH_UPLOAD_MAX, isAttachUpload } from './attachments'
import type { RtcTurnServers } from './rtc-turn'
import { releaseTurnAllocations } from './rtc-turn-release'
import { ipv4Class, isPublicIpv4 } from './rtc-address'
import { gatherReflexive, quietDefaultStun } from './rtc-gather'
import { countCandidates, countNear, linkKind, type Network, type RtcLinkEntry, type RtcRefusal, type RtcStage, type RtcViewerStep, viewerEntry } from './rtc-links-log'
import { localInterfaces } from './local-interfaces'
import { trustedStunAddress, type RtcNodeLine } from './rtc-trusted-node'
import { werift } from './werift-lazy'

export type { RtcTurnServers } from './rtc-turn'

export const RTC_PROBE_LABEL = 'cookrew-probe'
/**
 * THE DATA PLANE (round P1): the relay's own frame protocol (canvas-bridge.ts,
 * shared/relay-frame.ts) carried on a data channel instead of the relay's
 * line. Every request the phone makes becomes a loopback request to this
 * Mac's companion server, exactly as a relayed one does.
 */
export const RTC_BRIDGE_LABEL = 'cookrew-bridge'
/** Raw bytes per chunk frame: 16 KB is the message size every browser takes. */
export const RTC_CHUNK = 16 * 1024
/**
 * The largest ATTACHMENT the direct link takes. No registry stands in the
 * way here, so the relay's 4 MB is not this link's to keep for an upload
 * (2026-11-24, a 10 MB video from the owner's phone was refused
 * `body-too-large`). Every other route keeps the relay's ceiling.
 */
export const RTC_BODY_MAX = ATTACH_UPLOAD_MAX
/**
 * Request bodies one link may hold at once while they arrive: two attachments
 * at the largest, and a bound on what one link can make the main process hold
 * (the attach route reads its own copy as well). A prompt box sends a phone's
 * files one at a time (use-prompt-attach.ts), so two is a second box at once.
 */
export const RTC_BODY_BUDGET = 2 * RTC_BODY_MAX

/** How large a body this request may have on the direct link. */
export const rtcBodyMaxFor = (method: string, path: string): number =>
  isAttachUpload(method, path) ? RTC_BODY_MAX : BRIDGE_BODY_MAX
/**
 * A socket holding this many bytes not yet sent stops reading the companion
 * until it is down to the low mark. A browser card's frames never get there
 * (an unsent frame is replaced by the next, rtc-outbox.ts); this is for
 * everything else a socket might send in bulk.
 */
export const RTC_SOCKET_HIGH = 1024 * 1024
export const RTC_SOCKET_LOW = 256 * 1024
/**
 * WebRTC's `disconnected` is a blip as often as an end — a phone's Wi-Fi
 * power saving drops a few consent checks and the pair comes back on its own.
 * The peer is closed only if it has not come back within this.
 */
export const RTC_DISCONNECT_GRACE_MS = 15_000
/**
 * A link that has said nothing for this long is gone: the phone pings every
 * 10 s (path/rtc-link.ts), so silence this long is a page that went away
 * without a goodbye, or a phone asleep with the app in the background.
 */
export const RTC_SILENT_MS = 60_000
/** A peer nobody finished with is closed after this long. */
export const RTC_PEER_TTL_MS = 30_000
/** Peers open at once; past it the one heard from longest ago is closed to make room. */
export const RTC_MAX_PEERS = 6
/**
 * TURN answers held at once. Each holds an allocation on the node against the
 * account's user-quota and the node's total-quota (16 each on the HK node);
 * past this an answer is LAN and tailnet only.
 */
export const RTC_MAX_TURN_PEERS = 2
/** How long gathering may take before the answer goes out with what it has. */
export const RTC_GATHER_MS = 2_000
/**
 * With TURN: the allocation is two round trips to the node, on top of the
 * hosts. Measured from the owner's Mac to the HK node 2026-11-29: ~570 ms a
 * round trip, the first packet ~2 s.
 */
export const RTC_TURN_GATHER_MS = 4_000
/**
 * How long an answer waits for the node's TURN credentials (rtc-turn.ts).
 * Held for 80% of their life once asked (rtc-turn.ts); past this the answer
 * goes as today, and the ask goes on and serves the next one.
 */
export const RTC_TURN_WAIT_MS = 3_000
/** How long the first stage waits for the trusted node's STUN answers (one round trip to HK, ~570 ms, and retries). */
export const RTC_STUN_GATHER_MS = 2_500

/** The name a TURN-relayed link goes by, to the phone and in the log: its node, never an address. */
export const turnVia = (node: string): string => `turn:${node}`

/** A candidate line's type: what follows `typ`. */
const typeOf = (parts: readonly string[]): string | undefined => {
  const at = parts.indexOf('typ')
  return at === -1 ? undefined : parts[at + 1]
}

/** The relay candidate as offered: lowest priority, and not the public address it was mapped from. */
const relayLine = (parts: readonly string[]): string => {
  const out = [...parts]
  // type preference 0 (relay), component 1: every host pair outranks it.
  out[3] = String(65535 * 2 ** 8 + 255)
  const raddr = out.indexOf('raddr')
  if (raddr !== -1) out[raddr + 1] = '0.0.0.0'
  const rport = out.indexOf('rport')
  if (rport !== -1) out[rport + 1] = '0'
  return `a=candidate:${out.join(' ')}`
}

/** A candidate line's value after `key` (`raddr`, `rport`). */
const valueAfter = (parts: readonly string[], key: string): string | undefined => {
  const at = parts.indexOf(key)
  return at === -1 ? undefined : parts[at + 1]
}

const isPort = (text: string | undefined): boolean => text !== undefined && /^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535

/** Local preference by the host's rank: the first published host highest. */
const rankedPriority = (typePreference: number, index: number): string => String(typePreference * 2 ** 24 + (65535 - index * 1000) * 2 ** 8 + 255)

export interface CandidateOptions {
  /** The relay candidate this Mac holds at its node's TURN server, offered last. */
  readonly relay?: boolean
  /** Reflexive (public) candidates of the published hosts, below every host. */
  readonly stun?: boolean
  /** With `stun`: only these sockets ("address port") may vouch for one (rtc-gather.ts). */
  readonly stunFrom?: ReadonlySet<string>
}

/**
 * Keep only host candidates on the given hosts, best first: the first host
 * gets the highest priority. With `stun`, a UDP srflx too, but only one whose
 * address is public and whose base (raddr/rport) is a published host's own
 * socket in this same SDP, below every host. With `relay`, the relay
 * candidate this Mac holds at its node's TURN server, last. No other
 * interface is offered, and an exact repeat of a line once. Pure, so the rule
 * that decides LAN over tailnet over public is a function a test can call.
 */
export const candidatesOn = (sdp: string, hosts: readonly string[], options: CandidateOptions = {}): string => {
  const rank = new Map(hosts.map((host, index) => [host, index]))
  const lines = sdp.split(/\r?\n/)
  const partsOf = (line: string): string[] => line.slice('a=candidate:'.length).split(' ')
  const hostSockets = new Set(
    lines.flatMap((line) => {
      if (!line.startsWith('a=candidate:')) return []
      const parts = partsOf(line)
      return typeOf(parts) === 'host' && parts[2]?.toLowerCase() === 'udp' && rank.has(parts[4]) ? [`${parts[4]} ${parts[5]}`] : []
    })
  )
  const reflexive = (parts: readonly string[]): string[] => {
    const base = `${valueAfter(parts, 'raddr')} ${valueAfter(parts, 'rport')}`
    const index = rank.get(valueAfter(parts, 'raddr') ?? '')
    if (options.stun !== true || index === undefined || parts[2]?.toLowerCase() !== 'udp') return []
    if (!isPublicIpv4(parts[4]) || !isPort(parts[5]) || !hostSockets.has(base)) return []
    if (options.stunFrom !== undefined && !options.stunFrom.has(base)) return []
    // type preference 100 (srflx): under every host (126), over the relay (0).
    return [`a=candidate:${[...parts.slice(0, 3), rankedPriority(100, index), ...parts.slice(4)].join(' ')}`]
  }
  const seen = new Set<string>()
  return lines
    .flatMap((line) => {
      if (!line.startsWith('a=candidate:')) return [line]
      if (seen.has(line)) return []
      seen.add(line)
      const parts = partsOf(line)
      const type = typeOf(parts)
      if (type === 'relay') return options.relay === true ? [relayLine(parts)] : []
      if (type === 'srflx') return reflexive(parts)
      if (type !== 'host') return []
      const index = rank.get(parts[4])
      if (index === undefined) return []
      // type preference 126 (host), local preference by rank, component 1.
      return [`a=candidate:${[...parts.slice(0, 3), rankedPriority(126, index), ...parts.slice(4)].join(' ')}`]
    })
    .join('\r\n')
}

/** As much of werift's candidate pair as the rule reads. */
export interface RtcPairLike {
  readonly localCandidate: { readonly type: string; readonly host: string }
  readonly remoteCandidate: { readonly type: string; readonly host?: string }
}

/** What a link on a public pair is called: never either address. */
export const RTC_DIRECT_STUN = 'direct:stun'

const remoteClass = (pair: RtcPairLike) => (pair.remoteCandidate.host === undefined ? 'invalid' : ipv4Class(pair.remoteCandidate.host))

/**
 * WHICH PAIRS ICE MAY CHECK. From a published host, as before; from the relay
 * candidate only when this answer has TURN. Never to the phone's own relay
 * candidate: at the same node it cannot pair (coturn refuses its own address
 * as a peer), and from a host it would be a link named LAN that rides a TURN.
 * From a host to a phone's PUBLIC address only in a stage that asks for it
 * (`publicPeers`: STUN or TURN); never to a link-local, reserved or other
 * restricted address, and a phone's srflx only when it is public.
 */
export const rtcPairAllowed = (pair: RtcPairLike, hosts: readonly string[], relay: boolean, publicPeers = false): boolean => {
  if (pair.remoteCandidate.type === 'relay') return false
  if (pair.localCandidate.type === 'relay') return relay
  if (pair.localCandidate.type !== 'host' || !hosts.includes(pair.localCandidate.host)) return false
  const remote = remoteClass(pair)
  if (remote === 'public') return publicPeers
  return remote !== 'restricted' && pair.remoteCandidate.type !== 'srflx'
}

/**
 * What a link is called, from the pair ICE settled on: the node (`turnVia`) on
 * the relay candidate, `direct:stun` on a public pair, else the address this
 * Mac answered on (its LAN or tailnet address, which the phone already has).
 */
export const rtcPairName = (pair: RtcPairLike, turnNode: string | null): string | null => {
  if (pair.localCandidate.type === 'relay') return turnNode === null ? null : turnVia(turnNode)
  if (pair.localCandidate.type === 'srflx' || remoteClass(pair) === 'public') return RTC_DIRECT_STUN
  return typeof pair.localCandidate.host === 'string' ? pair.localCandidate.host : null
}

/** werift's configuration for one answer. */
/**
 * May ICE check against a phone's public address? Only when this answer GOT the
 * node's TURN server or the trusted STUN server: what the offer asked for is not
 * enough (a TURN knock that got no grant answers on the LAN alone).
 */
export const publicPeersFor = (turn: RtcTurnServers | null, stun: readonly [string, number] | null): boolean => turn !== null || stun !== null

export const rtcPeerConfig = (hosts: readonly string[], turn: RtcTurnServers | null, options: { readonly publicPeers?: boolean } = {}) => ({
  // The node's one plain-UDP TURN server, or none. Never a STUN server here:
  // the first stage's STUN is gathered per published socket (rtc-gather.ts),
  // and werift's own fallback to a public STUN server is cleared before any
  // gathering (rtc-gather.ts · quietDefaultStun).
  iceServers: (turn?.iceServers ?? []).map((server) => ({ urls: [...server.urls], username: server.username, credential: server.credential })),
  // Tunnel interfaces (the tailnet's utun) are skipped by default; the
  // published addresses are named outright, and the SDP is filtered to
  // them below, so a VPN's or a VM's interface is never offered.
  iceAdditionalHostAddresses: [...hosts],
  // AND CHECKED ONLY FROM THEM (and the relay candidate). Advertising is not
  // enough: ICE checks from every interface it gathered, and a pair settled on
  // a VPN's or a proxy's address would be a link this Mac cannot name.
  iceFilterCandidatePair: (pair: RtcPairLike) => rtcPairAllowed(pair, hosts, turn !== null, options.publicPeers === true),
  iceUseIpv6: false
})

export interface RtcHostDeps {
  /** The addresses this Mac publishes, best first (LAN, then tailnet). */
  readonly hosts: () => readonly string[]
  readonly deviceId: () => string | null
  readonly ttlMs?: number
  readonly maxPeers?: number
  /** Where bridged requests go; the companion server on loopback by default. */
  readonly dial?: BridgeDialer
  /** Where a carried WebSocket is dialled; the companion server on loopback by default. */
  readonly socket?: (deps: LoopbackSocketDeps) => LoopbackSocket
  /** One line per link opened and closed, with why. */
  readonly log?: (message: string) => void
  /** Each step of each knock, in kinds and counts (rtc-links-log.ts). */
  readonly record?: (entry: RtcLinkEntry) => void
  /** This machine's interfaces, for the record's `near`; the system's by default. */
  readonly networks?: () => readonly Network[]
  readonly graceMs?: number
  readonly silentMs?: number
  /** This Mac's account device key, to sign the binding with; null without an account. */
  readonly signer?: () => RtcBindSigner | null
  /** The relay node's TURN server for an answer (rtc-turn.ts); absent or null: LAN and tailnet only. */
  readonly turn?: () => Promise<RtcTurnServers | null>
  readonly turnWaitMs?: number
  readonly turnGatherMs?: number
  readonly maxTurnPeers?: number
  /** Gives a TURN peer's allocation back before it closes (rtc-turn-release.ts). */
  readonly release?: (pc: RTCPeerConnection) => Promise<unknown>
  /**
   * The relay node lines this Mac HOLDS now (relay-pass-line.ts · nodes()).
   * The first stage asks STUN only while one is the trusted node
   * (rtc-trusted-node.ts), and only at its fixed address. Absent: no STUN.
   */
  readonly heldRelayNodes?: () => readonly RtcNodeLine[]
  readonly stunGatherMs?: number
}

/** Which stage an offer is (shared/rtc-offer-body.ts): `turn` wins over `stun`. */
export interface RtcAnswerOptions {
  readonly turn?: boolean
  readonly stun?: boolean
}

/** What a channel tells the peer it rides on. */
interface PeerLife {
  /** What this link is called: its node when it rides the relay candidate, else the address it answered on. */
  readonly name: () => string | null
  /** The bridge opened: the peer is a link now, kept past the TTL. */
  readonly opened: (via: string | null) => void
  /** The phone said something; it is still there. */
  readonly seen: () => void
  /** Everything this peer sends goes through here (rtc-outbox.ts). */
  readonly outbox: RtcOutbox
}

interface PeerState {
  lastSeen: number
  readonly end: (reason: string) => void
  /** It holds a TURN allocation at the node. */
  readonly turn: boolean
}

export interface RtcHost {
  /** Answer an offer; null when refused (busy, no hosts, no account). */
  /**
   * `stun`: the first stage off the LAN, the public address by the trusted
   * node's STUN beside the hosts, nothing allocated. `turn`: the second
   * stage, the only one TURN is asked for (shared/rtc-offer-body.ts).
   */
  readonly answer: (offerSdp: string, options?: RtcAnswerOptions) => Promise<string | null>
  /**
   * The binding that goes beside an answer (shared/rtc-bind.ts): the offer as
   * it arrived and the answer as sent. Null with no account or no key.
   */
  readonly bind: (offerSdp: string, answerSdp: string) => RtcBind | null
  /** A knock the route turned away before it reached here, for the record. */
  readonly refused: (why: RtcRefusal) => void
  /** What a device saw of its own knocks (rtc-links-log.ts · readRtcReport), for the same record. */
  readonly reported: (steps: readonly RtcViewerStep[]) => void
  readonly open: () => number
  readonly close: () => void
}

const waitGathered = (pc: RTCPeerConnection, ms: number): Promise<void> =>
  new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const timer = setTimeout(resolve, ms)
    pc.iceGatheringStateChange.subscribe((state) => {
      if (state === 'complete') {
        clearTimeout(timer)
        resolve()
      }
    })
  })

export const createRtcHost = (deps: RtcHostDeps): RtcHost => {
  const peers = new Map<RTCPeerConnection, PeerState>()
  /** Names each carried socket's lane in its peer's outbox. */
  let sockets = 0
  const ttl = deps.ttlMs ?? RTC_PEER_TTL_MS
  const max = deps.maxPeers ?? RTC_MAX_PEERS
  const maxTurn = deps.maxTurnPeers ?? RTC_MAX_TURN_PEERS
  const release = deps.release ?? releaseTurnAllocations
  /** TURN answers asked for and not yet holding a peer: counted against maxTurn too. */
  let turnPending = 0
  const turnHeld = (): number => [...peers.values()].filter((state) => state.turn).length + turnPending
  const graceMs = deps.graceMs ?? RTC_DISCONNECT_GRACE_MS
  const silentMs = deps.silentMs ?? RTC_SILENT_MS
  const log = deps.log ?? ((): void => undefined)
  const record = deps.record ?? ((): void => undefined)
  /** Numbers the knocks in the record. */
  let knocks = 0

  /**
   * What this link is called, from the pair ICE settled on (`rtcPairName`):
   * the address this Mac answered on, `direct:stun` on a public pair, or, on
   * the relay candidate, its node (`turnVia`) — never a public address.
   */
  const nameOf = (pc: RTCPeerConnection, turn: RtcTurnServers | null): string | null => {
    const nominated = (pc.iceTransports[0] as unknown as { connection?: { nominated?: Partial<RtcPairLike> } })?.connection?.nominated
    const local = nominated?.localCandidate
    const remote = nominated?.remoteCandidate
    if (local === undefined || typeof local.type !== 'string') return null
    return rtcPairName({ localCandidate: local, remoteCandidate: remote ?? { type: 'unknown' } }, turn?.node ?? null)
  }

  /** The trusted node's STUN address for a first-stage answer, or null. */
  const stunFor = (options: RtcAnswerOptions): readonly [string, number] | null => {
    if (options.turn === true || options.stun !== true || deps.heldRelayNodes === undefined) return null
    try {
      return trustedStunAddress(deps.heldRelayNodes())
    } catch {
      return null
    }
  }

  /** The node's TURN server for this answer, waited for at most `turnWaitMs`; null on anything else. */
  const turnFor = async (): Promise<RtcTurnServers | null> => {
    if (deps.turn === undefined) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => void (timer = setTimeout(() => resolve(null), deps.turnWaitMs ?? RTC_TURN_WAIT_MS)))
    try {
      return await Promise.race([deps.turn().catch(() => null), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * What the registry would have vouched for on the relay, it cannot here: the
   * caller's id and name are its headers, so a phone's copy is dropped. The
   * pairing token is still the one credential, checked as on any request.
   */
  const dialOn = (() => {
    const inner = deps.dial ?? loopbackDialer(8639)
    const vouched = new Set([RELAY_DEVICE_HEADER, RELAY_DEVICE_NAME_HEADER, DIRECT_LINE_MARKER])
    // `direct`: this link is no TURN relay now, said on every request so the sealed session it
    // carries knows its line (seal-proof.ts · DIRECT_LINE_MARKER). The phone's copy is dropped too.
    return (direct: () => boolean): BridgeDialer =>
      (input, ...rest) =>
        inner(
          {
            ...input,
            headers: {
              ...Object.fromEntries(Object.entries(input.headers).filter(([key]) => !vouched.has(key.toLowerCase()))),
              ...(direct() ? { [DIRECT_LINE_MARKER]: '1' } : {})
            }
          },
          ...rest
        )
  })()

  /** A bridge on a data channel: frames in, loopback requests out, frames back. */
  const bridge = (channel: RTCDataChannel, life: PeerLife): void => {
    const { outbox } = life
    // One lane per exchange, so a long answer never holds up a short one;
    // the link's own frames (ready, pong) ride a lane of their own.
    const link = createCanvasBridge({
      send: (line, frame) => outbox.send(channel, 'id' in frame ? `x${frame.id}` : 'link', line),
      // Unnamed yet or on the node's TURN: not said to be direct.
      dial: dialOn(() => !(life.name() ?? turnVia('')).startsWith(turnVia(''))),
      chunk: RTC_CHUNK,
      bodyMaxFor: rtcBodyMaxFor,
      bodyBudget: RTC_BODY_BUDGET
    })
    channel.bufferedAmountLow.subscribe(() => outbox.pump())
    const greet = (): void => {
      const name = life.name()
      life.opened(name)
      // The first frame names the address this link runs on, so the phone's
      // badge says LAN, TAILNET or TURN by fact (Safari's own stats do not say).
      outbox.send(channel, 'link', encodeFrame({ t: 'ready', name: name ?? 'unknown' }))
    }
    if (channel.readyState === 'open') greet()
    else channel.stateChanged.subscribe((state) => state === 'open' && greet())
    channel.onMessage.subscribe((data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      life.seen()
      // The phone's heartbeat (path/rtc-link.ts): answered here, never a request.
      if (text.startsWith('{"t":"ping"')) {
        const ping = decodeFrame(text)
        if (ping?.t === 'ping') {
          outbox.send(channel, 'link', encodeFrame({ t: 'pong', at: ping.at }))
          return
        }
      }
      // The phone hung up on an exchange: what is still queued for it is not wanted.
      if (text.startsWith('{"t":"end"') || text.startsWith('{"t":"abort"')) {
        const done = decodeFrame(text)
        if (done && 'id' in done) outbox.drop(`x${done.id}`)
      }
      link.frame(text)
    })
    channel.stateChanged.subscribe((state) => {
      if (state !== 'closed') return
      outbox.forget(channel)
      link.reset()
    })
  }

  /**
   * ONE WEBSOCKET ON ONE CHANNEL (shared/rtc-socket-chunks.ts): the channel's
   * label names the path, the companion is dialled on loopback with the
   * relay's marker, and messages cross in pieces both ways. What the phone
   * sends before the upgrade lands is held, not dropped — its first message
   * goes the moment its own channel opens.
   */
  const carrySocket = (channel: RTCDataChannel, path: string, life: PeerLife): void => {
    const held: string[] = []
    const { outbox } = life
    const lane = `s${(sockets += 1)}`
    let open = false
    let paused = false
    let upstream: LoopbackSocket | null = null
    const toPhone = (text: string): void => {
      // A frame is the whole picture: one still waiting is replaced by this one.
      outbox.send(channel, lane, splitMessage(text), { replaceable: isBrowserFrame(text) })
      if (paused || outbox.queued(lane) <= RTC_SOCKET_HIGH) return
      paused = true
      upstream?.pause()
      outbox.whenBelow(lane, RTC_SOCKET_LOW, () => {
        paused = false
        upstream?.resume()
      })
    }
    const join = createJoiner((text) => (open ? upstream?.send(text) : held.push(text)))
    channel.bufferedAmountLow.subscribe(() => outbox.pump())
    channel.onMessage.subscribe((data) => {
      life.seen()
      if (join(typeof data === 'string' ? data : data.toString('utf8'))) return
      upstream?.close()
    })
    channel.stateChanged.subscribe((state) => {
      if (state !== 'closed') return
      outbox.forget(channel)
      upstream?.close()
    })
    upstream = (deps.socket ?? dialLoopbackSocket)({
      port: 8639,
      path,
      headers: { [RELAY_MARKER]: '1' },
      onOpen: () => {
        open = true
        for (const text of held.splice(0)) upstream?.send(text)
      },
      onMessage: toPhone,
      onClose: () => {
        try {
          channel.close()
        } catch {
          // Already closed from the phone's side.
        }
      }
    })
  }

  const serve = (life: PeerLife) => (channel: RTCDataChannel): void => {
    if (channel.label === RTC_BRIDGE_LABEL) return bridge(channel, life)
    const socketPath = socketPathOf(channel.label)
    if (socketPath !== null) return carrySocket(channel, socketPath, life)
    if (channel.label !== RTC_PROBE_LABEL) return
    channel.onMessage.subscribe((data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      const match = /^ping ([A-Za-z0-9_-]{1,64})$/.exec(text)
      if (!match) return
      channel.send(JSON.stringify({ pong: match[1], deviceId: deps.deviceId() }))
    })
  }

  const answer = async (offerSdp: string, options: RtcAnswerOptions = {}): Promise<string | null> => {
    const askedAt = Date.now()
    const knock = (knocks += 1)
    const stage: RtcStage = options.turn === true ? 'turn' : options.stun === true ? 'stun' : 'plain'
    const refuse = (why: RtcRefusal): null => {
      record({ knock, step: 'refused', why, stage })
      return null
    }
    const hosts = deps.hosts()
    if (deps.deviceId() === null || max <= 0) return refuse('no account')
    // THE SECOND STAGE, and only when the console says so: the phone reaches
    // this Mac at its node's TURN server, and the relay candidate is offered
    // beside the hosts. Any other knock allocates nothing; neither does one
    // past maxTurn. Without credentials the answer is LAN and tailnet only.
    const wantsTurn = options.turn === true && deps.turn !== undefined && turnHeld() < maxTurn
    // THE FIRST STAGE: the hosts and their public addresses, by the trusted
    // node's STUN server alone. No TURN credential is asked for.
    const stun = stunFor(options)
    if (hosts.length === 0 && !wantsTurn) return refuse('no address')
    if (wantsTurn) turnPending += 1
    let turn: RtcTurnServers | null
    try {
      turn = wantsTurn ? await turnFor() : null
    } finally {
      if (wantsTurn) turnPending -= 1
    }
    if (hosts.length === 0 && turn === null) return refuse('no address')
    // Loaded by the first offer (werift-lazy.ts), and before the count below: nothing waits between it and the new peer.
    const { RTCPeerConnection: Peer } = await werift()
    // Full: the one heard from longest ago goes. A phone that slept or
    // reloaded never said goodbye, and its next offer must not be the one
    // refused — nor may it cost a page that is still talking its link.
    if (peers.size >= max) {
      let quietest: PeerState | null = null
      for (const state of peers.values()) if (!quietest || state.lastSeen < quietest.lastSeen) quietest = state
      quietest?.end('closed to make room for a new link')
    }
    // A phone's public address may be checked against only when this answer got TURN or STUN.
    const pc = new Peer(rtcPeerConfig(hosts, turn, { publicPeers: publicPeersFor(turn, stun) }))
    let expiry: ReturnType<typeof setTimeout> | undefined
    let grace: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    let answeredAt: number | null = null
    let openedAt: number | null = null
    let via: string | null = null
    const outbox = createRtcOutbox()
    const done = (reason: string): void => {
      clearTimeout(expiry)
      clearTimeout(grace)
      clearTimeout(silence)
      outbox.close()
      if (!peers.delete(pc)) return
      if (answeredAt !== null) {
        const s = Math.round((Date.now() - (openedAt ?? answeredAt)) / 1000)
        record({ knock, step: 'ended', why: reason, s, ice: pc.iceConnectionState, connection: pc.connectionState })
      }
      // A TURN peer gives its allocation back first: werift's close does not.
      const closing = turn === null ? Promise.resolve() : release(pc).catch(() => undefined)
      void closing.then(() => pc.close()).catch(() => undefined)
      if (openedAt !== null) {
        log(`rtc: link via ${via ?? 'unknown'} closed (${reason}) after ${Math.round((Date.now() - openedAt) / 1000)} s, ${peers.size} open`)
      }
    }
    const state: PeerState = { lastSeen: Date.now(), end: done, turn: turn !== null }
    peers.set(pc, state)
    // A probe is closed after the TTL; a bridge that opened is kept until
    // the phone, the network or the phone's silence ends it.
    expiry = setTimeout(() => done('never opened'), ttl)
    expiry.unref?.()
    pc.onDataChannel.subscribe(
      serve({
        name: () => nameOf(pc, turn),
        opened: (name) => {
          if (openedAt !== null) return
          clearTimeout(expiry)
          openedAt = Date.now()
          via = name
          record({ knock, step: 'opened', via: linkKind(name), ms: openedAt - (answeredAt ?? openedAt) })
          state.lastSeen = openedAt
          silence = setTimeout(() => done('silent'), silentMs)
          silence.unref?.()
          log(`rtc: link via ${via ?? 'unknown'} open, ${peers.size} open`)
        },
        seen: () => {
          state.lastSeen = Date.now()
          silence?.refresh()
        },
        outbox
      })
    )
    pc.connectionStateChange.subscribe((next) => {
      if (next === 'failed' || next === 'closed') return done(next)
      if (next === 'disconnected') {
        if (grace === undefined) {
          grace = setTimeout(() => done('disconnected'), graceMs)
          grace.unref?.()
        }
        return
      }
      if (next === 'connected' && grace !== undefined) {
        clearTimeout(grace)
        grace = undefined
      }
    })
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp })
      // The transports exist now and have gathered nothing: no STUN server
      // werift would pick by itself, and in the first stage the published
      // hosts on sockets bound to them, with the trusted node's STUN.
      if (!quietDefaultStun(pc)) throw new Error('could not turn off werift’s own STUN server')
      const stunFrom = stun === null ? undefined : await gatherReflexive(pc, hosts, stun, deps.stunGatherMs ?? RTC_STUN_GATHER_MS)
      await pc.setLocalDescription(await pc.createAnswer())
      await waitGathered(pc, turn === null ? RTC_GATHER_MS : (deps.turnGatherMs ?? RTC_TURN_GATHER_MS))
      const sdp = pc.localDescription?.sdp
      if (!sdp) throw new Error('no local description')
      const offered = candidatesOn(sdp, hosts, { relay: turn !== null, stun: stunFrom !== undefined, stunFrom })
      // Only the relay candidate could have been offered, and the node gave none.
      if (!/^a=candidate:/m.test(offered)) {
        done('no candidate')
        return refuse('no address')
      }
      answeredAt = Date.now()
      const near = countNear(offerSdp, (deps.networks ?? localInterfaces)().filter((one) => hosts.includes(one.address)))
      record({ knock, step: 'answered', stage, ms: answeredAt - askedAt, theirs: countCandidates(offerSdp), near, ours: countCandidates(offered) })
      return offered
    } catch (error) {
      done('bad offer')
      refuse('bad offer')
      throw error
    }
  }

  const bind = (offerSdp: string, answerSdp: string): RtcBind | null => {
    const device = deps.deviceId()
    if (device === null) return null
    return makeRtcBind({ device, offerSdp, answerSdp, signer: deps.signer?.() ?? null })
  }

  return {
    answer,
    bind,
    refused: (why) => record({ step: 'refused', why }),
    reported: (steps) => steps.forEach((step) => record(viewerEntry(step))),
    open: () => peers.size,
    close: () => {
      for (const state of [...peers.values()]) state.end('host closed')
    }
  }
}
