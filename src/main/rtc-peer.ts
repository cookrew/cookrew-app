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

import { RTCPeerConnection, type RTCDataChannel } from 'werift'
import { BRIDGE_BODY_MAX, createCanvasBridge, loopbackDialer, RELAY_MARKER, type BridgeDialer } from './canvas-bridge'
import { dialLoopbackSocket, type LoopbackSocket, type LoopbackSocketDeps } from './ws-client'
import { createJoiner, socketPathOf, splitMessage } from '../shared/rtc-socket-chunks'
import { RELAY_DEVICE_HEADER, RELAY_DEVICE_NAME_HEADER } from './relay-device'
import { decodeFrame, encodeFrame } from '../shared/relay-frame'
import { createRtcOutbox, type RtcOutbox } from './rtc-outbox'
import { isBrowserFrame } from './socket-bridge'
import { makeRtcBind, type RtcBind, type RtcBindSigner } from '../shared/rtc-bind'
import { ATTACH_UPLOAD_MAX, isAttachUpload } from './attachments'
import type { RtcTurnServers } from './rtc-turn'
import { releaseTurnAllocations } from './rtc-turn-release'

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

/**
 * Keep only host candidates on the given hosts, best first: the first host
 * gets the highest priority. With `relay`, the relay candidate this Mac holds
 * at its node's TURN server too, last. A srflx is never offered, nor any
 * other interface. Pure, so the rule that decides LAN over tailnet is a
 * function a test can call.
 */
export const candidatesOn = (sdp: string, hosts: readonly string[], options: { readonly relay?: boolean } = {}): string => {
  const rank = new Map(hosts.map((host, index) => [host, index]))
  return sdp
    .split(/\r?\n/)
    .flatMap((line) => {
      if (!line.startsWith('a=candidate:')) return [line]
      const parts = line.slice('a=candidate:'.length).split(' ')
      const type = typeOf(parts)
      if (type === 'relay') return options.relay === true ? [relayLine(parts)] : []
      if (type !== 'host') return []
      const index = rank.get(parts[4])
      if (index === undefined) return []
      // type preference 126 (host), local preference by rank, component 1.
      parts[3] = String(126 * 2 ** 24 + (65535 - index * 1000) * 2 ** 8 + 255)
      return [`a=candidate:${parts.join(' ')}`]
    })
    .join('\r\n')
}

/** As much of werift's candidate pair as the rule reads. */
export interface RtcPairLike {
  readonly localCandidate: { readonly type: string; readonly host: string }
  readonly remoteCandidate: { readonly type: string }
}

/**
 * WHICH PAIRS ICE MAY CHECK. From a published host, as before; from the relay
 * candidate only when this answer has TURN. Never to the phone's own relay
 * candidate: at the same node it cannot pair (coturn refuses its own address
 * as a peer), and from a host it would be a link named LAN that rides a TURN.
 */
export const rtcPairAllowed = (pair: RtcPairLike, hosts: readonly string[], relay: boolean): boolean => {
  if (pair.remoteCandidate.type === 'relay') return false
  if (pair.localCandidate.type === 'relay') return relay
  return pair.localCandidate.type === 'host' && hosts.includes(pair.localCandidate.host)
}

