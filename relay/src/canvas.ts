import type { IncomingMessage, ServerResponse } from 'node:http'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { isMachineId, isRelayedRoute } from '../../src/shared/machine-relay'
import { RelayHub, type HubSocket } from './hub'
import { LinkPulse, openNdjson, readFrameLines } from './link'
import { createLineSeen } from './line-seen'
import { v2Json } from './answer'
import { relayRefuse } from './copy'
import { readRenewal } from './renewal'
import type { CanvasGate, RelayCaller } from './gate'
import {
  BODY_BUDGET,
  BODY_DEADLINE_MS,
  CANVAS_BODY_MAX,
  CANVAS_CHUNK,
  EXCHANGES_PER_LINK,
  GUEST_EXCHANGES_PER_ROOM,
  GUEST_HEADER,
  GUEST_ROOMS_PER_ACCOUNT,
  HEAD_DEADLINE_MS,
  IDLE_DEADLINE_MS,
  LINE_QUEUE_MAX,
  LINKS_PER_ACCOUNT,
  RECEIPT_EVERY_MS,
  RECHECK_EVERY_MS,
  RENEW_EVERY_MS,
  RELAY_CORS_HEADERS,
  RELAY_CORS_MAX_AGE,
  RELAY_CORS_METHODS,
  RELAY_PRIVATE,
  SEALED_ANSWER_MAX,
  SEALED_LINE_MAX,
  SEALED_ONLY,
  UPLINKS_PER_LINE,
  allowedRequestHeaders,
  callerDeviceHeaders,
  canvasName,
  crossSite,
  decodeSegment,
  isCanvasDeviceId,
  isCanvasName,
  isGuestRoute,
  isPageType,
  isSealedRoute,
  oneAddress,
  relayAnswerHeaders,
  wantsReceipts,
  type CanvasRelayStats
} from './canvas-policy'

export * from './canvas-policy'

/**
 * IDENTITY v2, PHASE 3 — THE PRIVATE RELAY SESSION.
 *
 * A phone on LTE cannot dial the Mac in someone's kitchen. So the Mac dials
 * OUT and holds a line open at cookrew.dev for its OWN CANVAS, beside the
 * doors it may also be serving, and the phone's request travels down that line
 * backwards. This is the third path in the picker's order — LAN, then tailnet,
 * then here — and it is the only one that works from anywhere.
 *
 * IT IS THE SAME TRANSPORT AS A DOOR, on purpose. Same hub, same frames, same
 * pulse, same teardown; a second namespace rather than a second relay. What is
 * different is WHO MAY USE IT, and that is the whole of this file:
 *
 *   THE LINE IS THE DESKTOP'S OWN. It is opened with that desktop's v2 session
 *   token and registered under a name built from the token's own claims —
 *   `@user/desktop/<deviceId>`, where the device is the one that signed in.
 *   Nothing a caller writes chooses the name, so no device can park on
 *   another's and take its owner's canvas offline.
 *
 *   THE CALLER MUST BE ON THE ACCOUNT. Everything under `/api/m/<machine id>/`
 *   needs a v2 session of a device attached to that machine's account, sent in
 *   its own header (shared/machine-relay.ts). The line forwarded to is named
 *   from the SESSION's username: nothing in the address chooses an account, so
 *   a link cannot address somebody else's machine. One path for every client:
 *   the console page, the desktop app and the watch.
 *
 *   NO COOKIE ADMITS ANYONE. A cookie is something another site can make a
 *   browser send; a header is not. No cookie is read, none is forwarded, and
 *   none a machine sets is passed back.
 *
 *   A MACHINE'S API CROSSES, AND NOTHING ELSE. No page, no asset, no redirect:
 *   an answer that is a page is refused whole, and every answer is sent under
 *   a sandbox, so a machine's bytes can never run on the origin they are read
 *   from. The body is not read and never logged. What is logged is that a
 *   session opened, that it closed, and how many bytes crossed.
 *
 * NOT SEALED YET, AND THIS MATTERS. TLS to cookrew.dev and TLS onward is two
 * hops, not end to end: this process handles plaintext, so a relay operator
 * could read a canvas, including the credential a caller presents to its
 * machine. The frames reserve `sealed` for the ciphertext that fixes
 * it (see relay-frame.ts); until that lands, this path is the owner reaching
 * their own machine through their own registry, and it must not be described
 * as end-to-end private.
 *
 * A RELAY THAT MAY NOT READ (`sealedOnly`, the standalone relay's default):
 * only the machine's sealed session (`~seal/…`) crosses; its plain API is
 * refused, 403 `sealed-only`, after the caller's session is checked and
 * before the line is touched.
 *
 * AND A SESSION IS ONLY GOOD WHILE IT STANDS. A gate that can say so
 * (gate.ts · stillValid) is asked, every `recheckMs`, about the caller each
 * line was opened by and each exchange was asked by; a line it says no to is
 * dropped, both halves, and an exchange is cut. A gate that cannot (the
 * registry's) is never asked, and nothing changes for it.
 *
 * A LINE OUTLIVES ITS PASS BY RENEWING IT, NOT BY REDIALLING. A pass lasts
 * minutes and a line hours; redialling drops every answer in flight. So a
 * desktop sends `POST /v2/canvas/link/<device>/pass`, the pass its line stands
 * on as its Bearer and a later one in the body, and a gate that can say so
 * (gate.ts · renewLine) decides whether the later one takes the seat. If it
 * does, the line, both halves, is asked about the new pass from then on: the
 * same sockets, the same exchanges, a later end. If it does not, nothing
 * changes — a refused renewal never ends a line. Never a takeover: the name is
 * the token's, a second claim on it is still refused, and only the same
 * account, device and sitting may renew. Once every RENEW_EVERY_MS per line.
 */


export interface CanvasRelay {
  hub: RelayHub
  /** Is this account's desktop holding a line right now? */
  live(username: string, deviceId: string): boolean
  /**
   * When this desktop's line was last opened, beaten or closed (null: not
   * since this process started, nor in the sightings file).
   */
  seenAt(username: string, deviceId: string): number | null
  /** Lines one account may hold, as this relay was built: presence reports it as the cap. */
  readonly linksPerAccount: number
  /**
   * The account was deleted: its desktops' lines end, and when they were seen is
   * forgotten. Forgotten by name, not by `deviceIds`: a device signed out earlier
   * is on no such list, and its sighting named the account in plain text.
   */
  hangUp(username: string, deviceIds: readonly string[]): void
  /** Answered it? False when the path belongs to somebody else. */
  handle(request: IncomingMessage, response: ServerResponse, parts: string[], url: URL): boolean
  /**
   * Ask the gate again about every line held and exchange carried, and end the
   * ones it no longer admits. How many were ended; 0 for a gate that cannot say.
   * Runs by itself every `recheckMs`.
   */
  recheck(): number
  /**
   * Ask the gate again about every GUEST exchange in flight that `account`
   * touches, as guest or as the room's owner (all of them when absent), and
   * end the ones it no longer admits, 403 `not_guest`. How many were ended.
   * The registry calls it whenever an account's devices or sittings change.
   */
  recheckGuests(account?: string): number
  stats(): CanvasRelayStats
  stop(): void
}

