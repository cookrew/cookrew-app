import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { json, readJsonBody } from './http'
import { RelayHub, type HubSocket } from '../../relay/src/hub'
import { BODY_BUDGET, EXCHANGES_PER_LINK, LINE_QUEUE_MAX } from '../../relay/src/canvas-policy'
import { HEARTBEAT_MS, LinkPulse, openNdjson, readFrameLines } from '../../relay/src/link'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import type { IdentityService } from './identity'

/**
 * THE RELAY, OVER PLAIN HTTP.
 *
 * WHY NOT WEBSOCKETS, which this obviously wants to be. The door runs inside
 * Electron on Node 20, which has no WebSocket client, and adding `ws` puts a
 * native-ish dependency into the app to carry frames a POST already carries.
 * More importantly the far end is meant to be able to live behind a CDN, and
 * ordinary HTTP is the shape that survives that move. The frame protocol is
 * unchanged either way — this is a transport, and swapping it later touches
 * only this file and its two clients.
 *
 * THREE CONNECTIONS, and the asymmetry is deliberate:
 *
 *   the DOOR holds a long downlink (GET, NDJSON) because it cannot be dialled;
 *   the DOOR pushes on a long chunked POST, because terminal output is the
 *     high-volume direction and a POST per burst would be absurd;
 *   a CALLER gets ONE HTTP REQUEST PER EXCHANGE — body up, frames streaming
 *     down. No duplex, no long-lived caller socket, and hanging up is just
 *     aborting the request, which every network already knows how to do.
 *
 * WHAT THIS FILE MAY NOT BECOME. It moves opaque bytes. It holds no key of
 * either side, and it must never grow a branch that reads a payload — every
 * question of who may call is answered at the door, on the author's machine.
 */

/** How long a ticket stands between being minted and being used. */
const TICKET_TTL_MS = 60_000
/** A caller's whole request body. The gate takes small JSON posts. */
const MAX_BODY = 256 * 1024
/** How long a call's request may take to arrive: MAX_BODY on a line of 9 KB/s. */
export const CALL_BODY_DEADLINE_MS = 30_000
/**
 * How long a call may wait for the door's head. NOT the canvas path's thirty seconds: a door answers
 * `/ask` when its crew has, and waits ten minutes for that (main/ask.ts · askTerminal), after minting
 * the crew and before reading its reply. Nor is there a clock between the pieces of an answer: a
 * line is as quiet as its terminal, with no beat of its own.
 */
export const CALL_HEAD_DEADLINE_MS = 15 * 60_000

