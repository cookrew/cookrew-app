/**
 * THE DIRECT LINK BY WEBRTC (round P1) — the companion's requests and event
 * streams, carried on one data channel to the Mac.
 *
 * The frames are the relay's own (shared/relay-frame.ts): `open`, `body`,
 * then `head`, `chunk`s and `end` back. The Mac runs the relay's bridge on
 * the channel (main/rtc-peer.ts), so a request here becomes the same
 * loopback request a relayed one does — the server cannot tell them apart,
 * and nothing about auth or routing is new. What is new is the path: no
 * name to resolve, no proxy to route it, no certificate authority.
 *
 * WHAT THE LINK IS CHECKED AGAINST. DTLS checks each end against the
 * fingerprints in the SDPs, and both SDPs cross the relay, which reads them
 * and could swap them. So no answer is set until `trust` says its binding
 * verifies (shared/rtc-bind.ts): the Mac's device signature over THIS page's
 * offer and the answer as it will be set. An answer without one — an older
 * Mac, or a relay in the middle — is no link: the page stays on the relay.
 */

import { decodeFrame, encodeFrame, type RelayFrame } from '../../../shared/relay-frame'
import { socketLabel } from '../../../shared/rtc-socket-chunks'
import type { RtcBindVerdict } from '../../../shared/rtc-bind'
import { RtcWebSocket, type SocketChannel } from './rtc-socket'

export const RTC_BRIDGE_LABEL = 'cookrew-bridge'
export const RTC_GATHER_MS = 1_500
/** With a STUN server: this phone's public address is one round trip to the relay node away. */
export const RTC_STUN_GATHER_MS = 2_500
/** From the answer to the Mac's first frame; past this the link is not there. */
export const RTC_OPEN_MS = 6_000
/**
 * THE HEARTBEAT. A ping every RTC_PING_MS, answered by the Mac; a link that
 * has said nothing for RTC_DEAD_MS is over. The Mac reaps a phone it has not
 * heard from (main/rtc-peer.ts · RTC_SILENT_MS), and the traffic keeps the
 * Wi-Fi path warm on a phone that is only watching.
 */
export const RTC_PING_MS = 10_000
export const RTC_DEAD_MS = 30_000
/**
 * `disconnected` is a blip as often as an end (Wi-Fi power saving drops a few
 * consent checks); only one that has not healed in this long closes the link.
 */
export const RTC_DISCONNECT_GRACE_MS = 10_000
/** Asked whether it is there (back to the front, a stalled request, a stream in doubt): the Mac must answer within this. */
export const RTC_CHECK_MS = 3_000
/**
 * A request with no head after this long makes the link ask the Mac whether it
 * is there. Typing on a link that died while the phone slept used to wait for
 * the heartbeat (up to RTC_DEAD_MS) or the keystroke deadline.
 */
export const RTC_STALL_MS = 2_500
/** Pong round trips kept, for the report's line about how the link was doing. */
const RTTS_KEPT = 64
/**
 * Raw bytes per body frame going up. A data channel message past the peer's
 * limit throws (Safari's is far below the relay's 1 MiB frame), and 16 KB is
 * the size every browser takes — the Mac sends its chunks at the same size.
 */
export const RTC_BODY_CHUNK = 16 * 1024
/**
 * A body going up stops while the channel holds more than RTC_BODY_HIGH bytes
 * not yet sent, and goes on once it is down to RTC_BODY_LOW. Queued in one go,
 * a 20 MB attachment is 27 MB of frames: past the 16 MB Chrome's channel takes
 * (send throws), and every ping and keystroke waits behind all of it. The
 * marks are the Mac's own for a socket going the other way (rtc-peer.ts).
 */
export const RTC_BODY_HIGH = 1024 * 1024
export const RTC_BODY_LOW = 256 * 1024
/** Looked at again this often while waiting, for a browser whose low-water event never comes. */
const RTC_ROOM_POLL_MS = 100

/** Statuses whose Response may not carry a body. */
const BODILESS = new Set([101, 204, 205, 304])

/** The Mac's answer and the binding beside it (`bind` absent from an older Mac). */
export interface RtcAnswer {
  readonly sdp: string
  readonly bind?: unknown
}

