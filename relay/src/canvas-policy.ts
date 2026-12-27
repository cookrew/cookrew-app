import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import {
  RELAY_MACHINE_HEADER,
  RELAY_ROUTE_HEADER,
  RELAY_SESSION_HEADER,
  relayPathFromHeaders
} from '../../src/shared/machine-relay'
import { GUEST_PROOF_HEADER } from '../../src/shared/room-guest-routes'
import { sameOrigin } from './answer'

/**
 * THE CANVAS RELAY'S WIRE RULES: what a line is called, how much it may carry,
 * which headers cross in each direction and which requests are refused before
 * anyone is asked who they are. Pure, and kept apart from the relay itself
 * (canvas.ts) so each stays a size a person can read; canvas.ts re-exports
 * every name here.
 */

/** A canvas token's audience, and half of a canvas line's name: a uuid. */
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
/** Is this the shape of a device id (lowercase uuid)? */
export const isCanvasDeviceId = (value: string): boolean => DEVICE.test(value)

/** Did this uplink ask for receipts (`?acks=1`)? A desktop that did not is never sent one. */
export const wantsReceipts = (request: IncomingMessage): boolean =>
  new URL(request.url ?? '/', 'http://relay.invalid').searchParams.get('acks') === '1'

/** `@user/desktop/<deviceId>` — one desktop's canvas, in the hub's namespace. */
export const canvasName = (username: string, deviceId: string): string =>
  `@${username}/desktop/${deviceId}`

/**
 * The second namespace, spelled out. Three segments, and the third is a device
 * id — which is what keeps a canvas name from ever colliding with a door's
 * `@handle/team`, whatever either is called.
 */
export function isCanvasName(name: string): boolean {
  const found = /^@([^/]+)\/desktop\/([^/]+)$/.exec(name)
  return found !== null && HANDLE.test(found[1]) && DEVICE.test(found[2])
}

/**
 * A whole request body, bounded. Four megabytes is a generous attachment and
 * far below anything that hurts a shared process.
 */
export const CANVAS_BODY_MAX = 4 * 1024 * 1024
/**
 * How much RAW body travels in one `body` frame.
 *
 * A frame is capped at a megabyte by the wire, and base64 costs a third — so
 * 384 KB of bytes encodes to 512 KB of frame with room to spare. A body larger
 * than one frame is simply several, the last one carrying `done`.
 */
export const CANVAS_CHUNK = 384 * 1024

/**
 * WHAT ONE ACCOUNT MAY MAKE THIS PROCESS HOLD.
 *
 * Anyone can claim a username, so "a registered stranger" is the threat model
 * here, not an accident. Without these a single account could open lines and
 * exchanges without limit and make the registry buffer four megabytes for each
 * — the doors would go down with the canvases, since they share a process.
 *
 * The arithmetic is the point: 8 lines × 64 exchanges × 4 MB is 2 GB per
 * account, which is why the LAST of these is a budget across the whole relay
 * rather than another per-account number. A cap that multiplies is not a cap.
 */
/**
 * Exchanges one desktop's line carries at once: as many as the machine's own
 * bridge takes (main/canvas-bridge.ts · BRIDGE_MAX_OPEN, pinned equal in the
 * tests). It was 16, and a console entering a machine asks ~20 things at once:
 * measured 2026-11-11, a burst of 20 reads at Solis-Core got 4 refusals while
 * the machine answered each in ~6 ms, and the console waits a second before
 * asking a refused read again (relay-full.ts). What an exchange makes this
 * process hold is a stream id and a timer; a body is bounded relay-wide by
 * BODY_BUDGET while it arrives and by LINE_QUEUE_MAX once it waits on the line,
 * so the cap per line is not the memory bound.
 */
export const EXCHANGES_PER_LINK = 64
/** Lines one account may hold: one per desktop, and nobody has eight Macs. */
export const LINKS_PER_ACCOUNT = 8
/**
 * Uplinks one line may have at once. A desktop opens exactly one, when its line is confirmed
 * (src/main/canvas-link.ts · openUplink), and each may hold an unfinished frame of a megabyte here.
 */
export const UPLINKS_PER_LINE = 2
/** How long an exchange may wait for its first head frame before it is given up on. */
export const HEAD_DEADLINE_MS = 30_000
/**
 * How long a headed exchange may go silent. Generous because the line is an
 * SSE stream that is quiet while an agent thinks — its own keepalive is a
 * chunk, and every chunk resets this.
 */