const NAME =
  /^@([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/

export interface RelayHttp {
  hub: RelayHub
  /**
   * The account was deleted: every door under its handle ends, listed or not,
   * for the door and each caller on it, and no ticket already minted can reopen one.
   */
  hangUpHandle(handle: string): void
  /** Answered it? Returns false when the path is not the relay's. */
  handle(request: IncomingMessage, response: ServerResponse, parts: string[], url: URL): boolean
  /** For the health page. */
  stats(): { doors: number; streams: number; tickets: number }
}

interface Ticket {
  name: string
  /** The handle the assertion proved, and the team under it. */
  handle: string
  team: string
  /**
   * WHICH MACHINE IS CLAIMING, as it described itself — its device id and its
   * name (V3-18). Both absent for a door that did not say, and that absence is
   * meaningful: a claim from a machine with no name cannot take a name over,
   * because there would be no way to tell a second Mac from the same one
   * reconnecting and nothing to put in "alpha moved to ___".
   *
   * NOT A CREDENTIAL, and it does not need to be. The assertion above already
   * proved this handle, and a key that can prove @drej can park on any door
   * name of @drej's — so naming which of @drej's Macs is holding it adds no
   * reach to anybody who did not already have all of it.
   */
  deviceId?: string
  as?: string
  /** Minted for a sandbox's session, by its device id: its line is refused while another machine holds the name. */
  sandbox?: string
  expiresAt: number
}

/** A device id is a key thumbprint; a machine name is what a person typed. */
const DEVICE_ID = /^[a-z0-9_-]{1,128}$/i
const MACHINE_NAME_MAX = 64

export function createRelayHttp(deps: {
  identity?: IdentityService
  /**
   * WHO IS SIGNED IN ON THIS REQUEST, as an account username — or null.
   *
   * THE SECOND MAC COULD NOT SERVE AT ALL WITHOUT THIS (V3-18). A door proves
   * its handle with the v1 registry key, which is a file each machine mints
   * for itself; the second Mac of one account therefore enrols a DIFFERENT key
   * under the same credential id, is answered `credential_exists`, and never
   * reaches the relay. "Two Macs of one account and one team slug" was
   * unreachable one layer above the hub that was blamed for it.
   *
   * A v2 session is the same claim, made better: the door name is
   * `@<username>/<team>` and a username is exactly what a session proves. It
   * is also narrower than the key it stands in for — scoped, revocable and
   * expiring, where the key is a file on disk with no lock. And the two
   * namespaces cannot disagree: `/v2/accounts` refuses a name a v1 credential
   * holds (409 legacy), and the migration route is the one way to cross.
   *
   * Strictly additive. The assertion path below is untouched, so every door
   * serving today goes on doing exactly what it does.
   */
  accountOf?: (request: IncomingMessage) => string | null
  /**
   * THE SESSION ON THIS REQUEST, WHOLE: the account, the device it is on, and
   * whether that device is a sandbox (v2-sandbox.ts). Asked before
   * `accountOf`, and when it answers, the claiming machine is THIS device and
   * nothing a body says — a session of one Mac must not file a ticket in
   * another's name and then supersede it (review H1, 2026-11-29).
   */
  sessionOf?: (request: IncomingMessage) => { username: string; deviceId: string; sandbox: boolean } | null
  /** Does the directory say a desktop OTHER than `deviceId` holds this team? A sandbox never takes one. */
  doorHeldElsewhere?: (handle: string, team: string, deviceId: string) => boolean
  now?: () => number
  log?: (message: string) => void
  /** How often a door is pinged on its downlink. */
  pulseMs?: number
  /** How long without a pong before the door is declared gone. */
  pulseDeadlineMs?: number
  /**
   * A call the door ANSWERED — name, method, path and the door's status; never
   * its bytes. Fired on the head frame, not at open: anyone can open a stream
   * to a served name, only the door decides whether it was a line.
   */
  onAnswer?: (name: string, method: string, path: string, status: number) => void
  /**
   * A DOOR CHANGED HANDS — one Mac of an account took a name from another
   * (V3-18). Fired only when the holder actually changed, never when a machine
   * reclaims its own name after a drop, so the account's feed records moves
   * and not reconnections.
   */
  onDoorMoved?: (move: { handle: string; team: string; deviceId: string; by: string }) => void
  /**
   * WHAT CALLS MAY MAKE THIS PROCESS HOLD, as on the canvas path (canvas-policy.ts), lowered by a test:
   * calls in flight at one door; bytes waiting for one door, those still arriving for it included; bytes
   * arriving for every door together; and the two clocks above.
   */
  callsPerDoor?: number
  doorQueueMax?: number
  bodyBudget?: number
  bodyDeadlineMs?: number
  headDeadlineMs?: number
}): RelayHttp {
  const now = deps.now ?? ((): number => Date.now())
  const log = deps.log ?? ((): void => undefined)
  const pulseMs = deps.pulseMs ?? HEARTBEAT_MS
  const pulseDeadlineMs = deps.pulseDeadlineMs ?? pulseMs * 3
  const hub = new RelayHub(log)
  const callsPerDoor = deps.callsPerDoor ?? EXCHANGES_PER_LINK
  const doorQueueMax = deps.doorQueueMax ?? LINE_QUEUE_MAX
  const bodyBudget = deps.bodyBudget ?? BODY_BUDGET
  const bodyDeadlineMs = deps.bodyDeadlineMs ?? CALL_BODY_DEADLINE_MS
  const headDeadlineMs = deps.headDeadlineMs ?? CALL_HEAD_DEADLINE_MS
  /** Calls in flight at each door, and the bytes of requests still arriving for each. */
  const calls = new Map<string, number>()
  const arriving = new Map<string, number>()
  let arrivingAll = 0
  const count = (at: Map<string, number>, name: string, by: number): void => {
    const now = (at.get(name) ?? 0) + by
    if (now > 0) at.set(name, now)
    else at.delete(name)
  }
  const tickets = new Map<string, Ticket>()
  /**
   * WHICH DOORS ARE REALLY THERE — the downlink each name is held by, and when
   * that name last PROVED both its halves by answering a ping on its uplink.
   * The rule and its scar tissue live in relay/src/link.ts, because the owner's
   * own canvas is held open the same way.
   */
  const live: LinkPulse = new LinkPulse({
    now,
    pulseMs,
    deadlineMs: pulseDeadlineMs,
    drop: (name, why) => dropDoor(name, why)
  })

  const dropDoor = (name: string, why: string): void => {
    const socket = live.socketOf(name)
    live.release(name)
    hub.closeDoor(name)
    // The downlink is ended too, so the door LEARNS: a response ending is the
    // one signal a client reliably observes, and it is what makes it redial.
    socket?.close()
    log(`relay: ${name} ${why}`)
  }

  const sweep = (): void => {
    const at = now()
    for (const [key, ticket] of tickets) if (ticket.expiresAt <= at) tickets.delete(key)
  }

  /**
   * A ticket, and why it exists at all.
   *
   * A door proves who it is ONCE, with the same assertion the directory already
   * takes, and the two long-lived streams then present the ticket instead. The
   * alternative — proving identity on a GET — would mean putting a credential
   * in a URL, which is the one place credentials reliably end up in logs.
   */
  const mintTicket = async (
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> => {
    if (!deps.identity) {
      json(response, 503, { error: 'identity_unavailable' })
      return
    }
    const body = await readJsonBody(request, 16 * 1024)
    if (!body.ok) {
      json(response, 400, { error: 'malformed' })
      return
    }
    const input = body.value as { assertion?: unknown; name?: unknown; as?: unknown; deviceId?: unknown }
    const name = typeof input.name === 'string' ? input.name : ''
    const parsed = NAME.exec(name)
    if (!parsed) {
      json(response, 400, { error: 'bad_name' })
      return
    }
    // Signed in as the handle this name belongs to → nothing more to prove.
    // Asked BEFORE the challenge, so a Mac holding a session never starts a
    // ceremony it does not need.
    const session = deps.sessionOf?.(request) ?? null
    if (session !== null && session.username === parsed[1]) {
      grantForSession(response, name, parsed[1], parsed[2], input, session)
      return
    }
    if (deps.accountOf?.(request) === parsed[1]) {
      grant(response, name, parsed[1], parsed[2], input)
      return
    }
    // No assertion → a challenge, which is the same ladder every other gated
    // route here climbs. A separate challenge endpoint would be a second way
    // to start a ceremony, and two ways is how one of them drifts.
    if (input.assertion === undefined) {
      json(response, 401, { error: 'unidentified', challenge: deps.identity.challenge() })
      return
    }
    const asserted = deps.identity.assert(input.assertion as never, 'download')
    if (!asserted.ok) {
      json(response, 401, { error: 'unidentified' })
      return
    }
    // The handle comes from the ASSERTION. A door naming its own owner would
    // let anyone park on someone else's name and take their callers offline,
    // since the hub refuses a second claim on a name already held.
    if (asserted.sub !== parsed[1]) {
      json(response, 403, { error: 'not_yours' })
      return
    }
    grant(response, name, parsed[1], parsed[2], input)
  }

  /**
   * Is `name` held by a machine other than `deviceId` — on the hub now, or by
   * the directory while that machine is away? What a sandbox may never take.
   */
  const heldByAnother = (name: string, handle: string, team: string, deviceId: string): boolean =>
    (hub.has(name) && hub.holderOf(name) !== deviceId) || deps.doorHeldElsewhere?.(handle, team, deviceId) === true

  /**
   * A SESSION'S TICKET NAMES THE SESSION'S DEVICE. A body that names another
   * is refused rather than corrected, since it is a caller saying something
   * untrue; one that names none keeps today's nameless claim, which can take
   * nothing over. A SANDBOX gets no ticket for a name another machine holds.
   */
  const grantForSession = (
    response: ServerResponse,
    name: string,
    handle: string,
    team: string,
    input: { as?: unknown; deviceId?: unknown },
    session: { deviceId: string; sandbox: boolean }
  ): void => {
    const deviceId = session.deviceId.toLowerCase()
    const offered = typeof input.deviceId === 'string' ? input.deviceId.toLowerCase() : undefined
    if (offered !== undefined && offered !== deviceId) {
      json(response, 403, { error: 'not_this_device' })
      return
    }
    if (session.sandbox && heldByAnother(name, handle, team, deviceId)) {
      json(response, 403, { error: 'sandbox_device' })
      return
    }
    grant(response, name, handle, team, { as: input.as, ...(offered === undefined ? {} : { deviceId }) }, session.sandbox ? deviceId : undefined)
  }

  /** Mint and answer. Both proofs above end here, and they end identically. */
  const grant = (
    response: ServerResponse,
    name: string,
    handle: string,
    team: string,
    input: { as?: unknown; deviceId?: unknown },
    sandbox?: string
  ): void => {
    sweep()
    const ticket = randomBytes(32).toString('base64url')
    // A machine that describes itself badly is recorded as not having said —
    // it loses the ability to take a name over and keeps everything else,
    // which is a smaller consequence than refusing a door over a label.
    const as = typeof input.as === 'string' ? input.as.trim().slice(0, MACHINE_NAME_MAX) : ''
    const deviceId = typeof input.deviceId === 'string' ? input.deviceId : ''
    const named = as.length > 0 && DEVICE_ID.test(deviceId)
    tickets.set(ticket, {
      name,
      handle,
      team,
      ...(named ? { as, deviceId: deviceId.toLowerCase() } : {}),
      ...(sandbox === undefined ? {} : { sandbox }),
      expiresAt: now() + TICKET_TTL_MS
    })
    json(response, 200, { ticket, name, expiresIn: TICKET_TTL_MS })
  }

  /** Look a ticket up in constant time, so it cannot be probed byte by byte. */
  const redeem = (offered: string | null): Ticket | null => {
    if (!offered) return null
    sweep()
    let found: Ticket | null = null
    for (const [key, ticket] of tickets) {
      const a = Buffer.from(key)
      const b = Buffer.from(offered)
      if (a.length === b.length && timingSafeEqual(a, b)) found = ticket
    }
    return found
  }

  /** THE DOOR'S DOWNLINK — held open for the life of the door. */
  const doorDownlink = (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL
  ): void => {
    const ticket = redeem(url.searchParams.get('ticket'))
    if (!ticket) {
      json(response, 401, { error: 'no_ticket' })
      return
    }
    // Asked again at the line, before the head: the name may have been taken since the ticket.
    if (ticket.sandbox !== undefined && heldByAnother(ticket.name, ticket.handle, ticket.team, ticket.sandbox)) {
      json(response, 403, { error: 'sandbox_device' })
      return
    }
    const write = openNdjson(response)
    const socket: HubSocket = {
      send: write,
      close: () => {
        if (!response.writableEnded) response.end()
      },
      // What this process holds for the door and the door has not read yet.
      queued: () => response.writableLength
    }
    /**
     * MAY THIS CLAIM REPLACE THE ONE HOLDING THE NAME? (V3-18)
     *
     * Decided here rather than in the hub, because this is where identity is
     * known and the hub must stay a thing that carries frames. Two conditions,
     * and both are about being able to tell one machine from another:
     *
     *   the name is held at all — otherwise there is nothing to replace;
     *   THIS claim named itself. A ticket already proves the handle, so every
     *     claim on `@drej/alpha` is @drej's; what a nameless claim cannot prove
     *     is WHICH of @drej's Macs it is, and without that "reconnecting" and
     *     "a second machine" are the same request. Refusing it keeps today's
     *     behaviour for every door that has not been taught to say.
     *
     * A machine reclaiming its own name is silent (`by: null`): its wifi came
     * back, and nothing moved.
     */
    const heldBy = hub.holderOf(ticket.name)
    const claiming = hub.has(ticket.name)
    const moving = claiming && ticket.as !== undefined && heldBy !== ticket.deviceId
    /**
     * THE OLD LINE IS LET GO BEFORE THE NEW ONE IS TAKEN.
     *
     * Superseding closes the replaced downlink, and that downlink's own close
     * handler releases whatever `live` says holds this name — which, until
     * this line runs, is still the machine being replaced. Releasing first
     * makes its `holds()` guard answer false, so the door we are about to open
     * cannot be torn down by the teardown of the one it replaced.
     */
    if (claiming && ticket.as !== undefined) live.release(ticket.name)
    const opened = hub.openDoor(ticket.name, socket, {
      ...(ticket.deviceId === undefined ? {} : { holder: ticket.deviceId }),
      ...(claiming && ticket.as !== undefined ? { supersede: { by: moving ? ticket.as : null } } : {})
    })
    if (!opened.ok) {
      // A name already held. Said plainly in the stream rather than as a status,
      // because the head is already out.
      write(encodeFrame({ t: 'abort', id: 'x', reason: opened.reason }))
      response.end()
      return
    }
    if (moving && ticket.deviceId !== undefined && ticket.as !== undefined) {
      log(`relay: ${ticket.name} moved to ${ticket.as}`)
      deps.onDoorMoved?.({
        handle: ticket.handle,
        team: ticket.team,
        deviceId: ticket.deviceId,
        by: ticket.as
      })
    }
    // The door has until the first deadline to answer its first ping; a door
    // that never opens an uplink at all is dropped by the same rule.
    live.hold(ticket.name, socket)
    // THE RESPONSE, not the request. A GET's request stream completes the
    // moment its (empty) body has arrived, so listening there would drop the
    // door immediately — see the same trap, and the same fix, in `call`.
    response.on('close', () => {
      if (live.holds(ticket.name, socket)) {
        live.release(ticket.name)
        hub.closeDoor(ticket.name)
      }
    })
    void request
  }

  /**
   * THE DOOR'S UPLINK — one long chunked POST carrying frames as they happen.
   *
   * Read line by line and never accumulated: a door streaming a terminal for an
   * hour must not grow this process by an hour of output.
   */
  const doorUplink = (request: IncomingMessage, response: ServerResponse, url: URL): void => {
    const ticket = redeem(url.searchParams.get('ticket'))
    if (!ticket || live.socketOf(ticket.name) === undefined) {
      json(response, 401, { error: 'no_ticket' })
      return
    }
    const name = ticket.name
    /** The downlink this uplink belongs to, so ending one ends the pair. */
    const socket = live.socketOf(name)
    readFrameLines(request, (line) => {
      // The pong is for the relay, not for any caller.
      if (line.startsWith('{"t":"pong"')) live.beat(name)
      else hub.fromDoor(name, line)
    })
    /**
     * NO UPLINK MEANS NOT SERVING, and the door must stop being listed as
     * though it were.
     *
     * The downlink is what claims the name, so a door whose uplink died kept
     * the claim while being unable to answer a single call. It received every
     * request and replied to none; the directory said "live"; a caller was
     * told the address was unreachable. Ending the uplink now ends the door,
     * which is the only version of this that is true.
     */
    const gone = (): void => {
      if (live.socketOf(name) === socket) dropDoor(name, 'lost its uplink')
    }
    // NOT request.on('close'). THE SAME TRAP AS THE CALLER SIDE, and it bit
    // twice: on a streaming request that event does not mean "the client went
    // away", and here it fired immediately — so a door that had just connected
    // was un-registered on the spot and reported offline while it sat holding
    // a perfectly good line.
    //
    // The two honest signals: the body ENDED (the door stopped sending), or
    // the RESPONSE closed before we wrote it (the connection died under us).
    request.on('end', () => {
      gone()
      if (!response.writableEnded) json(response, 200, { ok: true })
    })
    request.on('error', gone)
    response.on('close', () => {
      if (!response.writableEnded) gone()
    })
  }

  /**
   * A CALLER'S EXCHANGE — one HTTP request, start to finish.
   *
   * The request body is the sealed request body; the response is the frames
   * coming back. Hanging up is aborting the request, which is what a closed
   * card, a lost network and a killed app all look like from here.
   */
  const call = (
    request: IncomingMessage,
    response: ServerResponse,
    name: string,
    url: URL
  ): void => {
    const op = readOp(request.headers['x-relay-op'])
    if (!op) {
      json(response, 400, { error: 'malformed' })
      return
    }
    void url
    const asked = String(request.headers['x-relay-op']).length
    let chunks: Buffer[] = []
    let size = 0
    let refusal: { code: number; error: string } | null = null
    /** This call's share of what is arriving, given back when it has, or when it is refused. */
    let counted = 0
    const release = (): void => {
      count(arriving, name, -counted)
      arrivingAll -= counted
      counted = 0
      chunks = []
    }
    /** Would so many bytes more, for this door, be more than may wait for it? */
    const full = (more: number): boolean =>
      (live.socketOf(name)?.queued?.() ?? 0) + (arriving.get(name) ?? 0) + asked + more > doorQueueMax || arrivingAll + more > bodyBudget
    const late = setTimeout(() => {
      release()
      if (response.headersSent) return void request.destroy()
      response.once('finish', () => request.destroy())
      json(response, 408, { error: 'timed_out' }, { connection: 'close' })
    }, bodyDeadlineMs)
    late.unref?.()
    // A door nobody is serving answers like a name that never existed, so
    // the relay cannot be used to find out who is online.
    if (!hub.has(name)) json(response, 404, { error: 'not_found' })
    request.on('data', (chunk: Buffer) => {
      if (refusal !== null || response.headersSent) return
      size += chunk.byteLength
      if (size > MAX_BODY) refusal = { code: 413, error: 'too_large' }
      else if (full(chunk.byteLength)) refusal = { code: 503, error: 'busy' }
      if (refusal !== null) return release()
      count(arriving, name, chunk.byteLength)
      arrivingAll += chunk.byteLength
      counted += chunk.byteLength
      chunks.push(chunk)
    })
    request.on('close', () => {
      clearTimeout(late)
      release()
    })
    request.on('end', () => {
      clearTimeout(late)
      // Answered already, or its caller left as it arrived: nothing would ever settle it.
      if (response.headersSent || response.destroyed) return release()
      const body = Buffer.concat(chunks).toString('utf8')
      release()
      if (refusal === null && full(size)) refusal = { code: 503, error: 'busy' }
      if (refusal === null && (calls.get(name) ?? 0) >= callsPerDoor) refusal = { code: 503, error: 'too_many_exchanges' }
      if (refusal !== null) return json(response, refusal.code, { error: refusal.error })
      let write: ((line: string) => void) | null = null
      const finish = (): void => {
        if (!response.writableEnded) response.end()
      }
      const socket: HubSocket = {
        send: (line) => {
          write?.(line)
          // An exchange that is over closes its HTTP request too. Without this
          // a finished call would hold a connection open on both machines for
          // as long as the caller stayed running.
          const frame = decodeFrame(line)
          if (frame?.t === 'head') {
            clearTimeout(unanswered)
            deps.onAnswer?.(name, op.method, op.path, frame.status)
          }
          if (frame && (frame.t === 'end' || frame.t === 'abort')) finish()
        },
        close: finish
      }
      const opened = hub.openStream(name, socket, op, op.id)
      if (!opened.ok) {
        // The door went while the request was arriving.
        json(response, 404, { error: 'not_found' })
        return
      }
      count(calls, name, 1)
      write = openNdjson(response)
      const unanswered = setTimeout(() => {
        log(`relay: ${name} ${opened.id} was never answered`)
        write?.(encodeFrame({ t: 'abort', id: op.id, reason: 'timed-out' }))
        hub.closeCaller(opened.id)
        finish()
      }, headDeadlineMs)
      unanswered.unref?.()
      log(`relay: ${name} ← ${op.method} ${op.path} as ${opened.id}${body.length > 0 ? ' +body' : ''}`)
      // The hub told the door about this exchange the moment it opened; the
      // body follows as its own frame, exactly as the frame protocol says. An empty
      // one is said too, as on the canvas path: a door waits for a POST's `done`.
      //
      // Addressed with the CALLER'S label, which is the only id a caller is
      // ever allowed to speak about; the hub rewrites it on the way to the door.
      hub.fromCaller(op.id, socket, encodeFrame({ t: 'body', id: op.id, data: body, done: true }))
      /**
       * THE CALLER HUNG UP — and the only honest signal for it.
       *
       * `request.on('close')` fires when the request BODY is complete, which
       * for every exchange here is immediately. Listening there tore down each
       * stream the instant it opened, and the door answered perfectly into
       * nothing. The response closing while we still had more to write is the
       * real thing: a closed card, a dropped network, a killed app.
       */
      response.on('close', () => {
        clearTimeout(unanswered)
        count(calls, name, -1)
        if (!response.writableEnded) hub.closeCaller(opened.id)
      })
    })
  }

  return {
    hub,
    hangUpHandle: (handle) => {
      for (const [key, ticket] of tickets) if (ticket.handle === handle) tickets.delete(key)
      for (const name of hub.namesUnder(`@${handle}/`)) dropDoor(name, 'account deleted')
    },
    stats: () => ({ ...hub.stats(), tickets: tickets.size }),
    handle(request, response, parts, url) {
      if (parts[0] !== 'v1' || parts[1] !== 'relay') return false
      const method = request.method ?? 'GET'
      if (method === 'POST' && parts.length === 3 && parts[2] === 'ticket') {
        void mintTicket(request, response)
        return true
      }
      if (method === 'GET' && parts.length === 3 && parts[2] === 'door') {
        doorDownlink(request, response, url)
        return true
      }
      if (method === 'POST' && parts.length === 3 && parts[2] === 'uplink') {
        doorUplink(request, response, url)
        return true
      }
      if (method === 'POST' && parts.length === 5 && parts[2] === 'call') {
        const name = `${decodeURIComponent(parts[3])}/${decodeURIComponent(parts[4])}`
        if (!NAME.test(name)) {
          json(response, 400, { error: 'bad_name' })
          return true
        }
        call(request, response, name, url)
        return true
      }
      json(response, 404, { error: 'not_found' })
      return true
    }
  }
}

/**
 * The caller's method, path and sealed headers, carried in one header.
 *
 * A header rather than a first body line because the request body IS the
 * sealed payload, and giving it a second job would mean the transport had to
 * parse something it is supposed to move blindly.
 */
function readOp(
  raw: string | string[] | undefined
): { id: string; method: string; path: string; headers: Record<string, string> } | null {
  if (typeof raw !== 'string' || raw.length > 8192) return null
  try {
    const decoded: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    // Reuse the wire's own validation rather than a second, looser copy of it.
    // `id` is the CALLER'S OWN label, and it is validated here like any other
    // field a stranger chose: the hub answers under it, and it never reaches
    // the door, which sees only an id the hub assigned.
    const frame = decodeFrame(JSON.stringify({ ...(decoded as Record<string, unknown>), t: 'open' }))
    if (!frame || frame.t !== 'open') return null
    return { id: frame.id, method: frame.method, path: frame.path, headers: frame.headers }
  } catch {
    return null
  }
}