export interface RtcLinkDeps {
  /** POST the offer over the current plane; the Mac's answer (a bare SDP is one with no binding), or null. */
  readonly offer: (sdp: string) => Promise<RtcAnswer | string | null>
  /** Does the answer's binding verify over this offer? Nothing is set until it does. */
  readonly trust: (offerSdp: string, answer: RtcAnswer) => Promise<RtcBindVerdict>
  /** An answer `trust` refused, and why: for the path report. */
  readonly refused?: (why: string) => void
  /** No answer, or an answer that never opened a link, and at which stage: for the path report. */
  readonly failed?: (why: string) => void
  /** The peer, built from the configuration given; a browser RTCPeerConnection by default. */
  readonly peer?: (config: RTCConfiguration) => RTCPeerConnection
  /**
   * ICE servers for this link: the Mac's relay node's STUN server when the
   * console knows the node (path/rtc-stun.ts), so this phone offers its public
   * address and reaches the Mac's TURN relay candidate. None by default.
   */
  readonly iceServers?: readonly RTCIceServer[]
  readonly gatherMs?: number
  readonly openMs?: number
  readonly pingMs?: number
  readonly deadMs?: number
  readonly graceMs?: number
  readonly checkMs?: number
  readonly now?: () => number
}

/** How a link ended, for the next path report. */
export interface RtcLinkEnd {
  readonly reason: string
  readonly afterMs: number
  /** Pong round trips over its life: the median and the worst, null when none came. */
  readonly rtt: { readonly p50: number; readonly max: number } | null
}

export interface RtcRequest {
  readonly method: string
  /** A path on the Mac, `/api/...`, never a URL. */
  readonly path: string
  readonly headers: Record<string, string>
  readonly body?: Uint8Array | null
  readonly signal?: AbortSignal
}

export interface RtcLink {
  /** The Mac's address this link runs on, as the Mac named it. */
  readonly via: string
  readonly request: (request: RtcRequest) => Promise<Response>
  /** A WebSocket at a Mac path (`/api/...`), on a data channel of its own. */
  readonly openSocket: (path: string) => RtcWebSocket
  readonly isOpen: () => boolean
  readonly onClose: (cb: () => void) => () => void
  /** Close it; the reason is what the next report says ended it. */
  readonly close: (reason?: string) => void
  /** Why it closed, once it has. */
  readonly ended: () => RtcLinkEnd | null
  /**
   * Ask the Mac to answer within RTC_CHECK_MS, or close. For a page coming
   * back to the front: a link that died while the phone slept would otherwise
   * hold every request until the heartbeat noticed, up to RTC_DEAD_MS later.
   */
  readonly check: () => void
  /**
   * Is the Mac there? True on the first thing heard within RTC_CHECK_MS;
   * false, and the link closed with `reason`, when nothing is. One question
   * at a time: asked again while waiting, it is the same answer.
   */
  readonly probe: (reason: string) => Promise<boolean>
  /**
   * This link's own round trip: `count` pings `gapMs` apart, each waited for
   * up to RTC_CHECK_MS, and the median of the pongs that came (null for
   * none). Measures; never closes the link (path/link-health.ts).
   */
  readonly sampleRtt: (count: number, gapMs: number) => Promise<number | null>
}

const toBase64 = (bytes: Uint8Array): string => {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

const fromBase64 = (data: string): Uint8Array => {
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i)
  return bytes
}

interface Exchange {
  readonly controller: ReadableStreamDefaultController<Uint8Array>
  readonly stream: ReadableStream<Uint8Array>
  readonly head: (response: Response) => void
  readonly fail: (error: Error) => void
  headed: boolean
}

const summarise = (rtts: readonly number[]): RtcLinkEnd['rtt'] => {
  if (rtts.length === 0) return null
  const sorted = [...rtts].sort((a, b) => a - b)
  return { p50: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1] }
}

const gathered = (pc: RTCPeerConnection, ms: number): Promise<void> =>
  new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const timer = setTimeout(resolve, ms)
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer)
        resolve()
      }
    })
  })

/**
 * How many candidates of each kind an offer carries: COUNTS ONLY, never an
 * address. A phone that offers no host candidate at all (or only mDNS names)
 * tells a different story from one whose candidates never reached the Mac.
 */