export interface CanvasRelayDeps {
  /** Who is asking: every identity question the relay has goes here (gate.ts). */
  gate: CanvasGate
  log?: (message: string) => void
  /** A machine of this caller opened its line and holds it. */
  lineOpened?: (caller: RelayCaller) => void
  now?: () => number
  pulseMs?: number
  pulseDeadlineMs?: number
  /** The bounds above, lowered by a test so a cap can be reached in a second. */
  exchangesPerLink?: number
  linksPerAccount?: number
  headDeadlineMs?: number
  idleDeadlineMs?: number
  /** RECEIPT_EVERY_MS, shortened by tests. */
  receiptMs?: number
  bodyBudget?: number
  /** BODY_DEADLINE_MS, shortened by a test. */
  bodyDeadlineMs?: number
  /** LINE_QUEUE_MAX, lowered by a test. */
  lineQueueMax?: number
  /** SEALED_ANSWER_MAX, lowered by a test. */
  sealedAnswerMax?: number
  /** SEALED_LINE_MAX, lowered by a test. */
  sealedLineMax?: number
  /** Where line sightings persist (line-seen.ts); absent = memory only. */
  seenFile?: string
  /** RECHECK_EVERY_MS, shortened by tests. Only a gate with stillValid is rechecked. */
  recheckMs?: number
  /** RENEW_EVERY_MS, for a test. */
  renewEveryMs?: number
  /** Carry a machine's sealed session only, never its plain API (the standalone relay's default). */
  sealedOnly?: boolean
  /** GUEST_ROOMS_PER_ACCOUNT and GUEST_EXCHANGES_PER_ROOM, lowered by a test. */
  guestRoomsPerAccount?: number
  guestExchangesPerRoom?: number
}

/** The room a guest exchange was admitted to, by whose machine (gate.ts · guestRoom). */
interface GuestAt {
  readonly owner: string
  readonly deviceId: string
}

/** An exchange in flight, and who asked for it. */
interface Running {
  readonly caller: RelayCaller
  readonly cut: () => void
  /** A guest's exchange: the room it was let into, and how it ends when the guest no longer stands there. */
  readonly guest?: GuestAt
  readonly unseat?: () => void
}

/** A refusal this file words itself. */
const deny = (response: ServerResponse, code: number, error: string, message: string, headers: Record<string, string> = {}): void =>
  v2Json(response, code, { error, message }, headers)

/**
 * WHICH PAGE MAY CALL THE RELAY PATH: the console, exactly, and no other.
 *
 * A caller that is not a browser (the desktop app, the watch) sends no Origin
 * and is judged by its session alone. A browser always says where its page
 * came from on a request like these, and only the configured console origin is
 * answered: compared whole, never by suffix, and never echoed from the
 * request. A registry that serves no console answers no page at all.
 */
type OriginVerdict = { readonly ok: true; readonly cors: Record<string, string> } | { readonly ok: false }
const originVerdict = (request: IncomingMessage, consoleOrigin: string | null): OriginVerdict => {
  const origin = request.headers.origin
  if (origin === undefined) return { ok: true, cors: {} }
  if (typeof origin !== 'string' || consoleOrigin === null || origin !== consoleOrigin) return { ok: false }
  return { ok: true, cors: { 'access-control-allow-origin': consoleOrigin, 'access-control-expose-headers': 'etag, retry-after, content-range' } }
}

/**
 * The desktop app's own path, which is not a browser and carries no cookie.
 * A page cannot use it to claim a name: a fetch that sets `Authorization` is
 * preflighted, the only page whose preflight is answered is the console's
 * (api-host.ts), and the token it could send is a console session, which is
 * refused this route before it is reached (console-scope.ts). A line is also
 * only ever opened for the device the token itself names (lineFor).
 */
const bearing = (request: IncomingMessage): boolean =>
  (request.headers.authorization ?? '').startsWith('Bearer ')