export const IDLE_DEADLINE_MS = 120_000
/**
 * Bytes of one sealed answer that may wait here for its reader, past which it is given up. A sealed
 * session ends itself once 32 MB of it stand unacknowledged (seal2/spec.ts · HARD_LIMIT, and
 * canvas-seal-terminus.ts · SEAL_OUTBOX_HARD), and what waits here is not acknowledged: twice that,
 * so a reader that is only slow never meets this.
 */
export const SEALED_ANSWER_MAX = 64 * 1024 * 1024
/**
 * The same for every sealed answer of ONE line together: the 32 sessions a machine holds at most
 * (canvas-seal-terminus.ts · SEAL_MAX_SESSIONS), each at the 8 MB where its writers wait
 * (SEAL_OUTBOX_HIGH, seal2/spec.ts · HIGH_WATER). The answer that would pass it is given up. It
 * is a line's bound only: an account may hold LINKS_PER_ACCOUNT of them, and accounts are not summed.
 */
export const SEALED_LINE_MAX = 256 * 1024 * 1024
/**
 * How often, at most, an uplink that asked is told how much of it has arrived
 * (`got`, relay-frame.ts). Coalesced rather than per read: a fast line would
 * otherwise get a receipt for every TCP segment. 40 ms keeps a slow line's
 * picture fresh and a fast line's downlink quiet (~25 small frames a second).
 */
export const RECEIPT_EVERY_MS = 40
/** Request bodies being buffered across the WHOLE relay at once. */
export const BODY_BUDGET = 64 * 1024 * 1024
/**
 * How long a request may take to arrive: CANVAS_BODY_MAX on a line of 35 KB/s. As long as the machine
 * gives a sealed one (canvas-seal-terminus.ts · SEAL_BODY_MS), and the servers have no deadline of
 * their own, because a line is held for hours.
 */
export const BODY_DEADLINE_MS = 120_000
/**
 * Bytes waiting on one line for its Mac to read them, past which a request
 * is refused (`busy`), its own body counted. BODY_BUDGET counts a body only until it is
 * framed; after that it waits in the line's own socket until the Mac reads it,
 * and a Mac that stopped reading would otherwise have every body sent to it
 * held here. Once the exchange cap was the only bound on that, and at 64 it is
 * not (review, latency 0.6.1). Four of the largest bodies; a read, whose path
 * and headers wait there as well, is refused only once that much already does.
 */
export const LINE_QUEUE_MAX = 16 * 1024 * 1024
/**
 * How often a gate that can say so (gate.ts · stillValid) is asked about every
 * line held and every exchange carried. A revocation reaches a held line at
 * most this long after the relay learns of it (registry.pollSeconds).
 */
export const RECHECK_EVERY_MS = 15_000
/**
 * How often one line may ask to renew its pass in place (canvas.ts · renewal),
 * whatever came of the last ask. A pass lasts ten minutes; a desktop renews a
 * few minutes before the end, and a refused one asks again after this.
 */
export const RENEW_EVERY_MS = 30_000
/** A renewal's body is one small JSON object with one pass in it (pass.ts · PASS_MAX_BYTES is 8 KiB). */
export const RENEWAL_BODY_MAX = 16 * 1024
/** How long a renewal's body may take to arrive. */
export const RENEWAL_BODY_DEADLINE_MS = 10_000

/** The first segment of a machine's sealed session (main/canvas-seal-terminus.ts). */
const SEALED_ROOT = '~seal'
/**
 * Is this route the machine's SEALED session — what a relay that may not read
 * its traffic carries? `route` has already passed isRelayedRoute
 * (shared/machine-relay.ts), so its first segment is all that is asked.
 */
export const isSealedRoute = (route: string): boolean => route.split('?')[0].split('/')[0] === SEALED_ROOT
/**
 * The word a machine that is sealed-only refuses a plain request with
 * (main/seal-marks.ts · SEALED_ONLY_ERROR): the console already answers it by
 * sealing and asking again (renderer path/seal-plane.ts · refusedInTheClear),
 * so a relay that carries sealed sessions only says the same.
 */
export const SEALED_ONLY = 'sealed-only'

/**
 * THE REQUEST HEADERS THAT CROSS. An allow-list, because the opposite is a
 * list of everything a browser might ever invent — and `authorization`,
 * `x-forwarded-for` and the reader's IP are all things the desktop has no
 * business learning from a relay.
 */
const REQUEST_HEADERS = new Set([
  'content-type',
  'accept',
  'accept-encoding',
  'last-event-id',
  'authorization',
  'if-none-match',
  'range',
  'if-range'
])