export const offerCandidateKinds = (sdp: string): string => {
  const kinds = sdp
    .split(/\r?\n/)
    .filter((line) => line.startsWith('a=candidate:'))
    .map((line) => {
      const parts = line.split(' ')
      const typ = parts[parts.indexOf('typ') + 1] ?? ''
      if (typ === 'host') return (parts[4] ?? '').endsWith('.local') ? 'mdns' : 'host'
      return typ === 'srflx' || typ === 'prflx' ? 'srflx' : 'other'
    })
  const count = (kind: string): number => kinds.filter((one) => one === kind).length
  return `${count('host')} host, ${count('mdns')} mdns, ${count('srflx')} srflx`
}

/** The browser's own states for a link still being opened. */
const browserStates = (pc: RTCPeerConnection, channel: RTCDataChannel): string =>
  `ice ${pc.iceConnectionState ?? '?'}, conn ${pc.connectionState ?? '?'}, ch ${channel.readyState ?? '?'}`

/** Where a link that never opened was stuck, with the offer's candidate kinds always (rows are cut at 120). */
const neverOpened = (stuck: string, offerSdp: string): string => `never opened (${stuck}; offer ${offerCandidateKinds(offerSdp)})`

/**
 * The binding's verdict on this answer. FAILS CLOSED: a check that throws,
 * rejects, answers something else, or was never given is a refusal.
 */
const checkAnswer = async (deps: RtcLinkDeps, offerSdp: string, answer: RtcAnswer): Promise<RtcBindVerdict> => {
  const failed: RtcBindVerdict = { ok: false, why: 'binding check failed' }
  try {
    const verdict = await deps.trust(offerSdp, answer)
    if (verdict?.ok === true) return verdict
    return verdict?.ok === false && typeof verdict.why === 'string' ? verdict : failed
  } catch {
    return failed
  }
}