/** werift's configuration for one answer. */
export const rtcPeerConfig = (hosts: readonly string[], turn: RtcTurnServers | null) => ({
  // The node's one plain-UDP TURN server, or none: never a STUN server, which
  // would gather this Mac's public address (shared/turn-grant.ts).
  iceServers: (turn?.iceServers ?? []).map((server) => ({ urls: [...server.urls], username: server.username, credential: server.credential })),
  // Tunnel interfaces (the tailnet's utun) are skipped by default; the
  // published addresses are named outright, and the SDP is filtered to
  // them below, so a VPN's or a VM's interface is never offered.
  iceAdditionalHostAddresses: [...hosts],
  // AND CHECKED ONLY FROM THEM (and the relay candidate). Advertising is not
  // enough: ICE checks from every interface it gathered, and a pair settled on
  // a VPN's or a proxy's address would be a link this Mac cannot name.
  iceFilterCandidatePair: (pair: RtcPairLike) => rtcPairAllowed(pair, hosts, turn !== null),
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
  /** `turn`: the console says this knock is off the LAN (shared/rtc-offer-body.ts); only then is TURN asked for. */
  readonly answer: (offerSdp: string, options?: { readonly turn?: boolean }) => Promise<string | null>
  /**
   * The binding that goes beside an answer (shared/rtc-bind.ts): the offer as
   * it arrived and the answer as sent. Null with no account or no key.
   */
  readonly bind: (offerSdp: string, answerSdp: string) => RtcBind | null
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

  /**
   * What this link is called, from the pair ICE settled on: the address this
   * Mac answered on, or, on the relay candidate, its node (`turnVia`) — the
   * relayed address is the node's, and naming it would read as a guess.
   */
  const nameOf = (pc: RTCPeerConnection, turn: RtcTurnServers | null): string | null => {
    const local = (pc.iceTransports[0] as unknown as { connection?: { nominated?: { localCandidate?: { host?: string; type?: string } } } })
      ?.connection?.nominated?.localCandidate
    if (local?.type === 'relay') return turn === null ? null : turnVia(turn.node)
    return typeof local?.host === 'string' ? local.host : null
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
  const dial: BridgeDialer = (() => {
    const inner = deps.dial ?? loopbackDialer(8639)
    const vouched = new Set([RELAY_DEVICE_HEADER, RELAY_DEVICE_NAME_HEADER])
    return (input, ...rest) =>
      inner(
        {
          ...input,
          headers: Object.fromEntries(Object.entries(input.headers).filter(([key]) => !vouched.has(key.toLowerCase())))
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
      dial,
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

  const answer = async (offerSdp: string, options: { readonly turn?: boolean } = {}): Promise<string | null> => {
    const hosts = deps.hosts()
    if (deps.deviceId() === null || max <= 0) return null
    // OFF THE LAN, and only when the console says so: the phone reaches this
    // Mac at its node's TURN server, and the relay candidate is offered beside
    // the hosts. A LAN knock allocates nothing; neither does one past
    // maxTurn. Without credentials the answer is exactly today's.
    const wantsTurn = options.turn === true && deps.turn !== undefined && turnHeld() < maxTurn
    if (hosts.length === 0 && !wantsTurn) return null
    if (wantsTurn) turnPending += 1
    let turn: RtcTurnServers | null
    try {
      turn = wantsTurn ? await turnFor() : null
    } finally {
      if (wantsTurn) turnPending -= 1
    }
    if (hosts.length === 0 && turn === null) return null
    // Full: the one heard from longest ago goes. A phone that slept or
    // reloaded never said goodbye, and its next offer must not be the one
    // refused — nor may it cost a page that is still talking its link.
    if (peers.size >= max) {
      let quietest: PeerState | null = null
      for (const state of peers.values()) if (!quietest || state.lastSeen < quietest.lastSeen) quietest = state
      quietest?.end('closed to make room for a new link')
    }
    const pc = new RTCPeerConnection(rtcPeerConfig(hosts, turn))
    let expiry: ReturnType<typeof setTimeout> | undefined
    let grace: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    let openedAt: number | null = null
    let via: string | null = null
    const outbox = createRtcOutbox()
    const done = (reason: string): void => {
      clearTimeout(expiry)
      clearTimeout(grace)
      clearTimeout(silence)
      outbox.close()
      if (!peers.delete(pc)) return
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
      await pc.setLocalDescription(await pc.createAnswer())
      await waitGathered(pc, turn === null ? RTC_GATHER_MS : (deps.turnGatherMs ?? RTC_TURN_GATHER_MS))
      const sdp = pc.localDescription?.sdp
      if (!sdp) throw new Error('no local description')
      const offered = candidatesOn(sdp, hosts, { relay: turn !== null })
      // Only the relay candidate could have been offered, and the node gave none.
      if (!/^a=candidate:/m.test(offered)) {
        done('no candidate')
        return null
      }
      return offered
    } catch (error) {
      done('bad offer')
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
    open: () => peers.size,
    close: () => {
      for (const state of [...peers.values()]) state.end('host closed')
    }
  }
}