/**
 * `accept-encoding` CROSSES, and it was the largest thing this path got wrong.
 *
 * The desktop compresses what it can (http-compress.ts: the 2 MB bundle is
 * 434 KB as brotli, a 653 KB workspace 228 KB) — but only when the request
 * says the reader can decode it. Stripped here, the request said nothing,
 * the desktop answered identity, and every relayed byte crossed uncompressed
 * and then base64 (+33%) in the frames: a remote open carried ~4 MB where the
 * LAN carried 1.2 MB. The header names the READER's decoders, which is the
 * reader's business to state and nobody's to learn; `content-encoding` was
 * already coming back, since it is not hop-by-hop. `if-none-match` crosses
 * for the same reason: a validator the reader holds. (Perf lane L7.)
 *
 * `range` AND `if-range` CROSS so that a file can be asked for in pieces, and
 * taken up where it was cut (main/artifact-serve.ts).
 */

/**
 * `authorization` CROSSES UNREAD. It is the caller's own credential at that
 * machine (a pairing token, a machine key: mobile-http.presentedToken), and
 * the relay has no use for it: the account session travels in its own header
 * (shared/machine-relay.ts), which is read here and never forwarded.
 */

/** A page was once served under a relay prefix and told so in this header. Nothing is now; a caller's copy is dropped. */
const STALE_BASE_HEADER = 'x-cookrew-base'
/** The bridge's own mark on a relayed request (main/canvas-bridge.ts): never a caller's to write. */
const BRIDGE_MARKER = 'x-cookrew-relay'

/**
 * WHO IS ASKING, told to the desktop — reach v2.1.
 *
 * The Mac has to be able to name the devices it is serving: its admitted list,
 * its log, the sentence a person reads about a phone that is on their canvas
 * right now. It used to learn that from the admission ceremony — a canvas
 * token plus `?device=&name=` on the query — and that whole ceremony is gone
 * (one credential, one URL). Nothing else in a relayed request says who the
 * reader is, because the session that admitted them is never forwarded.
 *
 * So the registry states it, on every forwarded exchange, FROM THE SESSION it
 * just verified and from nothing the client sent. A client-supplied copy is
 * REMOVED first: a caller who could write
 * these could sit at somebody's Mac under any name they liked, and the Mac
 * would have no way to tell.
 *
 * The value is the caller's v2 device id; the name header is the device's
 * name, made header-safe. Both are absent from a request the registry did not
 * write them on, which is the desktop's signal that it is not being relayed.
 */
export const CANVAS_DEVICE_HEADER = 'x-cookrew-device'
export const CANVAS_DEVICE_NAME_HEADER = 'x-cookrew-device-name'
/** The same ceiling the account store puts on a device name, so nothing is cut that was not already. */
export const DEVICE_NAME_MAX = 64

/**
 * A device name a header can actually carry.
 *
 * A person names their phone in their own alphabet — "Dréj's iPhone", an
 * emoji, a tab pasted in by accident — and node throws `ERR_INVALID_CHAR` on a
 * header value outside Latin-1, which would turn a fond name into a relay that
 * refuses every request from that phone. So the name is reduced to printable
 * ASCII, runs of blanks collapse, and it is cut to the store's own limit.
 * What survives is a label, not an identity: the id beside it is the identity.
 */