/** Open a link, or null when the Mac offers none, its answer is not bound to it, or nothing connects in time. */
export const connectRtcLink = async (deps: RtcLinkDeps): Promise<RtcLink | null> => {
  const make = deps.peer ?? ((config: RTCConfiguration): RTCPeerConnection => new RTCPeerConnection(config))
  let pc: RTCPeerConnection
  try {
    pc = make({ iceServers: (deps.iceServers ?? []).map((server) => ({ ...server })) })
  } catch {
    return null
  }
  const exchanges = new Map<string, Exchange>()
  const closers = new Set<() => void>()
  const now = deps.now ?? ((): number => Date.now())
  const pingMs = deps.pingMs ?? RTC_PING_MS
  const deadMs = deps.deadMs ?? RTC_DEAD_MS
  let closed = false
  let next = 0
  let startedAt = now()
  let heard = now()
  let endedAs: RtcLinkEnd | null = null
  let beat: ReturnType<typeof setInterval> | null = null
  let grace: ReturnType<typeof setTimeout> | null = null
  let checking: ReturnType<typeof setTimeout> | null = null
  /** The probe waiting for the Mac to say anything, and its answer. */
  let asking: Promise<boolean> | null = null
  let answered: ((alive: boolean) => void) | null = null
  const rtts: number[] = []
  /** Pings sampleRtt is waiting on, by the `at` each carries. */
  const pongWaiters = new Map<number, (ms: number) => void>()
  const channel = pc.createDataChannel(RTC_BRIDGE_LABEL, { ordered: true })
  channel.bufferedAmountLowThreshold = RTC_BODY_LOW

  /** Resolves once the channel has room for more of a body, or is closed. */
  const room = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const check = (): void => {
        if (!closed && channel.bufferedAmount > RTC_BODY_LOW) return
        clearInterval(poll)
        channel.removeEventListener('bufferedamountlow', check)
        channel.removeEventListener('close', check)
        resolve()
      }
      const poll = setInterval(check, RTC_ROOM_POLL_MS)
      channel.addEventListener('bufferedamountlow', check)
      channel.addEventListener('close', check)
    })

  const shut = (reason: string): void => {
    if (closed) return
    closed = true
    endedAs = { reason, afterMs: Math.round(now() - startedAt), rtt: summarise(rtts) }
    if (beat !== null) clearInterval(beat)
    if (grace !== null) clearTimeout(grace)
    answered?.(false)
    // THE PLANE MOVES FIRST, then the requests in flight fail. In the other
    // order every one of them is a transport failure on a plane that still
    // names the link, three of them condemn it (plane-health.ts), and a blip
    // costs a minute's hold on the relay instead of a retry on the next race.
    for (const cb of [...closers]) cb()
    for (const exchange of exchanges.values()) exchange.fail(new Error('the direct link closed'))
    exchanges.clear()
    try {
      channel.close()
      pc.close()
    } catch {
      // Already down.
    }
  }

  const ping = (): void => {
    try {
      send({ t: 'ping', at: Date.now() })
    } catch {
      // Not open, or going down; the state handlers end the link.
    }
  }

  const send = (frame: RelayFrame): void => {
    if (closed || channel.readyState !== 'open') throw new Error('the direct link is not open')
    channel.send(encodeFrame(frame))
  }

  // Listened for from the start: on a LAN the Mac's first frame can arrive in
  // the same turn the answer goes in.
  let via: (name: string | null) => void = () => undefined
  const ready = new Promise<string | null>((resolve) => void (via = resolve))

  channel.addEventListener('message', (event) => {
    heard = now()
    answered?.(true)
    const frame = decodeFrame(String((event as MessageEvent).data))
    if (!frame) return
    if (frame.t === 'ready') return via(frame.name)
    if (frame.t === 'pong') {
      const rtt = Math.max(0, Date.now() - frame.at)
      rtts.push(rtt)
      if (rtts.length > RTTS_KEPT) rtts.shift()
      pongWaiters.get(frame.at)?.(rtt)
      return
    }
    if (!('id' in frame)) return
    const exchange = exchanges.get(frame.id)
    if (!exchange) return
    switch (frame.t) {
      case 'head': {
        exchange.headed = true
        const headers = new Headers(frame.headers)
        // The bridge asked for identity; a stray encoding would be raw bytes here.
        headers.delete('content-encoding')
        headers.delete('content-length')
        exchange.head(
          new Response(BODILESS.has(frame.status) ? null : exchange.stream, { status: frame.status, headers })
        )
        return
      }
      case 'chunk':
        exchange.controller.enqueue(fromBase64(frame.data))
        return
      case 'end':
        exchanges.delete(frame.id)
        try {
          exchange.controller.close()
        } catch {
          // A reader that went away first.
        }
        return
      case 'abort':
        exchanges.delete(frame.id)
        exchange.fail(new Error(`the Mac gave up: ${frame.reason}`))
        return
      default:
        return
    }
  })
  channel.addEventListener('close', () => {
    via(null)
    shut('channel closed')
  })
  pc.addEventListener('connectionstatechange', () => {
    const state = pc.connectionState
    if (state === 'failed' || state === 'closed') return shut(state)
    if (state === 'disconnected') {
      grace ??= setTimeout(() => shut('disconnected'), deps.graceMs ?? RTC_DISCONNECT_GRACE_MS)
      return
    }
    if (state === 'connected' && grace !== null) {
      clearTimeout(grace)
      grace = null
    }
  })

  let offerSdp = ''
  /** How the exchange ended early, said once, after the try: a refusal, or a failure for the report. */
  let early: { readonly refused: string } | { readonly failed: string } | null = null
  try {
    await pc.setLocalDescription(await pc.createOffer())
    await gathered(pc, deps.gatherMs ?? ((deps.iceServers ?? []).length > 0 ? RTC_STUN_GATHER_MS : RTC_GATHER_MS))
    // The offer checked is the very one sent: its fingerprint is this page's own.
    offerSdp = pc.localDescription?.sdp ?? ''
    const got = await deps.offer(offerSdp)
    if (got === null) {
      early = { failed: 'no answer' }
    } else {
      const answer: RtcAnswer = typeof got === 'string' ? { sdp: got } : got
      const verdict = await checkAnswer(deps, offerSdp, answer)
      if (!verdict.ok) early = { refused: verdict.why }
      else await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp }).catch(() => void (early = { failed: 'answer not applied' }))
    }
  } catch {
    early = { failed: 'no answer' }
  }
  if (early !== null) {
    const ended: { readonly refused: string } | { readonly failed: string } = early
    shut('refused' in ended ? 'unbound' : 'no answer')
    if ('refused' in ended) deps.refused?.(ended.refused)
    else deps.failed?.(ended.failed)
    return null
  }
  const timer = setTimeout(() => via(null), deps.openMs ?? RTC_OPEN_MS)
  const name = await ready
  clearTimeout(timer)
  if (name === null || closed) {
    // Read before shut() closes the peer, which would make every state 'closed'.
    const ended = endedAs as RtcLinkEnd | null
    const why = neverOpened(ended !== null ? ended.reason : browserStates(pc, channel), offerSdp)
    shut('never opened')
    deps.failed?.(why)
    return null
  }
  startedAt = now()
  heard = now()
  let lastTick = now()
  beat = setInterval(() => {
    const t = now()
    // A page the phone suspended (screen off, app in the background) ran no
    // timers at all; that gap is not the Mac's silence.
    if (t - lastTick > pingMs * 2) heard = t
    lastTick = t
    if (t - heard > deadMs) return shut('silent')
    ping()
  }, pingMs)

  const probe = (reason: string): Promise<boolean> => {
    if (closed) return Promise.resolve(false)
    if (asking) return asking
    asking = new Promise<boolean>((resolve) => {
      answered = (alive) => {
        if (checking !== null) clearTimeout(checking)
        checking = null
        asking = null
        answered = null
        resolve(alive)
      }
    })
    const question = asking
    const checkMs = deps.checkMs ?? RTC_CHECK_MS
    const askedAt = now()
    // The ping waits behind whatever this phone queued before it (an
    // attachment going up), so a send buffer still draining is not silence:
    // the question waits for it, up to RTC_DEAD_MS.
    const verdict = (): void => {
      if (channel.bufferedAmount > 0 && now() - askedAt < RTC_DEAD_MS) {
        checking = setTimeout(verdict, checkMs)
        return
      }
      shut(reason)
    }
    checking = setTimeout(verdict, checkMs)
    ping()
    return question
  }

  /** One ping, and its round trip; null when no pong came within RTC_CHECK_MS. */
  const pingOnce = (): Promise<number | null> =>
    new Promise<number | null>((resolve) => {
      let at = Date.now()
      while (pongWaiters.has(at)) at += 1
      const settle = (ms: number | null): void => {
        clearTimeout(timer)
        pongWaiters.delete(at)
        resolve(ms)
      }
      const timer = setTimeout(() => settle(null), deps.checkMs ?? RTC_CHECK_MS)
      pongWaiters.set(at, settle)
      try {
        send({ t: 'ping', at })
      } catch {
        settle(null)
      }
    })

  const sampleRtt = async (count: number, gapMs: number): Promise<number | null> => {
    const got: number[] = []
    for (let i = 0; i < count && !closed; i += 1) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, gapMs))
      const ms = await pingOnce()
      if (ms !== null) got.push(ms)
    }
    return summarise(got)?.p50 ?? null
  }

  const request = (input: RtcRequest): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      const id = `r${(next += 1).toString(36)}`
      // No head in a while: is the Mac still there at all?
      const stall = setTimeout(() => void probe('a request got no answer, nor did a ping'), RTC_STALL_MS)
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => void (controller = c),
        cancel: () => {
          if (!exchanges.delete(id)) return
          try {
            send({ t: 'end', id })
          } catch {
            // Link already down.
          }
        }
      })
      const exchange: Exchange = {
        controller,
        stream,
        headed: false,
        head: (response) => {
          clearTimeout(stall)
          resolve(response)
        },
        fail: (error) => {
          clearTimeout(stall)
          if (!exchange.headed) reject(error)
          else {
            try {
              controller.error(error)
            } catch {
              // Already errored or closed.
            }
          }
        }
      }
      exchanges.set(id, exchange)
      input.signal?.addEventListener('abort', () => {
        if (!exchanges.delete(id)) return
        // The caller's reason, so a missed deadline still reads as one.
        const reason: unknown = input.signal?.reason
        exchange.fail(reason instanceof Error ? reason : new DOMException('aborted', 'AbortError'))
        try {
          send({ t: 'end', id })
        } catch {
          // Link already down.
        }
      })
      const failed = (error: unknown): void => {
        clearTimeout(stall)
        if (!exchanges.delete(id)) return
        reject(error)
        // The Mac lets go of what arrived of the body, and the slot it holds.
        try {
          send({ t: 'end', id })
        } catch {
          // Link already down: the Mac lets go of everything with it.
        }
      }
      try {
        send({
          t: 'open',
          id,
          method: input.method,
          path: input.path,
          headers: { ...input.headers, 'accept-encoding': 'identity' }
        })
      } catch (error) {
        failed(error)
        return
      }
      sendBody(id, input.body ?? new Uint8Array(0)).catch(failed)
    })

  /**
   * A request's body, a frame at a time, as fast as the channel takes it
   * (RTC_BODY_HIGH). Synchronous up to the first wait, so a small body is
   * all sent before `request` returns. Stops, quietly, once the exchange is
   * over: the caller gave up or the link closed, which failed it already.
   */
  const sendBody = async (id: string, body: Uint8Array): Promise<void> => {
    let at = 0
    do {
      if (channel.bufferedAmount > RTC_BODY_HIGH) await room()
      if (!exchanges.has(id)) return
      const slice = body.subarray(at, at + RTC_BODY_CHUNK)
      at += RTC_BODY_CHUNK
      send({ t: 'body', id, data: toBase64(slice), done: at >= body.length })
    } while (at < body.length)
  }

  return {
    via: name,
    request,
    openSocket: (path) =>
      new RtcWebSocket(() => {
        if (closed) throw new Error('the direct link is closed')
        return pc.createDataChannel(socketLabel(path), { ordered: true }) as unknown as SocketChannel
      }),
    isOpen: () => !closed,
    onClose: (cb) => {
      closers.add(cb)
      return () => void closers.delete(cb)
    },
    close: (reason) => shut(reason ?? 'closed here'),
    ended: () => endedAs,
    check: () => void probe('silent after the page came back'),
    probe,
    sampleRtt
  }
}