export function createCanvasRelay(deps: CanvasRelayDeps): CanvasRelay {
  const log = deps.log ?? ((): void => undefined)
  const hub = new RelayHub(log, isCanvasName)
  const counts = { open: 0, opened: 0, closed: 0, bytesUp: 0, bytesDown: 0, cut: 0, renewed: 0 }
  const sealedOnly = deps.sealedOnly ?? false
  /**
   * Who each line held stands on, as the gate let them in: its opener, or the
   * pass it was last renewed on. Asked about again on every recheck.
   */
  const holders = new Map<string, RelayCaller>()
  /**
   * Each line's uplinks, with who each stands on, so a line that is cut loses
   * both halves. Keyed, so a renewal can re-seat a half without losing it.
   */
  const uplinks = new Map<string, ReadonlyMap<symbol, Running>>()
  /** When each line last asked to renew its pass, so a busy one is told to wait. */
  const renewedAt = new Map<string, number>()
  const renewEvery = deps.renewEveryMs ?? RENEW_EVERY_MS
  /** Every exchange in flight, with who asked for it. */
  const running = new Set<Running>()
  const perLink = deps.exchangesPerLink ?? EXCHANGES_PER_LINK
  const perAccount = deps.linksPerAccount ?? LINKS_PER_ACCOUNT
  const headMs = deps.headDeadlineMs ?? HEAD_DEADLINE_MS
  const idleMs = deps.idleDeadlineMs ?? IDLE_DEADLINE_MS
  const receiptMs = deps.receiptMs ?? RECEIPT_EVERY_MS
  const budget = deps.bodyBudget ?? BODY_BUDGET
  const bodyMs = deps.bodyDeadlineMs ?? BODY_DEADLINE_MS
  /** One account's part of that budget: a quarter, and never less than one whole body. */
  const accountShare = Math.max(budget / 4, CANVAS_BODY_MAX)
  const lineQueueMax = deps.lineQueueMax ?? LINE_QUEUE_MAX
  const sealedAnswerMax = deps.sealedAnswerMax ?? SEALED_ANSWER_MAX
  const sealedLineMax = deps.sealedLineMax ?? SEALED_LINE_MAX
  /** Each line's sealed answers that may still have bytes waiting here. */
  const sealedAnswers = new Map<string, ReadonlySet<ServerResponse>>()
  const waitingOn = (line: string): number => [...(sealedAnswers.get(line) ?? [])].reduce((sum, one) => sum + one.writableLength, 0)
  const guestRoomsCap = deps.guestRoomsPerAccount ?? GUEST_ROOMS_PER_ACCOUNT
  const guestPerRoom = deps.guestExchangesPerRoom ?? GUEST_EXCHANGES_PER_ROOM
  /** guest account → line → that guest's exchanges in flight on it (the guest caps above). */
  const guestExchanges = new Map<string, ReadonlyMap<string, number>>()
  const guestCount = (guest: string, line: string, by: number): void => {
    const rooms = new Map(guestExchanges.get(guest) ?? [])
    const left = (rooms.get(line) ?? 0) + by
    if (left > 0) rooms.set(line, left)
    else rooms.delete(line)
    if (rooms.size === 0) guestExchanges.delete(guest)
    else guestExchanges.set(guest, rooms)
  }
  /** Exchanges in flight per line, so one desktop cannot be made to hold many. */
  const exchanges = new Map<string, number>()
  /** The lines each account holds, so one account cannot hold many. */
  const holding = new Map<string, Set<string>>()
  /** Request bytes buffered right now, across every exchange. */
  let buffering = 0
  /** The same, for each account that asks. */
  const bufferingOf = new Map<string, number>()
  const buffer = (account: string, by: number): void => {
    buffering += by
    const left = (bufferingOf.get(account) ?? 0) + by
    if (left > 0) bufferingOf.set(account, left)
    else bufferingOf.delete(account)
  }
  /** When each line was last opened, beaten or closed — presence's lastSeenAt, kept across a restart. */
  const nowMs = deps.now ?? ((): number => Date.now())
  const seen = createLineSeen(deps.seenFile ?? null, nowMs)
  // A build before this one left deleted accounts' sightings behind.
  seen.forgetWhere((name) => deps.gate.isRetired(name.slice(1, name.indexOf('/'))))
  const sawLine = (name: string): void => seen.see(name)

  /** The account a canvas name belongs to. The name is built from a token. */
  const ownerOf = (name: string): string => name.slice(1, name.indexOf('/'))
  const holdsLine = (name: string): void => {
    sawLine(name)
    const owner = ownerOf(name)
    const mine = holding.get(owner) ?? new Set<string>()
    mine.add(name)
    holding.set(owner, mine)
  }
  const releasesLine = (name: string): void => {
    sawLine(name)
    holders.delete(name)
    renewedAt.delete(name)
    const owner = ownerOf(name)
    const mine = holding.get(owner)
    if (mine === undefined) return
    mine.delete(name)
    if (mine.size === 0) holding.delete(owner)
  }

  const live: LinkPulse = new LinkPulse({
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.pulseMs === undefined ? {} : { pulseMs: deps.pulseMs }),
    ...(deps.pulseDeadlineMs === undefined ? {} : { deadlineMs: deps.pulseDeadlineMs }),
    drop: (name, why) => dropLink(name, why)
  })

  /** A line's uplinks end with it: nothing they bring has anywhere to go, and the next line has its own places. */
  const endUplinks = (name: string): void => {
    const halves = [...(uplinks.get(name)?.values() ?? [])]
    uplinks.delete(name)
    halves.forEach((half) => half.cut())
  }

  const dropLink = (name: string, why: string): void => {
    const socket = live.socketOf(name)
    live.release(name)
    releasesLine(name)
    hub.closeDoor(name)
    // The downlink ends too, so the desktop LEARNS and redials: a response
    // ending is the one signal a client reliably observes.
    socket?.close()
    endUplinks(name)
    log(`canvas relay: ${name} ${why}`)
  }

  // ── the desktop's own line ─────────────────────────────────────────────

  /**
   * WHOSE LINE THIS IS, from the token and never from the path.
   *
   * The path names a device only so a mistake is a 403 rather than a silently
   * different line; the name that gets registered is built from the session's
   * own `sub` and `dev`. A desktop can therefore only ever hold the line for
   * itself, which is the property that makes "is this desktop live" a fact
   * about that desktop.
   */
  const lineFor = (
    request: IncomingMessage,
    response: ServerResponse,
    raw: string
  ): { readonly name: string; readonly signed: RelayCaller } | null => {
    const signed = deps.gate.line(request)
    if (signed === null) {
      relayRefuse(response, 401, 'unauthenticated')
      return null
    }
    const deviceId = (decodeSegment(raw) ?? '').toLowerCase()
    if (!isCanvasDeviceId(deviceId) || deviceId !== signed.tokenDevice) {
      relayRefuse(response, 403, 'not_this_device')
      return null
    }
    return { name: canvasName(signed.account, deviceId), signed }
  }

  /** THE DESKTOP'S DOWNLINK — held open for the life of the line. */
  const downlink = (request: IncomingMessage, response: ServerResponse, raw: string): void => {
    const line = lineFor(request, response, raw)
    if (line === null) return
    const { name } = line
    // BEFORE THE HEAD GOES OUT, so a refusal is a status a client can read
    // rather than an abort frame it has to parse. One line per desktop is the
    // hub's own rule (a second claim on a name is refused); this is the other
    // half of it — an account with a hundred device ids may still only hold a
    // handful of lines at once.
    const mine = holding.get(ownerOf(name))
    if (mine !== undefined && !mine.has(name) && mine.size >= perAccount) {
      deny(
        response,
        429,
        'too_many_links',
        `That account is already holding ${perAccount} canvas lines. Close Cookrew on a Mac you are not using.`
      )
      return
    }
    const write = openNdjson(response)
    const socket: HubSocket = {
      send: write,
      close: () => {
        if (!response.writableEnded) response.end()
      },
      // What this process holds for the Mac and the Mac has not read yet (LINE_QUEUE_MAX).
      queued: () => response.writableLength
    }
    // `receipts`: this registry answers an uplink's `?acks=1` (sendReceipts).
    const opened = hub.openDoor(name, socket, { receipts: true })
    if (!opened.ok) {
      // A line already held. Said in the stream rather than as a status,
      // because the head is already out — and a second claim is REFUSED
      // rather than taking over, since a takeover is how a stolen session
      // steals the traffic meant for the real machine.
      write(encodeFrame({ t: 'abort', id: 'x', reason: opened.reason }))
      response.end()
      return
    }
    // A desktop that opens a downlink and never an uplink is dropped by the
    // same deadline as one whose uplink died.
    live.hold(name, socket)
    holdsLine(name)
    holders.set(name, line.signed)
    log(`canvas relay: ${name} opened a line`)
    deps.lineOpened?.(line.signed)
    // THE RESPONSE, not the request: a GET's request stream completes as soon
    // as its empty body has arrived, so listening there drops the line at once.
    response.on('close', () => {
      if (live.holds(name, socket)) {
        live.release(name)
        releasesLine(name)
        hub.closeDoor(name)
        endUplinks(name)
        log(`canvas relay: ${name} closed its line`)
      }
    })
  }

  /**
   * RECEIPTS FOR AN UPLINK THAT ASKED: how many bytes of its body have arrived,
   * on its own downlink, at most every RECEIPT_EVERY_MS. Counted from this
   * uplink's first byte, so a redialled line starts again from zero, which is
   * what the desktop's own count does too.
   */
  const sendReceipts = (request: IncomingMessage, current: () => boolean, socket: HubSocket): void => {
    let got = 0
    let told = 0
    let timer: NodeJS.Timeout | null = null
    const tell = (): void => {
      timer = null
      if (got === told || !current()) return
      told = got
      socket.send(encodeFrame({ t: 'got', n: got }))
    }
    request.on('data', (chunk: Buffer) => {
      got += chunk.byteLength
      if (timer !== null) return
      timer = setTimeout(tell, receiptMs)
      timer.unref?.()
    })
    const stop = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
    // AT ONCE, before a byte has arrived: it is how the desktop learns this
    // registry sends receipts, so its first answer is already paced rather
    // than poured out ahead of the first receipt.
    if (current()) socket.send(encodeFrame({ t: 'got', n: 0 }))
    // Not request.on('close'): on a streaming request it fires at once (see
    // the uplink below). A late timer is harmless anyway: it checks the line.
    request.on('end', stop)
    request.on('error', stop)
  }

  /** THE DESKTOP'S UPLINK — one long chunked POST carrying answers back. */
  const uplink = (request: IncomingMessage, response: ServerResponse, raw: string): void => {
    const line = lineFor(request, response, raw)
    if (line === null) return
    const { name } = line
    const socket = live.socketOf(name)
    if (socket === undefined) {
      deny(response, 409, 'no_link', 'Open the downlink for this Mac before its uplink.')
      return
    }
    if ((uplinks.get(name)?.size ?? 0) >= UPLINKS_PER_LINE) {
      deny(response, 429, 'too_many_uplinks', 'This Mac’s line already has its uplink.', { connection: 'close' })
      return
    }
    // Held beside its line, so a line that is cut takes this half with it.
    const key = Symbol(name)
    const half: Running = { caller: line.signed, cut: () => request.destroy() }
    uplinks.set(name, new Map(uplinks.get(name) ?? []).set(key, half))
    const forget = (): void => {
      const now = uplinks.get(name)
      if (now === undefined || !now.has(key)) return
      const rest = new Map(now)
      rest.delete(key)
      if (rest.size === 0) uplinks.delete(name)
      else uplinks.set(name, rest)
    }
    // Not request.on('close'): on a streaming request it fires at once (below).
    response.on('close', forget)
    request.on('error', forget)
    if (wantsReceipts(request)) sendReceipts(request, () => live.socketOf(name) === socket, socket)
    readFrameLines(request, (line) => {
      // The pong is for the relay, not for any reader.
      if (line.startsWith('{"t":"pong"')) {
        // A pong already in flight when the line was dropped sees a line that
        // is gone, and a sighting now would write a deleted name back.
        if (live.socketOf(name) === socket) {
          live.beat(name)
          sawLine(name)
        }
      }
      else hub.fromDoor(name, line)
    })
    /**
     * NO UPLINK MEANS NOT REACHABLE, and the line must stop claiming otherwise.
     * The downlink is what holds the name; a desktop whose uplink died would
     * receive every request and answer none while the picker said RELAY.
     */
    const gone = (): void => {
      if (live.socketOf(name) === socket) dropLink(name, 'lost its uplink')
    }
    // NOT request.on('close') — on a streaming request that fires immediately
    // and would un-register a desktop that had just connected.
    request.on('end', () => {
      forget()
      gone()
      if (!response.writableEnded) v2Json(response, 200, { ok: true })
    })
    request.on('error', gone)
    response.on('close', () => {
      if (!response.writableEnded) gone()
    })
  }

  // ── the line's pass, renewed in place ──────────────────────────────────

  /** The line, both halves, stands on `caller` from now on. Nothing is closed or reopened. */
  const reseat = (name: string, caller: RelayCaller): void => {
    holders.set(name, caller)
    const halves = uplinks.get(name)
    if (halves !== undefined) uplinks.set(name, new Map([...halves].map(([key, half]) => [key, { ...half, caller }] as const)))
  }

  const renewalRefusals: Record<400 | 408 | 413, readonly [string, string]> = {
    400: ['bad_renewal', 'A renewal is one JSON object: { "pass": "<the new line pass>" }.'],
    408: ['timed_out', 'That renewal took too long to arrive. The line is held on the pass it had.'],
    413: ['too_large', 'That renewal is larger than a pass can be.']
  }

  /**
   * POST /v2/canvas/link/<device>/pass — THE PASS A LINE STANDS ON, REPLACED.
   *
   * Whose line is the Bearer's (lineFor), and only a line held now is renewed.
   * The ask is counted BEFORE its body is read, so two at once are one, and
   * every ask counts whatever comes of it: only a holder of a valid line pass
   * for this very line can reach here to spend it. Then the gate decides; a
   * refusal changes nothing and its reason goes to the log, never the asker.
   */
  const renewal = (request: IncomingMessage, response: ServerResponse, raw: string, renew: NonNullable<CanvasGate['renewLine']>): void => {
    const line = lineFor(request, response, raw)
    if (line === null) return void request.resume()
    const { name } = line
    if (!holders.has(name)) {
      deny(response, 409, 'no_link', 'This Mac is not holding a line here to renew. Open one with the new pass.')
      return void request.resume()
    }
    const at = nowMs()
    const last = renewedAt.get(name)
    if (last !== undefined && at - last < renewEvery) {
      const wait = Math.max(1, Math.ceil((renewEvery - (at - last)) / 1000))
      deny(response, 429, 'too_many_renewals', `This line asked to renew its pass moments ago. Ask again in ${wait} s.`, { 'retry-after': String(wait) })
      return void request.resume()
    }
    renewedAt.set(name, at)
    readRenewal(request, (body) => {
      if (!body.ok) {
        const [error, message] = renewalRefusals[body.status]
        return deny(response, body.status, error, message, body.status === 408 ? { connection: 'close' } : {})
      }
      // Asked again now: the line may have ended, or been opened afresh, while the body came.
      const seated = holders.get(name)
      if (seated === undefined) return deny(response, 409, 'no_link', 'This Mac is not holding a line here to renew. Open one with the new pass.')
      const outcome = renew.call(deps.gate, seated, line.signed, body.pass)
      if (!outcome.ok) {
        log(`canvas relay: ${name} renewal refused (${outcome.reason}); the line stands as it was`)
        return deny(response, 403, 'renewal_refused', 'That pass cannot take this line’s place. The line is held on the pass it had.')
      }
      if (!outcome.already) {
        reseat(name, outcome.caller)
        counts.renewed += 1
        log(`canvas relay: ${name} renewed its pass`)
      }
      v2Json(response, 200, { ok: true, exp: outcome.exp })
    })
  }

  // ── a caller's side ────────────────────────────────────────────────────

  /**
   * EVERYTHING UNDER /api/m/<machine id>/api/, forwarded as it stands.
   *
   * What admits a caller HERE is the account session in its own header; what
   * admits them at the MACHINE is the credential they already hold there. Two
   * credentials for two different questions, and neither is invented on the
   * way through — this end only says which device of the account is asking
   * (`callerDeviceHeaders`).
   */
  const proxy = (request: IncomingMessage, response: ServerResponse, url: URL, cors: Record<string, string>): void => {
    const segments = url.pathname.split('/')
    const signed = deps.gate.caller(request)
    if (signed === null) {
      relayRefuse(response, 401, 'unauthenticated', { ...RELAY_PRIVATE, ...cors })
      return
    }
    const deviceId = decodeSegment(segments[3] ?? '') ?? ''
    const route = segments.slice(4).join('/')
    const shaped = isMachineId(deviceId) && isRelayedRoute(route)
    const own = shaped && (signed.machines.includes(deviceId) || (signed.sealedOnlyTo?.includes(deviceId) === true && isSealedRoute(route)))
    /*
     * OR A GUEST OF THAT ONE ROOM (S6): a machine of ANOTHER account, reached
     * only when the gate says it lets this caller in as a guest (gate.ts ·
     * guestRoom). A gate that cannot say (the standalone relay's) admits none.
     */
    const room = shaped && !own && deps.gate.guestRoom !== undefined ? deps.gate.guestRoom.call(deps.gate, signed, deviceId) : null
    // A guest speaks the room API and nothing else of the machine, the sealed session included.
    const strays = room !== null && !isGuestRoute((request.method ?? 'GET').toUpperCase(), `${route}${url.search}`)
    // NOT YOURS READS AS NOT THERE: a signed-in caller asking about a machine
    // that is neither one of its own account's nor a room it is a guest of
    // learns nothing about whether it exists. The same answer for an address
    // that is not a machine's API.
    if ((!own && room === null) || strays) {
      relayRefuse(response, 404, 'not_found', { ...RELAY_PRIVATE, ...cors })
      return
    }
    const guest: GuestAt | undefined = room === null ? undefined : { owner: room.owner, deviceId }
    // A RELAY THAT MAY NOT READ carries nothing it could. Said before the line
    // is asked about, so it is the same whether or not the machine holds one,
    // and not a byte of the plain request reaches it.
    if (sealedOnly && !isSealedRoute(route)) {
      deny(
        response,
        403,
        SEALED_ONLY,
        'This relay carries sealed sessions only, so nothing it carries can be read on the way. Seal the session to this machine and ask again.',
        { ...RELAY_PRIVATE, ...cors }
      )
      return
    }
    // The line is named from the SESSION's account, never from the address — or, for a guest, from the room the gate found.
    const name = canvasName(guest === undefined ? signed.account : guest.owner, deviceId)
    if (!hub.has(name)) {
      deny(response, 503, 'no_link', 'That machine is not holding a relay session just now.', { ...RELAY_PRIVATE, ...cors })
      return
    }
    const path = `/${route}${url.search}`

    const method = (request.method ?? 'GET').toUpperCase()
    const chunks: Buffer[] = []
    let size = 0
    /** This request's share of the shared budget, so it can be given back. */
    let counted = 0
    let refusal: 'too_large' | 'busy' | null = null
    const release = (): void => {
      buffer(signed.account, -counted)
      counted = 0
    }
    const late = setTimeout(() => {
      chunks.length = 0
      release()
      deny(response, 408, 'timed_out', 'That request took too long to arrive. Try again on a better connection.', { ...RELAY_PRIVATE, ...cors, connection: 'close' })
    }, bodyMs)
    late.unref?.()
    request.on('data', (chunk: Buffer) => {
      if (refusal !== null || response.headersSent) return
      size += chunk.byteLength
      // Two different noes: this body is too big for the path, or the process
      // is already holding as much as it will hold for everybody, or for this
      // account, at once.
      if (size > CANVAS_BODY_MAX) refusal = 'too_large'
      else if (buffering + chunk.byteLength > budget || (bufferingOf.get(signed.account) ?? 0) + chunk.byteLength > accountShare) refusal = 'busy'
      if (refusal !== null) {
        chunks.length = 0
        release()
        request.resume()
        return
      }
      buffer(signed.account, chunk.byteLength)
      counted += chunk.byteLength
      chunks.push(chunk)
    })
    // Whatever ends this request — an end, an abort, a dropped network — the
    // budget is given back. A leak here is a relay that refuses everybody
    // after a while and cannot say why.
    request.on('close', () => {
      clearTimeout(late)
      release()
    })
    request.on('end', () => {
      clearTimeout(late)
      release()
      // Answered already: it was late.
      if (response.headersSent) return
      if (refusal === 'too_large') {
        deny(response, 413, 'too_large', 'That was larger than this path carries. Four megabytes is the limit.', { ...RELAY_PRIVATE, ...cors })
        return
      }
      if (refusal === 'busy') {
        deny(response, 503, 'busy', 'The relay is carrying more than it can right now. Try again in a moment.', { ...RELAY_PRIVATE, ...cors })
        return
      }
      const body = Buffer.concat(chunks)
      // A MAC THAT IS NOT READING ITS LINE is not sent more to hold for it here: a request with no body waits there too.
      if ((live.socketOf(name)?.queued?.() ?? 0) + body.byteLength > lineQueueMax) {
        deny(response, 503, 'busy', 'That machine is not taking what is sent to it right now. Try again in a moment.', { ...RELAY_PRIVATE, ...cors })
        return
      }
      counts.bytesUp += body.byteLength
      open(request, response, {
        name,
        caller: signed,
        method,
        path,
        cors,
        headers: {
          ...allowedRequestHeaders(request.headers),
          // LAST, so nothing a caller invented can shadow them. A GUEST IS NO
          // DEVICE OF THE ACCOUNT, so its exchange says nothing in the device
          // headers (which a machine reads as "my account's device") and only
          // who the guest is; the guest pass names its device to the machine.
          ...(guest === undefined ? callerDeviceHeaders(signed.device) : { [GUEST_HEADER]: signed.account })
        },
        body,
        ...(guest === undefined ? {} : { guest })
      })
    })
  }

  /** One exchange, from the open frame to the last byte of the answer. */
  const open = (
    request: IncomingMessage,
    response: ServerResponse,
    exchange: {
      name: string
      /** Who asked: the gate is asked about them again while this runs. */
      caller: RelayCaller
      method: string
      path: string
      /** What lets the console's page read this answer, or nothing for a caller that is not a page. */
      cors: Record<string, string>
      headers: Record<string, string>
      body: Buffer
      /** The room a guest exchange was admitted to, or absent for the account's own device. */
      guest?: GuestAt
    }
  ): void => {
    /*
     * A GUEST'S EXCHANGE IS NAMED AS ONE: in the log it is `<line> as guest
     * @<guest>`, never the owner's line alone, and it is counted against the
     * guest's own caps before the line's.
     */
    const guestName = exchange.guest === undefined ? undefined : exchange.caller.account
    const label = guestName === undefined ? exchange.name : `${exchange.name} as guest @${guestName}`
    const guestRooms = guestName === undefined ? undefined : guestExchanges.get(guestName)
    if (guestName !== undefined && guestRooms !== undefined && !guestRooms.has(exchange.name) && guestRooms.size >= guestRoomsCap) {
      deny(response, 429, 'too_many_rooms', `That account is already in ${guestRoomsCap} shared sandboxes at once. Close one first.`, {
        ...RELAY_PRIVATE,
        ...exchange.cors
      })
      return
    }
    if (guestName !== undefined && (guestRooms?.get(exchange.name) ?? 0) >= guestPerRoom) {
      deny(response, 503, 'too_many_exchanges', `You are already carrying ${guestPerRoom} requests to that sandbox. Try again in a moment.`, {
        ...RELAY_PRIVATE,
        ...exchange.cors
      })
      return
    }
    // THE LINE IS SOMEBODY'S LAPTOP. It answers a handful of things at once,
    // and a caller opening a thousand exchanges against it is not using it —
    // it is making this process and that machine hold a thousand of anything.
    const inFlight = exchanges.get(exchange.name) ?? 0
    if (inFlight >= perLink) {
      deny(
        response,
        503,
        'too_many_exchanges',
        `That machine is already carrying ${perLink} requests through the relay. Try again in a moment.`,
        { ...RELAY_PRIVATE, ...exchange.cors }
      )
      return
    }
    let headed = false
    /** The answer was refused at its head: nothing after it is written. */
    let refused = false
    /** Does more of it, or of its line's sealed answers together, wait here than may (SEALED_ANSWER_MAX, SEALED_LINE_MAX)? */
    const sealed = isSealedRoute(exchange.path.slice(1))
    const tooFarBehind = (): boolean => sealed && (response.writableLength > sealedAnswerMax || waitingOn(exchange.name) > sealedLineMax)
    /** This exchange's stream on the line, once it is open. */
    let streamId: string | null = null
    let down = 0
    const finish = (): void => {
      if (!response.writableEnded) response.end()
    }
    /**
     * TWO CLOCKS, because there are two ways a relayed exchange dies quietly.
     *
     * A desktop that never answers at all would otherwise hold this request,
     * its buffered body and a stream id forever — no socket closes, because
     * both ends are still perfectly connected to a relay that is waiting. And
     * a stream that was answered and then stopped mid-body looks, from here,
     * exactly like an SSE line with nothing to say. So: a wall-clock deadline
     * until the first head frame, and an idle deadline between chunks after
     * it, which every chunk — including the line's own keepalive — resets.
     */
    let clock: NodeJS.Timeout | null = null
    const stopClock = (): void => {
      if (clock !== null) clearTimeout(clock)
      clock = null
    }
    const startClock = (ms: number, why: string): void => {
      stopClock()
      clock = setTimeout(() => expire(why), ms)
      clock.unref?.()
    }
    /** One frame of the machine's answer, written out. */
    const takeFrame = (line: string): void => {
      const frame = decodeFrame(line)
      if (!frame) return
      if (frame.t === 'head' && !headed) {
        headed = true
        // NOT AN API ANSWER: a page a browser would run, or a redirect to
        // somewhere a machine chose. Refused whole, the machine told to stop,
        // and not a byte of what it sent passed on.
        const type = Object.entries(frame.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? ''
        if ((frame.status >= 300 && frame.status < 400 && frame.status !== 304) || isPageType(type)) {
          refused = true
          stopClock()
          deny(response, 502, 'not_an_api', 'That machine answered with something other than its API.', {
            ...RELAY_PRIVATE,
            ...exchange.cors
          })
          if (streamId !== null) hub.closeCaller(streamId)
          return
        }
        startClock(idleMs, 'went silent after its head')
        response.writeHead(frame.status, relayAnswerHeaders(frame.headers, exchange.cors))
        return
      }
      if (refused) return
      if (frame.t === 'chunk') {
        startClock(idleMs, 'went silent mid-answer')
        const bytes = Buffer.from(frame.data, 'base64')
        down += bytes.byteLength
        counts.bytesDown += bytes.byteLength
        if (!response.writableEnded) response.write(bytes)
        if (streamId !== null && tooFarBehind()) {
          log(`canvas relay: ${label} session ${streamId} given up: its reader fell too far behind`)
          // The machine first, so nothing more is routed here; then what waited goes with the connection.
          hub.closeCaller(streamId)
          response.destroy()
        }
        return
      }
      if (frame.t === 'end') {
        stopClock()
        finish()
        return
      }
      if (frame.t === 'abort') {
        stopClock()
        // Nothing has been said yet: a status is still possible, and it is
        // kinder than an empty 200.
        if (!headed) {
          headed = true
          deny(response, 502, 'no_link', 'That machine stopped answering part-way through.', { ...RELAY_PRIVATE, ...exchange.cors })
        }
        finish()
      }
    }
    const socket: HubSocket = {
      // NOTHING A MACHINE SENDS MAY THROW PAST HERE. This runs inside the
      // line's own reader; an error let out of it would end the process, and
      // with it every other machine's line. The exchange is given up instead.
      send: (line) => {
        try {
          takeFrame(line)
        } catch {
          // Whatever it was, the reader is told plainly if nothing has gone out yet.
          if (!response.headersSent) {
            headed = true
            refused = true
            deny(response, 502, 'not_an_api', 'That machine answered with something other than its API.', { ...RELAY_PRIVATE, ...exchange.cors })
          }
          expire('answered with something the relay could not write')
        }
      },
      close: finish
    }
    const opened = hub.openStream(exchange.name, socket, {
      method: exchange.method,
      path: exchange.path,
      headers: exchange.headers
    })
    if (!opened.ok) {
      deny(response, 503, 'no_link', 'That machine is not holding a relay session just now.', { ...RELAY_PRIVATE, ...exchange.cors })
      return
    }
    streamId = opened.id
    counts.open += 1
    counts.opened += 1
    exchanges.set(exchange.name, inFlight + 1)
    if (guestName !== undefined) guestCount(guestName, exchange.name, 1)
    startClock(headMs, 'was never answered')
    // THE BODY IS NOT LOGGED AND NOT READ. Only that a session opened, under
    // which name, and — when it ends — how much crossed.
    log(`canvas relay: ${label} session ${opened.id} opened`)
    // BASE64, in both directions. A canvas serves images and fonts as well as
    // JSON, and a frame's `data` is a JSON string: bytes that are not valid
    // UTF-8 would come out mangled. It is also the shape a sealed payload will
    // have, so the encoding does not change again when the seal lands.
    for (let at = 0; at < exchange.body.byteLength; at += CANVAS_CHUNK) {
      const slice = exchange.body.subarray(at, at + CANVAS_CHUNK)
      const done = at + CANVAS_CHUNK >= exchange.body.byteLength
      hub.fromCaller(
        opened.id,
        socket,
        encodeFrame({ t: 'body', id: opened.id, data: slice.toString('base64'), ...(done ? { done: true } : {}) })
      )
    }
    if (exchange.body.byteLength === 0) {
      hub.fromCaller(opened.id, socket, encodeFrame({ t: 'body', id: opened.id, data: '', done: true }))
    }
    let accounted = false
    /**
     * ITS CALLER NO LONGER STANDS (recheck): the desktop is told to stop, the
     * reader is told plainly if nothing has gone out yet, and the exchange is
     * let go of — an answer streaming to a revoked device is not let run on.
     */
    const mine: Running = {
      caller: exchange.caller,
      cut: () => {
        stopClock()
        log(`canvas relay: ${label} session ${opened.id} cut: the pass it was asked on no longer stands`)
        hub.closeCaller(opened.id)
        if (!headed) {
          headed = true
          relayRefuse(response, 401, 'unauthenticated', { ...RELAY_PRIVATE, ...exchange.cors })
        }
        finish()
        settle()
      },
      ...(exchange.guest === undefined
        ? {}
        : {
            guest: exchange.guest,
            // THE GUEST NO LONGER STANDS IN THAT ROOM (recheckGuests): the machine is told to stop and the reader why.
            unseat: () => {
              stopClock()
              log(`canvas relay: ${label} session ${opened.id} ended: the guest no longer stands`)
              hub.closeCaller(opened.id)
              if (!headed) {
                headed = true
                deny(response, 403, 'not_guest', 'You are no longer a guest of that sandbox.', { ...RELAY_PRIVATE, ...exchange.cors })
              }
              finish()
              settle()
            }
          })
    }
    running.add(mine)
    if (sealed) sealedAnswers.set(exchange.name, new Set(sealedAnswers.get(exchange.name)).add(response))
    const settle = (): void => {
      if (accounted) return
      accounted = true
      running.delete(mine)
      if (sealed) {
        const others = new Set(sealedAnswers.get(exchange.name))
        others.delete(response)
        if (others.size === 0) sealedAnswers.delete(exchange.name)
        else sealedAnswers.set(exchange.name, others)
      }
      stopClock()
      counts.open -= 1
      counts.closed += 1
      const left = (exchanges.get(exchange.name) ?? 1) - 1
      if (left <= 0) exchanges.delete(exchange.name)
      else exchanges.set(exchange.name, left)
      if (guestName !== undefined) guestCount(guestName, exchange.name, -1)
      log(`canvas relay: ${label} session ${opened.id} closed, ${exchange.body.byteLength}b up, ${down}b down`)
    }
    /**
     * A deadline passed. The desktop is told to stop (so it does not go on
     * writing into a stream nobody is reading), the reader is given a status
     * if none has gone out yet, and the exchange is released — the whole point
     * of a bound is that the thing it bounds is actually let go of.
     */
    const expire = (why: string): void => {
      stopClock()
      log(`canvas relay: ${label} session ${opened.id} ${why}`)
      hub.closeCaller(opened.id)
      if (!headed) {
        headed = true
        deny(response, 504, 'timed_out', 'That machine did not answer in time. Try again in a moment.', { ...RELAY_PRIVATE, ...exchange.cors })
      }
      finish()
      settle()
    }
    response.on('close', () => {
      // THE READER HUNG UP — a closed tab, a lost network, a killed app. The
      // request's own close fires as soon as its body is in, which for most
      // exchanges is immediately; the response closing early is the honest one.
      if (!response.writableEnded) hub.closeCaller(opened.id)
      settle()
    })
    response.on('finish', settle)
    void request
  }

  // ── asking again ───────────────────────────────────────────────────────

  /**
   * EVERY LINE AND EVERY EXCHANGE, PUT TO THE GATE AGAIN. A line whose opener
   * no longer stands is dropped, both halves; so is a line any of whose
   * uplinks does not (an uplink is admitted on a pass of its own). An exchange
   * whose caller no longer stands is cut. Collected first and ended after, so
   * nothing is ended while the maps it is in are being walked.
   */
  /** A device taken back: when its line was seen is forgotten too. Last, so a line just dropped is not written back. */
  const forgetGoneDevices = (): void => {
    const gone = deps.gate.deviceGone
    if (gone === undefined) return
    seen.forgetWhere((name) => gone.call(deps.gate, name.slice(name.lastIndexOf('/') + 1)))
  }

  /**
   * EVERY GUEST EXCHANGE `account` TOUCHES, PUT TO THE GATE AGAIN (S6).
   * Admission was a check at the start of an exchange, and a stream lives for
   * as long as the guest keeps reading — so when a guest is taken off a list,
   * the room is torn down, or the guest's device or sitting ends, what is held
   * open for them ends too.
   */
  const recheckGuests = (account?: string): number => {
    const ask = deps.gate.guestRoom
    const touched = [...running].filter(
      (one) => one.guest !== undefined && (account === undefined || one.caller.account === account || one.guest.owner === account)
    )
    const gone = touched.filter((one) => ask === undefined || ask.call(deps.gate, one.caller, one.guest?.deviceId ?? '')?.owner !== one.guest?.owner)
    gone.forEach((one) => one.unseat?.())
    counts.cut += gone.length
    return gone.length
  }

  const recheck = (): number => {
    const ended = recheckStanding()
    forgetGoneDevices()
    return ended
  }

  const recheckStanding = (): number => {
    const stands = deps.gate.stillValid
    if (stands === undefined) return 0
    const ask = (caller: RelayCaller): boolean => stands.call(deps.gate, caller)
    const halvesOf = (name: string): Running[] => [...(uplinks.get(name)?.values() ?? [])]
    const lines = [...holders.entries()]
      .filter(([name, caller]) => !ask(caller) || halvesOf(name).some((half) => !ask(half.caller)))
      .map(([name]) => name)
    const callers = [...running].filter((one) => !ask(one.caller))
    for (const name of lines) {
      const halves = halvesOf(name)
      dropLink(name, 'ended: the pass it was opened on no longer stands')
      halves.forEach((half) => half.cut())
    }
    // An exchange on a line just dropped has already ended with it: not cut twice, nor counted twice.
    const exchangesCut = callers.filter((one) => running.has(one))
    exchangesCut.forEach((one) => one.cut())
    counts.cut += lines.length + exchangesCut.length
    return lines.length + exchangesCut.length
  }

  const rechecking: NodeJS.Timeout | null =
    deps.gate.stillValid === undefined && deps.gate.deviceGone === undefined
      ? null
      : setInterval(() => {
          // Nothing a gate says may end the process, and with it every other line.
          try {
            recheck()
          } catch (error) {
            log(`canvas relay: a recheck failed (${error instanceof Error ? error.message : String(error)})`)
          }
        }, deps.recheckMs ?? RECHECK_EVERY_MS)
  rechecking?.unref?.()

  return {
    hub,
    live: (username, deviceId) => hub.has(canvasName(username, deviceId)),
    hangUp: (username, deviceIds) => {
      const under = `@${username}/`
      const lines = new Set([...deviceIds.map((id) => canvasName(username, id)), ...hub.namesUnder(under)])
      for (const name of lines) dropLink(name, 'account deleted')
      seen.forgetWhere((name) => name.startsWith(under))
    },
    seenAt: (username, deviceId) => seen.get(canvasName(username, deviceId)) ?? null,
    linksPerAccount: perAccount,
    recheck,
    recheckGuests,
    stats: () => ({ links: live.size, ...counts }),
    stop: () => {
      if (rechecking !== null) clearInterval(rechecking)
      live.stop()
      seen.flush()
    },
    handle(request, response, parts, url) {
      const method = request.method ?? 'GET'
      // The desktop's own pair of halves, under one name: GET is the downlink,
      // POST the uplink, and neither exists without the other.
      if (parts.length === 4 && parts[0] === 'v2' && parts[1] === 'canvas' && parts[2] === 'link') {
        // THE GET IS GATED TOO, and that is the unusual part: it is a read by
        // its method and a WRITE by its effect, because it claims a name. A
        // cross-site page that could cause one could take a desktop's own line
        // before the desktop asks for it, and the owner would find their Mac
        // unreachable with nothing to look at. The app's Bearer path is not a
        // browser and is unaffected.
        if (!bearing(request) && crossSite(request)) {
          relayRefuse(response, 403, 'bad_origin')
          return true
        }
        if (method === 'GET') downlink(request, response, parts[3])
        else if (method === 'POST') uplink(request, response, parts[3])
        else relayRefuse(response, 405, 'method_not_allowed')
        return true
      }
      // The line's pass, renewed in place: only behind a gate that can say whether it may be.
      const renew = deps.gate.renewLine
      if (parts.length === 5 && parts[0] === 'v2' && parts[1] === 'canvas' && parts[2] === 'link' && parts[4] === 'pass' && renew !== undefined) {
        if (!bearing(request) && crossSite(request)) relayRefuse(response, 403, 'bad_origin')
        else if (method === 'POST') renewal(request, response, parts[3], renew)
        else relayRefuse(response, 405, 'method_not_allowed')
        return true
      }
      // ONE RELAY PATH, for every client (shared/machine-relay.ts): the machine
      // and route in the path (`/api/m/<machine>/<route>`), or at the one
      // address `/api/m` with both in headers, which is how a browser page
      // asks its preflight once (relayAtOneAddress).
      if (parts.length >= 2 && parts[0] === 'api' && parts[1] === 'm') {
        const verdict = originVerdict(request, deps.gate.consoleOrigin)
        // A page of any origin but the console's is refused before a session is
        // read or a machine asked, and told nothing it could read.
        if (!verdict.ok) {
          relayRefuse(response, 403, 'bad_origin', RELAY_PRIVATE)
          return true
        }
        // THE PREFLIGHT IS ANSWERED HERE, before auth and without the machine:
        // a browser sends it with no credential by construction, and its
        // answer is a list of names, the same for every path.
        if (method === 'OPTIONS') {
          if (verdict.cors['access-control-allow-origin'] === undefined) {
            relayRefuse(response, 403, 'bad_origin', RELAY_PRIVATE)
            return true
          }
          response.writeHead(204, {
            ...RELAY_PRIVATE,
            ...verdict.cors,
            'access-control-allow-methods': RELAY_CORS_METHODS,
            'access-control-allow-headers': RELAY_CORS_HEADERS,
            'access-control-max-age': RELAY_CORS_MAX_AGE
          })
          response.end()
          return true
        }
        const target = parts.length === 2 ? oneAddress(request, url) : url
        if (target === null) {
          relayRefuse(response, 404, 'not_found', { ...RELAY_PRIVATE, ...verdict.cors })
          return true
        }
        proxy(request, response, target, verdict.cors)
        return true
      }
      return false
    }
  }
}