export function headerSafeName(name: string): string {
  return [...name]
    .map((ch) => (ch >= ' ' && ch <= '~' ? ch : ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DEVICE_NAME_MAX)
}

/**
 * The caller's identity as headers, or nothing it could not vouch for. An
 * empty name is left OFF rather than sent empty — a header with no value in it
 * is a fact the desktop would have to un-learn.
 */
export function callerDeviceHeaders(device: { id: string; name: string }): Record<string, string> {
  const id = headerSafeName(device.id)
  if (id === '') return {}
  const name = headerSafeName(device.name)
  return { [CANVAS_DEVICE_HEADER]: id, ...(name === '' ? {} : { [CANVAS_DEVICE_NAME_HEADER]: name }) }
}

/** A header value larger than this is not a header, it is a payload. */
const HEADER_MAX = 8 * 1024

/** The request headers a relayed exchange may carry, lowercased. */
/**
 * A GUEST AT A SANDBOX (S6), told to the machine: the guest's username, on
 * every exchange the gate admitted as a guest's (gate.ts · guestRoom), and on
 * no other. Written by the relay from what the gate said, and a caller's own
 * copy is REMOVED on every relayed request, the owner's included, so the
 * header only ever says what was checked.
 *
 * A HINT, NOT THE AUTHORITY. The sandbox still asks a guest for the guest pass
 * as its bearer, bound to the guest's key, and admits on that alone; this
 * header lets it tell at a glance that a request came in as a guest's, and
 * whose, so it never treats one as its owner's. Its absence says "not a guest";
 * it never says "the owner".
 */
export const GUEST_HEADER = 'x-cookrew-guest'
/**
 * ROOMS ONE GUEST ACCOUNT MAY HOLD OPEN AT ONCE: other people's sandboxes it
 * has exchanges in flight to. A stranger can be invited anywhere, so what a
 * guest makes this process hold is bounded by the guest, not by the hosts.
 */
export const GUEST_ROOMS_PER_ACCOUNT = 4
/** Exchanges one guest may hold on one room, so a guest cannot fill its owner's line (EXCHANGES_PER_LINK). */
export const GUEST_EXCHANGES_PER_ROOM = 16
/**
 * THE ONLY ROUTES A GUEST'S EXCHANGE MAY CARRY (src/shared/room-guest-routes.ts,
 * Room UX v5; owner 2026-12-01), each by its one method: the room's chat
 * (`api/room`, its messages, stream and diff), the cards list, a browser card's
 * picture (`…/:id/thumb`), a note read (GET `…/:id/note`), written (POST
 * `…/:id/note`) or made (POST `api/room/cards`), and one action on a browser
 * card (POST `…/:id/browse`). The relay passes these by shape only: whether
 * this member may operate that browser (its creator, or granted) is the
 * sandbox's to decide on every call, and the owner's grant route
 * (`…/:id/grants`) is not on the list. Everything else of the machine — every
 * terminal and LIVE route, files, settings, secrets, the sealed session
 * (`~seal/…`) — is the owner's, and a guest asking for it is told it is not
 * there (404) before the machine is asked. The guest pass the machine checks
 * is what authenticates a guest; this list is what keeps a guest off the rest.
 * The sandbox's door holds a guest to the same table.
 *
 * `route` is the machine's path without its leading slash, query included.
 */
export { isGuestRoute } from '../../src/shared/room-guest-routes'

export function allowedRequestHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== 'string' || value.length > HEADER_MAX) continue
    const name = key.toLowerCase()
    // NO COOKIE CROSSES, whoever set it, and never the account session.
    if (name === 'cookie' || name === RELAY_SESSION_HEADER) continue
    // OURS TO WRITE, NEVER THEIRS: who is asking is stated below from the
    // session, and the other two describe a relay the caller is not.
    if (name === STALE_BASE_HEADER || name === BRIDGE_MARKER || name === CANVAS_DEVICE_HEADER || name === CANVAS_DEVICE_NAME_HEADER || name === GUEST_HEADER) {
      continue
    }
    // OURS TO READ: the one address's machine and route are the relay's
    // question, already answered by the path the machine is asked at.
    if (name === RELAY_MACHINE_HEADER || name === RELAY_ROUTE_HEADER) continue
    if (REQUEST_HEADERS.has(name)) out[name] = value
    // The app's own headers pass; the proxy's own never do, because they
    // describe the reader's network rather than the reader's request.
    else if (name.startsWith('x-') && !name.startsWith('x-forwarded-') && name !== 'x-real-ip') {
      out[name] = value
    }
  }
  return out
}

/**
 * AN ANSWER THAT IS A PAGE. A machine's API answers data, pictures and
 * streams; a document a browser would render and run is never one of them, so
 * it is refused whole rather than passed on under a sandbox and hoped for.
 */
const PAGE_TYPES = new Set(['text/html', 'text/xml', 'application/xml', 'text/xsl', 'multipart/x-mixed-replace'])
/** A value that names several types is judged by each: a browser takes the last, a proxy may take the first. */
export const isPageType = (contentType: string): boolean =>
  contentType.split(',').some((one) => {
    const type = one.split(';')[0].trim().toLowerCase()
    return PAGE_TYPES.has(type) || type.endsWith('+xml')
  })

/**
 * THE ANSWER HEADERS THAT CROSS BACK. An allow-list, for the reason the
 * request's is one: the opposite is every header a machine might invent to get
 * a hold on the origin its answer is read from. So no Set-Cookie, no Location
 * or Refresh, no Service-Worker-Allowed, no Link, no policy and no CORS grant
 * of its own. What a reader needs is the type, the encoding and a validator.
 */
const ANSWER_HEADERS = new Set(['content-type', 'content-encoding', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'retry-after'])

/** What a header value may be made of here: printable ASCII and tabs. */
const HEADER_VALUE = /^[\t\x20-\x7e]*$/