/**
 * AN EVENTSOURCE OVER THE LINK — the shape every stream consumer here uses
 * (live-stream.ts · EventStreamLike, stream-http.ts): named events as
 * MessageEvents, `open` and `error`, `onerror`/`onopen`, `readyState`, and
 * `close()`. A stream that ends is an error with readyState CLOSED, which is
 * what makes the consumers reconnect.
 */
export class RtcEventSource extends EventTarget {
  readyState = 0
  onerror: ((event: Event) => void) | null = null
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  private readonly abort = new AbortController()

  constructor(link: Pick<RtcLink, 'request'>, path: string) {
    super()
    void this.run(link, path)
  }

  private emit(type: string, event: Event): void {
    this.dispatchEvent(event)
    if (type === 'error') this.onerror?.(event)
    else if (type === 'open') this.onopen?.(event)
    else if (type === 'message') this.onmessage?.(event as MessageEvent)
  }

  private fail(): void {
    if (this.readyState === 2) return
    this.readyState = 2
    this.emit('error', new Event('error'))
  }

  private async run(link: Pick<RtcLink, 'request'>, path: string): Promise<void> {
    try {
      const response = await link.request({
        method: 'GET',
        path,
        headers: { accept: 'text/event-stream' },
        signal: this.abort.signal
      })
      if (!response.ok || !response.body) return this.fail()
      if (this.readyState === 2) return
      this.readyState = 1
      this.emit('open', new Event('open'))
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.search(/\r?\n\r?\n/)
        while (cut !== -1) {
          const block = buffer.slice(0, cut)
          buffer = buffer.slice(cut).replace(/^\r?\n\r?\n/, '')
          this.dispatchBlock(block)
          cut = buffer.search(/\r?\n\r?\n/)
        }
      }
    } catch {
      // Falls through to the error below.
    }
    this.fail()
  }

  private dispatchBlock(block: string): void {
    let type = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':') || line.length === 0) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') type = value
      else if (field === 'data') data.push(value)
    }
    if (data.length === 0 || this.readyState === 2) return
    this.emit(type, new MessageEvent(type, { data: data.join('\n') }))
  }

  close(): void {
    this.readyState = 2
    this.abort.abort()
  }
}