/** Every relayed answer is sent under this: nothing in it may run, frame or be framed. */
export const RELAY_ANSWER_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'"

/** What a page of the console may send on the relay path, and how (answered to its preflight). */
/** x-cookrew-guest-proof: a Room's member on the console signs each request with its own key (shared/room-guest-client.ts). */
export const RELAY_CORS_HEADERS = `authorization, content-type, if-none-match, range, if-range, last-event-id, ${RELAY_SESSION_HEADER}, ${RELAY_MACHINE_HEADER}, ${RELAY_ROUTE_HEADER}, ${GUEST_PROOF_HEADER}`
export const RELAY_CORS_METHODS = 'GET, POST, PUT, DELETE'
/** Ten minutes: the ceiling OWASP names, so a changed allow-list is honoured soon (main/companion-cors.ts). */
export const RELAY_CORS_MAX_AGE = '600'

/**
 * Never shared, never kept, and different for each origin, each session and,
 * at the one address, each machine and route (every route shares one URL).
 */
export const RELAY_PRIVATE: Record<string, string> = {
  'cache-control': 'private, no-store',
  vary: `origin, authorization, ${RELAY_SESSION_HEADER}, ${RELAY_MACHINE_HEADER}, ${RELAY_ROUTE_HEADER}`
}

/**
 * The machine's answer, made safe to send from this origin: the few headers a
 * reader needs, then ours over them.
 */
export function relayAnswerHeaders(headers: Record<string, string>, cors: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase()
    // Only what a header can carry: printable ASCII and tabs. A line break or a
    // character past a byte makes writeHead throw, and a machine must not be
    // able to make this process throw.
    if (ANSWER_HEADERS.has(name) && typeof value === 'string' && value.length <= HEADER_MAX && HEADER_VALUE.test(value)) out[name] = value
  }
  return {
    // A type is always said: with nosniff, an answer without one is bytes and nothing else.
    'content-type': 'application/octet-stream',
    ...out,
    ...RELAY_PRIVATE,
    ...cors,
    'content-security-policy': RELAY_ANSWER_CSP,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'cross-origin',
    // An SSE stream must not be held by a proxy until it ends, which for a line is never.
    'x-accel-buffering': 'no'
  }
}

/** What the relay logs about canvases, and the only numbers it keeps. */
export interface CanvasRelayStats {
  /** Desktops holding a line right now. */
  links: number
  /** Exchanges in flight. */
  open: number
  opened: number
  closed: number
  bytesUp: number
  bytesDown: number
  /** Lines and exchanges ended because the pass they were let in on no longer stood. */
  cut: number
  /** Lines re-seated on a later pass without being dropped (canvas.ts · renewal). */
  renewed: number
}

/** decodeURIComponent that answers null rather than throwing on a bad escape. */
export const decodeSegment = (value: string): string | null => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/**
 * A REQUEST ANOTHER SITE CAUSED, WHICH IS NEVER THIS PERSON'S WISH.
 *
 * The downlink is state-changing in a way a `GET` usually is not: it CLAIMS A
 * NAME, and a claim someone else's page can cause is a name someone else's
 * page can squat — the real desktop then finds its own line taken. So the
 * browser's own account of where the request came from is what decides, and
 * only `same-origin` and `none` (a typed address or a bookmark) are this
 * person's.
 *
 * `sec-fetch-site` is absent on old browsers and on curl; there the Origin
 * check that the rest of /v2 uses is the fallback, so the posture never gets
 * weaker than the routes next door.
 */
export function crossSite(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== '') return site !== 'same-origin' && site !== 'none'
  return !sameOrigin(request)
}

/**
 * THE ONE ADDRESS, UNFOLDED: `/api/m` with the machine and the route in their
 * headers (shared/machine-relay.ts · relayAtOneAddress), read back into the
 * path the path form would have had, so `proxy` asks exactly the questions it
 * always asks of it. Null for anything that is not one clean pair: a header
 * missing or doubled, a route the path form refuses, a query on the address
 * itself, or a route that would climb out of its machine once parsed.
 */
export function oneAddress(request: IncomingMessage, url: URL): URL | null {
  if (url.search !== '') return null
  const machine = request.headers[RELAY_MACHINE_HEADER]
  const path = relayPathFromHeaders(machine, request.headers[RELAY_ROUTE_HEADER])
  if (path === null || typeof machine !== 'string') return null
  const target = new URL(path, url.origin)
  // Parsed the way the request line is parsed: whatever it tidied away must still leave it this machine's.
  return target.pathname.startsWith(`/api/m/${machine.toLowerCase()}/`) ? target : null
}
