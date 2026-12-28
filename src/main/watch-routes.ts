// THE WRIST'S ROUTES.
//
// A watch token is not a pairing token with a smaller name: it opens the list
// below and nothing else. What is on the list is what a card offers on a phone
// — read the cards, send words, answer a menu, stop a turn, see and tap a
// browser — and every write goes through the path the phone's write takes
// (the closed input vocabulary, the menu answerer, /input's submit primitive).
//
// mobile-api.ts asks watchRouteAllowed at its one gate, so an allowed route
// keeps every check that route already had, and a route not listed is a 401
// exactly as for no token at all.

import { createHash } from 'node:crypto'
import { isDeviceKey, type DeviceKey } from '../shared/seal2/handshake'
import type http from 'node:http'
import { sanitizeInput, sanitizePaste } from '../shared/cast-input'
import { closingMessage } from '../shared/trace-blocks'
import type { BoardSnapshot } from './board-index'
import type { BrowserInstance } from './browser-instance'
import { STILL_RUNNING, type StopAnswer } from './stop-turn'
import type { StreamService } from './stream-service'
import { machineCopy } from '../shared/machine-words'
import { readJson, respondJson } from './mobile-http'
import { sendTagged, validatorOf } from './http-compress'
import type { TerminalActivity } from '../shared/turn'
import type { LatestCheckpoint } from '../shared/turn-view-model'
import { crewRows, itemOf, itemsOfAgent, MAX_CREW, rowsOfWorkspace, watchCards, watchWorkspaces, type WatchCard, type WatchItem, type WatchWorkspace } from './watch-cards'
import { addressFromTrustedName, parseAddress } from '../shared/reach-names'
import { unmapIpv4 } from './tls-port-gate'
import { hostKey } from './host-gate'
import { claimSealer, type WatchPairing } from './watch-pairing'
import { SignedRequests } from './watch-signed'
import type { ViewerWho } from '../shared/remote-access'
import { createScreenLeases, type LeasedScreen } from './screen-lease'
import type { ViewportMetrics } from '../shared/cast-viewport'

/** A frame as wide as the widest watch at 2x; a phone's is not needed on a wrist. */
export const FRAME_WIDTH_DEFAULT = 416
const FRAME_WIDTH_MIN = 120
const FRAME_WIDTH_MAX = 640
/** The most one swipe scrolls, in screens. */
const SCROLL_SHARE_MAX = 3
/** Most of a note a wrist is sent. */
const NOTE_MAX = 8000
/** Words for a new agent, as a person says them. */
const NEW_AGENT_MAX = 4000

const ALLOWED: readonly (readonly [string, RegExp])[] = [
  ['GET', /^\/api\/watch\/(me|cards)$/],
  ['GET', /^\/api\/watch\/item\/[^/]+(\/frame)?$/],
  ['POST', /^\/api\/watch\/item\/[^/]+\/input$/],
  ['POST', /^\/api\/watch\/card\/[^/]+\/stop$/],
  ['POST', /^\/api\/watch\/(new|unpair)$/],
  // The phone's own routes, whole: the same submit, the same menu check.
  ['POST', /^\/api\/terminal\/[^/]+\/(input|menu|seen)$/]
]

/** May a watch token open this? Everything else answers as if it were no token. */
export function watchRouteAllowed(method: string, pathname: string): boolean {
  return ALLOWED.some(([allowed, route]) => allowed === method && route.test(pathname))
}

/** Where a watch can reach this Mac. */
export interface WatchBase {
  readonly kind: 'lan' | 'tailnet' | 'name'
  readonly url: string
}

/** What a sheet must ask for before a join code can be minted. */
export type WatchAccountKind = 'none' | 'password' | 'passwordless'

/** A join code for a watch, or why not, in the registry's reason words. */
export type WatchInvite =
  | { readonly ok: true; readonly code: string; readonly expiresAt: number }
  | { readonly ok: false; readonly reason: string; readonly message?: string }

/** What a sheet is given: a code comes with the count of arrivals it is to be measured from. */
export type WatchInviteReply = Exclude<WatchInvite, { ok: true }> | (Extract<WatchInvite, { ok: true }> & { readonly claims: number })

/** What main lends these routes (index.ts); a module seam, as setMenuAnswerer is. */
export interface WatchHost {
  readonly pairing: WatchPairing
  desktopName(): string
  bases(): readonly WatchBase[]
  /** Every host this Mac answers for now (companion-hosts.ts): the only ones it proves itself at. */
  hosts(): readonly string[]
  /** The workspace's canvas, for an agent's items. */
  canvas(workspaceId: string): Parameters<typeof itemsOfAgent>[1]
  /** The picture of a browser card, at most `width` wide. */
  /** A wrist touched this page: its picture is about to change (pageSettler). */
  moved?(browserId: string): void
  /** A browser's picture. A peek is a thumbnail's: the picture the Mac already has, and no browser started for it. */
  frame(browserId: string, width: number, peek: boolean): Promise<{ type: string; data: Buffer } | null>
  browser(browserId: string): Promise<BrowserInstance | null>
  note(noteId: string): { name: string; content: string } | null
  /** Make a new agent from the words, as the prompt box does; its id. */
  makeAgent(words: string): Promise<string>
  /** Its last turn was stopped by its person. */
  readonly stopped?: (terminalId: string) => boolean
  /** Stop a running turn, and what became of it (stop-turn.ts). */
  stop(terminalId: string): Promise<StopAnswer>
  /** An agent, not a bare shell: words typed into a shell are commands. */
  speaksTo(terminalId: string): boolean
  /** A menu is on its screen, read or not: words and Enter would pick the cursor row. */
  menuOnScreen(terminalId: string): boolean
  /** This Mac's workspaces, in its own order. */
  workspaces(): readonly { readonly id: string; readonly name: string }[]
  accountKind(): WatchAccountKind
  /** What this machine is (process.platform): the wrist and a phone say Mac, PC or machine by it. */
  readonly platform?: string
  /** Mint a join code under this password. `here`: asked on this Mac, where a provider trip can open. */
  invite(current: string, here: boolean): Promise<WatchInvite>
  /**
   * cookrew-seal/2 for a watch (seal-watch-keys.ts): keep the key a claim brought, pending until the owner
   * confirms its words here, and say this Mac's own key and the words. Null with no account key on this Mac.
   */
  readonly seal?: {
    offer(deviceId: string, jwk: DeviceKey): Promise<WatchSealReply | null>
    /** A watch key was confirmed: from now on the watch token is never taken in the clear on the relay line. */
    sealedOnRelay(): boolean
    /** Is this the device id of a watch whose key the owner confirmed here? */
    isWatch(deviceId: string): boolean
  }
}

/** What a claim's answer says of the sealed session: this Mac's device and key, and the six words both screens show. */
export interface WatchSealReply {
  readonly deviceId: string
  readonly jwk: DeviceKey
  /** This claim's fresh nonce in the words (seal2/handshake.ts · keyWords), base64url. */
  readonly nonce: string
  readonly words: readonly string[]
}

const WATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

let host: WatchHost | null = null

/**
 * A PAGE AT A WATCH'S SIZE (owner, 2026-11-17: "artifact视图点击直接全屏且渲染手表版本大小，支持点击支持输入"):
 * a wrist that asks for a page with its glass's size (vw, vh) is a viewer of that browser, as a
 * phone is (browser-viewport.ts): the page lays out as a phone's, as narrow as Chrome's viewer
 * floor (VIEWPORT_MIN, the width a watch's own browser lays a page out at), at the glass's
 * shape. Its taps and words land on that page (browserInputOf reads the viewport). Unasked for
 * a while, the wrist lets go and the page goes back to whoever else is on it.
 */
export const WATCH_PAGE_WIDTH = 320
export const WATCH_VIEW_IDLE_MS = 20_000

export function watchViewport(vw: number, vh: number): ViewportMetrics | null {
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) return null
  const tall = Math.min(2.5, Math.max(0.4, vh / vw))
  return { width: WATCH_PAGE_WIDTH, height: Math.round(WATCH_PAGE_WIDTH * tall), mobile: true, scale: 1.5 }
}

type ViewportViewer = Pick<BrowserInstance, 'registerViewportViewer' | 'claimViewport' | 'offerViewport' | 'releaseViewport' | 'unregisterViewportViewer'>
const watchViews = new Map<string, { instance: ViewportViewer; timer: ReturnType<typeof setTimeout> }>()

/** The wrist is on this page at this size: it holds the page's viewport until it has not asked for a while. */
export function holdWatchView(id: string, instance: ViewportViewer, metrics: ViewportMetrics, idleMs = WATCH_VIEW_IDLE_MS): void {
  const viewer = `watch:${id}`
  const known = watchViews.get(id)
  if (known) clearTimeout(known.timer)
  if (known && known.instance !== instance) known.instance.unregisterViewportViewer(viewer)
  if (!known || known.instance !== instance) instance.registerViewportViewer(viewer)
  // In another viewer's cool-down the claim waits; the offer stands, and the next look claims it.
  if (!instance.claimViewport(viewer, metrics)) instance.offerViewport(viewer, metrics)
  const timer = setTimeout(() => {
    watchViews.delete(id)
    instance.releaseViewport(viewer)
    instance.unregisterViewportViewer(viewer)
  }, idleMs)
  timer.unref?.()
  watchViews.set(id, { instance, timer })
}

/** Screens another machine of the account is on, by its own name (screen-lease.ts). */
const screenLeases = createScreenLeases()

/** A screen this caller may be shown and may drive as itself: another machine of the account, never a wrist. */
async function screenFor(ctx: WatchRequest, current: WatchHost, id: string): Promise<{ instance: BrowserInstance & LeasedScreen; who: ViewerWho } | null> {
  if (!ctx.owner || !ctx.who) return null
  const instance = await current.browser(id)
  if (!instance?.needsViewer || !('frameListeners' in instance)) return null
  const who = ctx.who()
  return who ? { instance: instance as BrowserInstance & LeasedScreen, who } : null
}

export function setWatchHost(next: WatchHost | null): void {
  host = next
}

/**
 * A code for a watch: the account's join code, armed here as the claim too, so
 * one code carries the watch into the account and on to this Mac. The registry
 * spends it at the join, which is why this Mac must hold its own copy.
 */
export async function inviteWatch(current: Pick<WatchHost, 'invite' | 'pairing'>, password: string, here: boolean): Promise<WatchInviteReply> {
  try {
    const invite = await current.invite(password, here)
    if (!invite.ok) return invite
    current.pairing.arm(invite.code, invite.expiresAt)
    return { ...invite, claims: current.pairing.claims }
  } catch (error) {
    console.error('Minting a code for the watch failed:', error)
    return { ok: false, reason: 'unknown' }
  }
}

export const watchTokenAccepted = (candidate: string | null): boolean => host?.pairing.accepts(candidate) ?? false

/**
 * The watch token, judged by the road it came on. Once a watch's key is confirmed for the sealed session,
 * its token is refused in the clear on the relay line whatever device the relay names: the relay saw
 * the claim's token, and a mark by device name is one a lying relay steps round (security review 2026-11-19).
 */
export const watchTokenAcceptedOn = (candidate: string | null, overRelayLine: boolean, throughDoor = false): boolean =>
  // A watch never comes through a served door: a watch token there is somebody else's use of it.
  !throughDoor && !(overRelayLine && (host?.seal?.sealedOnRelay() ?? false)) && watchTokenAccepted(candidate)

const TERMINAL_WRITE = /^\/api\/terminal\/([^/]+)\/(input|menu)$|^\/api\/watch\/card\/([^/]+)\/stop$/

/**
 * What a watch may not do even on a route of its list, as a refusal; null when
 * it may. Asked at the gate, only for a watch token, so the phone's own use of
 * these routes is untouched.
 *
 *   A shell is out of reach: a watch's words go to agents. A token lifted off
 *   a wrist must not be a command line on this Mac.
 *   /input into a menu is held: the words and their Enter would pick the row
 *   under the cursor, which on a question nobody parsed may be "Yes". /menu,
 *   which names its row, is how a menu is answered.
 */
/** The machine's platform: the host's word for it, else the process's own. */
const platformOf = (current: Pick<WatchHost, 'platform'>): string => current.platform ?? process.platform

export function watchWriteRefusal(path: string): { status: number; error: string } | null {
  const write = path.match(TERMINAL_WRITE)
  if (!write || !host) return null
  const id = decodeURIComponent(write[1] ?? write[3])
  if (!host.speaksTo(id)) return { status: 403, error: 'A watch does not type into a shell.' }
  if (write[2] === 'input' && host.menuOnScreen(id)) return { status: 409, error: machineCopy('A menu is up: answer it on the Mac.', platformOf(host)) }
  return null
}

export interface WatchRequest {
  readonly request: http.IncomingMessage
  readonly response: http.ServerResponse
  readonly url: URL
  readonly method: string
  readonly path: string
  /** The owner's own pairing, not a watch's. */
  readonly owner: boolean
  /** A pairing or a watch token. The wall's read-only token is neither: it reads no card here. */
  readonly cleared: boolean
  /** Encrypted on the way here (mobile-api.ts · sealedTransport): a password may arrive on it. */
  sealed(): boolean
  /**
   * Asked at this machine's own window (owner-door.ts): a provider's sign-in trip may open
   * here, as it does for the window's channel. Absent, the person is on another device.
   */
  readonly here?: boolean
  /** `wide`: a week of rows, for one workspace's whole crew rather than the day's. */
  board(wide?: boolean): Promise<BoardSnapshot>
  activities(): readonly TerminalActivity[]
  checkpoint(terminalId: string): Promise<LatestCheckpoint | null>
  /** Still a member of the crew (the registry): a closed agent reads asleep. */
  active(agentId: string): boolean
  /** Who this caller is to a screen it may drive (use-source-service.ts · whoIs); absent where nobody is asked. */
  who?(): ViewerWho | null
}

/**
 * The one unauthenticated route: six digits for a token. Answered ahead of the
 * gate, as /api/auth/status is. Open means rate-limited, not unguarded
 * (watch-pairing.ts).
 */
export async function handleWatchClaim(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  method: string,
  path: string,
  /** The watch's account device, when the claim came down the relay: revoking it there ends this token too. */
  bridgedDeviceId: string | null = null
): Promise<boolean> {
  if (method !== 'POST' || path !== '/api/watch/claim' || !host) return false
  const body = await readJson<{ code?: unknown; deviceId?: unknown; jwk?: unknown; ek?: unknown }>(request)
  // Read before the code is spent: a watch that asked for its secrets sealed never gets them open.
  const sealSecrets = typeof body.ek === 'string' ? claimSealer(body.ek) : null
  if (body.ek !== undefined && sealSecrets === null) {
    respondJson(response, 400, { ok: false, reason: 'bad-key' })
    return true
  }
  const claim = host.pairing.claim(body.code, bridgedDeviceId)
  if (!claim.ok) {
    respondJson(response, claim.reason === 'paused' ? 429 : 403, { ok: false, reason: claim.reason })
    return true
  }
  // A watch that can seal sends its account device and key. Kept only once the claim stood, and only as
  // pending: the claim crossed the LAN in the clear, so the owner compares the words before it counts.
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.toLowerCase() : null
  const named = deviceId !== null && WATCH_ID.test(deviceId) && isDeviceKey(body.jwk) && (bridgedDeviceId === null || bridgedDeviceId === deviceId)
  const seal = named ? await host.seal?.offer(deviceId, { kty: 'OKP', crv: 'Ed25519', x: (body.jwk as DeviceKey).x }).catch(() => null) : null
  const secrets = { token: claim.token, addressKey: host.pairing.addressKey }
  respondJson(response, 200, { ok: true, ...(sealSecrets ? sealSecrets(secrets) : secrets), desktop: host.desktopName(), bases: host.bases(), ...(seal ? { seal } : {}) })
  return true
}

/** The one route a watch asks only inside its sealed session: a fresh token for the one the claim gave. */
export const WATCH_REKEY_PATH = '/api/watch/rekey'

/**
 * A NEW TOKEN, SEALED. The claim's answer carried the watch's token in the clear (over the LAN, or
 * the relay on the relay path), so once the watch's sealed session is open it trades that token for
 * one nobody has seen. Only inside the confirmed watch's OWN sealed session (`sealedPeer`: the device
 * its handshake proved, seal-proof.ts · sealedPeerOf; never a phone's or the console's code-mode
 * session, whatever token it holds, Relay round 4, D), and only for the token now held: everything
 * else answers 404, as if there were no route.
 */
export function handleWatchRekey(response: http.ServerResponse, method: string, path: string, sealedPeer: string | null, presented: string | null): boolean {
  if (method !== 'POST' || path !== WATCH_REKEY_PATH || !host) return false
  if (sealedPeer === null || host.seal?.isWatch(sealedPeer) !== true || !host.pairing.accepts(presented)) {
    respondJson(response, 404, { error: 'not found' })
    return true
  }
  const token = host.pairing.rekey(presented)
  respondJson(response, token === null ? 404 : 200, token === null ? { error: 'not found' } : { ok: true, token, addressKey: host.pairing.addressKey })
  return true
}

/** May a watch's SEALED session reach this route (canvas-seal-terminus.ts · deviceHttp)? Its own routes, the rekey, and the hello, which is open. */
export const watchSealedRouteAllowed = (method: string, path: string): boolean => {
  const pathname = path.split('?')[0]
  return (method === 'POST' && pathname === WATCH_REKEY_PATH) || (method === 'GET' && pathname === WATCH_HELLO_PATH) || watchRouteAllowed(method, pathname)
}

const WATCH_HELLO_PATH = '/api/watch/hello'

/** Long enough to be unguessable, short enough to sign without thinking. */
const HELLO_NONCE = /^[A-Za-z0-9_-]{16,64}$/

/**
 * Did a question asked at `at` come in on that very address of this Mac's (`arrivedAt`, the socket's own)? A Mac on
 * two networks does not prove its address on one to whoever asks from the other. A name that holds an address is
 * that address (reach-names.ts); one that holds none has its certificate to answer for it.
 */
function cameInOn(at: string, arrivedAt: string | undefined): boolean {
  const asked = hostKey(at)
  const address = parseAddress(asked) ? asked : addressFromTrustedName(asked)
  return address === null || (arrivedAt !== undefined && hostKey(address) === hostKey(unmapIpv4(arrivedAt)))
}

/** An address of this Mac's now, and the one it was asked at. */
const askedHere = (at: string, arrivedAt: string | undefined): boolean =>
  (host?.hosts().some((own) => hostKey(own) === hostKey(at)) ?? false) && cameInOn(at, arrivedAt)

const signed = new SignedRequests({ tokenThat: (signs) => host?.pairing.tokenThat(signs) ?? null, askedHere })

/** The watch's token, for a request it signed with it instead of sending it (watch-signed.ts); null for any other. */
export const signedWatchToken = (request: http.IncomingMessage): Promise<string | null> => signed.tokenOf(request)

/**
 * Open, like the claim: a watch asks this before its token goes anywhere near an
 * address it keeps. It answers only with a signature, so it gives away nothing
 * but that a watch is paired here. Asked for the addresses too, it adds them in a
 * form only that watch can read (watch-pairing.ts · sealAddresses); a watch from
 * before them reads no more than the signature's few bytes, so they are not sent unasked.
 */
export function handleWatchHello(response: http.ServerResponse, url: URL, method: string, path: string, arrivedAt?: string): boolean {
  if (method !== 'GET' || path !== WATCH_HELLO_PATH || !host) return false
  const nonce = url.searchParams.get('n') ?? ''
  if (!HELLO_NONCE.test(nonce)) {
    respondJson(response, 400, { error: 'A hello needs a nonce.' })
    return true
  }
  // The address the watch asked at, by its own word: whoever passed this on may have written the Host header anew.
  const at = url.searchParams.get('at')
  if (at !== null && !askedHere(at, arrivedAt)) {
    respondJson(response, 404, { error: 'That is no address of this computer.' })
    return true
  }
  const now = at !== null && url.searchParams.get('signs') === '1' ? Date.now() : null
  const proof = at === null ? host.pairing.proof(nonce) : now === null ? host.pairing.proofAt(nonce, at) : host.pairing.proofNow(nonce, at, now)
  if (proof === null) respondJson(response, 404, { error: 'No watch is paired here.' })
  else respondJson(response, 200, { ...(at === null ? { proof } : now === null ? { proofAt: proof } : { proofNow: proof, now }), ...(url.searchParams.get('addresses') === '1' ? { addresses: host.pairing.addresses(nonce, host.bases()) } : {}) })
  return true
}

/**
 * An agent's last turn, as a card says it: the words the turn ENDED on. A block's
 * `reply` joins every message of the turn, and its first line is the turn's
 * opening narration (owner, 2026-11-04), so /latest will not do for a card.
 * The old reader is the fallback for a card the stream does not know.
 */
export async function cardCheckpoint(
  terminalId: string,
  stream: Pick<StreamService, 'sourceOf' | 'tailState' | 'marks'> | undefined,
  latest: ((terminalId: string) => Promise<LatestCheckpoint | null>) | undefined
): Promise<LatestCheckpoint | null> {
  if (stream?.sourceOf(terminalId)) {
    const { block } = await stream.tailState(terminalId)
    if (block) {
      const title = stream.marks(terminalId).get(block.id)?.title
      return { prompt: block.prompt, reply: closingMessage(block), ...(title !== undefined ? { title } : {}) }
    }
  }
  return latest ? latest(terminalId) : null
}

/**
 * How long a card's last turn is believed. A poll must not read a transcript
 * tail per card, and the board's time cannot key this: an agent with no mirror
 * here has a new reply in its transcript long before its row moves.
 */
export const CHECKPOINT_MEMO_MS = 8000

const checkpointMemo = new Map<string, { readAt: number; checkpoint: LatestCheckpoint | null }>()

export async function checkpointsOf(
  rows: readonly { terminalId: string }[],
  live: ReadonlyMap<string, TerminalActivity>,
  read: WatchRequest['checkpoint'],
  now: number = Date.now(),
  memo: Map<string, { readAt: number; checkpoint: LatestCheckpoint | null }> = checkpointMemo
): Promise<Map<string, LatestCheckpoint | null>> {
  const found = new Map<string, LatestCheckpoint | null>()
  await Promise.all(
    rows.map(async (row) => {
      if (live.get(row.terminalId)?.reply) return
      const known = memo.get(row.terminalId)
      if (known && now - known.readAt < CHECKPOINT_MEMO_MS) return void found.set(row.terminalId, known.checkpoint)
      try {
        const checkpoint = await read(row.terminalId)
        memo.set(row.terminalId, { readAt: now, checkpoint })
        found.set(row.terminalId, checkpoint)
      } catch {
        // Not remembered: the next poll reads again.
        found.set(row.terminalId, known?.checkpoint ?? null)
      }
    })
  )
  return found
}

const tagOf = (data: string | Buffer): string => createHash('sha1').update(data).digest('base64url')

/**
 * A body the watch already has answers 304: most polls of a quiet crew cost a
 * header. The tag it holds may come in If-None-Match (the watch, a machine) or
 * in the address (a browser page: http-compress.ts · validatorOf).
 *
 * COMPRESSED since 0.6.2 for a reader that takes it: a busy crew measured
 * 85 KB and went out whole every three seconds to a machine looking at it
 * (canvas bytes audit, 2026-11-11). The watch's URLSession asks for and
 * decodes it by itself. A picture is sent as it is.
 */
function respondTagged(ctx: WatchRequest, type: string, data: string | Buffer): void {
  const body = typeof data === 'string' ? Buffer.from(data) : data
  sendTagged(ctx.response, { 'content-type': type, 'cache-control': 'no-store' }, body, ctx.request.headers['accept-encoding'], tagOf(body), validatorOf(ctx.request))
}

/**
 * WHAT A READER OF THE CARDS ASKS FOR BESIDE THE WORKSPACE (bytes 0.6.2), both
 * new, so a reader that asks neither (the watch) gets what it always got:
 *
 *   cards=0     the tiles and nothing else: a machine's workspaces stop draws
 *               no card.
 *   full=<id>   a crew in which only that card carries its whole reply (`full`);
 *   full=none   in which none does. The grid draws `text`; the whole reply is
 *               the open card's, and it was four fifths of a busy crew.
 */
export interface CardsShape {
  readonly cards: boolean
  /** Whose whole reply is kept: every card's (null), one card's, or nobody's (''). */
  readonly full: string | null
}

const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/

export function cardsShapeOf(url: URL): CardsShape {
  const full = url.searchParams.get('full')
  return {
    cards: url.searchParams.get('cards') !== '0',
    full: full === null ? null : full === 'none' ? '' : CARD_ID.test(full) ? full : ''
  }
}

/** The answer in the shape that was asked for. */
export function shapeCards<T extends { cards: WatchCard[] }>(answer: T, shape: CardsShape): T {
  if (!shape.cards) return { ...answer, cards: [] }
  if (shape.full === null) return answer
  return {
    ...answer,
    cards: answer.cards.map((card) => {
      if (card.id === shape.full || card.words?.full === undefined) return card
      const { full: _whole, ...words } = card.words
      return { ...card, words }
    })
  }
}

/** A workspace id as a wrist may ask for one. */
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,128}$/

async function cards(
  ctx: WatchRequest,
  current: WatchHost,
  workspaceId: string | null,
  /** False: the tiles alone are wanted, and no card's checkpoint is read for nothing. */
  withCards = true
): Promise<{ cards: WatchCard[]; activeWorkspaceId: string; workspaces: WatchWorkspace[]; platform: string }> {
  // Inside a workspace the wrist shows its whole crew, so the week and not the day.
  const board = await ctx.board(workspaceId !== null)
  const canvases = new Map<string, ReturnType<WatchHost['canvas']>>()
  const canvasOf = (workspaceId: string): ReturnType<WatchHost['canvas']> => {
    const known = canvases.get(workspaceId)
    if (known) return known
    const canvas = current.canvas(workspaceId)
    canvases.set(workspaceId, canvas)
    return canvas
  }
  // Inside a workspace: its whole crew, the agents the board has no row for too.
  const named = workspaceId === null ? null : current.workspaces().find((w) => w.id === workspaceId)
  const rows =
    workspaceId === null
      ? board.rows
      : crewRows(canvasOf(workspaceId).nodes, board.rows, {
          id: workspaceId,
          name: named?.name ?? rowsOfWorkspace(board.rows, workspaceId)[0]?.workspace.name ?? '',
          active: workspaceId === board.activeWorkspaceId
        })
  const activities = new Map(ctx.activities().map((activity) => [activity.terminalId, activity]))
  const checkpoints = withCards ? await checkpointsOf(rows, activities, ctx.checkpoint) : new Map()
  return {
    cards: !withCards ? [] : watchCards({
      rows,
      activities,
      checkpoints,
      active: ctx.active,
      ...(current.stopped ? { stopped: current.stopped } : {}),
      itemsOf: (agentId, workspaceId) => itemsOfAgent(agentId, canvasOf(workspaceId)),
      ...(workspaceId === null ? {} : { limit: MAX_CREW })
    }),
    activeWorkspaceId: board.activeWorkspaceId,
    platform: platformOf(current),
    workspaces: watchWorkspaces({
      workspaces: current.workspaces(),
      activeId: board.activeWorkspaceId,
      rows: board.rows,
      agentsIn: (id) => canvasOf(id).nodes.filter((node) => node.kind === 'terminal').length,
      active: ctx.active,
      avatarOf: (id) => {
        const canvas = canvasOf(id)
        const presets = canvas.nodes.filter((node) => node.kind === 'terminal').map((node) => node.preset)
        const artifacts = canvas.nodes
          .filter((node) => node.kind === 'browser' || node.kind === 'note')
          .reverse()
          .flatMap((node) => {
            const item = itemOf(node)
            return item ? [item] : []
          })
        return { presets, artifacts }
      }
    })
  }
}

/** Browser input as a wrist makes it: points are fractions of the picture, so no frame size crosses the wire. */
export function browserInputOf(body: Record<string, unknown>, viewport: { width: number; height: number }): Record<string, unknown> | null {
  const fraction = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null)
  switch (body.t) {
    case 'tap': {
      const x = fraction(body.x)
      const y = fraction(body.y)
      return x === null || y === null ? null : { t: 'tap', x: x * viewport.width, y: y * viewport.height }
    }
    case 'scroll': {
      // A swipe says its distance as a share of the picture's height (fy), which only
      // the Mac can turn into pixels; a crown says pixels (dy). It lands where the finger was.
      const share = typeof body.fy === 'number' && Number.isFinite(body.fy) ? Math.max(-SCROLL_SHARE_MAX, Math.min(SCROLL_SHARE_MAX, body.fy)) : null
      const dy = share !== null ? share * viewport.height : typeof body.dy === 'number' && Number.isFinite(body.dy) ? body.dy : null
      if (dy === null) return null
      return { t: 'wheel', x: (fraction(body.x) ?? 0.5) * viewport.width, y: (fraction(body.y) ?? 0.5) * viewport.height, dy }
    }
    case 'enter':
      return { t: 'key', key: 'Enter', code: 'Enter' }
    default:
      return null
  }
}

async function itemInput(ctx: WatchRequest, current: WatchHost, id: string): Promise<void> {
  const instance = await current.browser(id)
  if (!instance) return respondJson(ctx.response, 404, { error: 'That browser is not open.' })
  // A computer's screen is never driven from a wrist. Another machine of the account
  // (owner 2026-11-10, design B) drives it as itself, once it holds control there,
  // exactly as a phone does (use-source-routes.ts · control); the screen asks again per gesture.
  const who = instance.needsViewer ? (ctx.owner ? (ctx.who?.() ?? null) : null) : undefined
  if (who === null) return respondJson(ctx.response, 409, { error: 'That screen is view only here.' })
  if (who !== undefined && !(instance.mayDrive?.(who) ?? false)) return respondJson(ctx.response, 409, { error: 'Take control of that screen first.' })
  // Driving it is being on it: the host lists who is, as for a phone's viewer.
  if (who !== undefined && 'frameListeners' in instance && !screenLeases.touch(instance as BrowserInstance & LeasedScreen, id, who)) {
    return respondJson(ctx.response, 409, { error: 'That screen is view only here.' })
  }
  const drive = (method: Parameters<BrowserInstance['dispatchInput']>[0], params: Parameters<BrowserInstance['dispatchInput']>[1]): Promise<void> | void =>
    who === undefined ? instance.dispatchInput(method, params) : instance.dispatchInput(method, params, who)
  const state = instance.viewportState
  if (state.transitioning || state.agentHeld) return respondJson(ctx.response, 409, { error: 'An agent is driving that browser.' })
  const body = await readJson<Record<string, unknown>>(ctx.request)
  const pasted = body.t === 'text' ? sanitizePaste({ t: 'paste', text: body.text }) : null
  if (pasted !== null) {
    if (instance.paste && who === undefined) await instance.paste(pasted)
    else await drive('Input.insertText', { text: pasted })
    current.moved?.(id)
    return respondJson(ctx.response, 200, { ok: true })
  }
  const message = browserInputOf(body, state)
  const commands = message && sanitizeInput(message, { displayScale: 1, viewportWidth: state.width, viewportHeight: state.height })
  if (!commands) return respondJson(ctx.response, 400, { error: 'Not an input a watch sends.' })
  for (const command of commands) await drive(command.method, command.params)
  current.moved?.(id)
  respondJson(ctx.response, 200, { ok: true })
}

/** How long after a wrist's touch the page is photographed: long enough for it to have moved. */
export const SETTLE_MS = 450

/**
 * ONE FRESH PICTURE AFTER A WRIST TOUCHES A PAGE. The Mac otherwise photographs
 * a page at most every few seconds, so a tap's result would reach the wrist late.
 * A crown turning touches the page four times a second: those make one picture
 * per SETTLE_MS, per page, and only for a wrist's touches, so a phone or the
 * desktop working the same page pays nothing it did not before.
 */
export function pageSettler(take: (browserId: string) => unknown, delayMs: number = SETTLE_MS): (browserId: string) => void {
  const waiting = new Set<string>()
  return (browserId) => {
    if (waiting.has(browserId)) return
    waiting.add(browserId)
    const timer = setTimeout(() => {
      waiting.delete(browserId)
      // A picture that fails waits for the next touch, or the page's own pace.
      try {
        void Promise.resolve(take(browserId)).catch(() => undefined)
      } catch {
        return
      }
    }, delayMs)
    timer.unref?.()
  }
}

/** Every /api/watch route past the gate; false for anything else. */
export async function handleWatchRoutes(ctx: WatchRequest): Promise<boolean> {
  const { method, path, response } = ctx
  if (!path.startsWith('/api/watch/')) return false
  const current = host
  if (!current) {
    respondJson(response, 503, { error: 'watch not wired' })
    return true
  }
  if (!ctx.cleared) {
    respondJson(response, 401, { error: 'Unauthorized' })
    return true
  }

  if (ctx.owner && method === 'POST' && path === '/api/watch/code') {
    respondJson(response, 200, { ...current.pairing.mintCode(), bases: current.bases(), claims: current.pairing.claims })
    return true
  }
  if (ctx.owner && method === 'GET' && path === '/api/watch/pairing') {
    // deviceId: the account's id for a watch let in by its pass, as the window's channel says it.
    respondJson(response, 200, { paired: current.pairing.paired, deviceId: current.pairing.accountDeviceId, pending: current.pairing.pending(), account: current.accountKind(), sealed: ctx.sealed(), claims: current.pairing.claims, platform: platformOf(current) })
    return true
  }
  if (ctx.owner && method === 'POST' && path === '/api/watch/invite') {
    if (!ctx.sealed()) {
      respondJson(response, 200, { ok: false, reason: 'not_sealed' })
      return true
    }
    const body = await readJson<{ current?: unknown }>(ctx.request)
    respondJson(response, 200, await inviteWatch(current, typeof body.current === 'string' ? body.current : '', ctx.here === true))
    return true
  }
  if (method === 'POST' && path === '/api/watch/unpair') {
    current.pairing.unpair()
    respondJson(response, 200, { ok: true })
    return true
  }
  if (method === 'GET' && path === '/api/watch/me') {
    respondJson(response, 200, { desktop: current.desktopName(), bases: current.bases() })
    return true
  }
  if (method === 'GET' && path === '/api/watch/cards') {
    const asked = ctx.url.searchParams.get('workspace')
    if (asked !== null && !WORKSPACE_ID.test(asked)) {
      respondJson(response, 400, { error: 'Not a workspace.' })
      return true
    }
    const shape = cardsShapeOf(ctx.url)
    respondTagged(ctx, 'application/json', JSON.stringify(shapeCards(await cards(ctx, current, asked, shape.cards), shape)))
    return true
  }
  if (method === 'POST' && path === '/api/watch/new') {
    const body = await readJson<{ text?: unknown }>(ctx.request)
    const words = typeof body.text === 'string' ? body.text.trim() : ''
    if (!words || words.length > NEW_AGENT_MAX) {
      respondJson(response, 400, { error: 'A new agent needs words to start from.' })
      return true
    }
    try {
      respondJson(response, 200, { ok: true, id: await current.makeAgent(words) })
    } catch (error) {
      respondJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
    }
    return true
  }

  const stop = path.match(/^\/api\/watch\/card\/([^/]+)\/stop$/)
  if (stop && method === 'POST') {
    const answer = await current.stop(decodeURIComponent(stop[1]))
    if (answer === 'not_running') respondJson(response, 404, { error: 'Terminal not running' })
    else if (answer === 'still_running') respondJson(response, 409, { error: STILL_RUNNING })
    else respondJson(response, 200, { ok: true, stop: answer })
    return true
  }

  const item = path.match(/^\/api\/watch\/item\/([^/]+)(?:\/(frame|input))?$/)
  if (!item) return false
  const id = decodeURIComponent(item[1])
  if (method === 'POST' && item[2] === 'input') {
    await itemInput(ctx, current, id)
    return true
  }
  if (method === 'GET' && item[2] === 'frame') {
    // A computer's screen is never a thumbnail (index.ts · showsThisMachine): another machine watches it as a viewer.
    const screen = ctx.url.searchParams.get('peek') === '1' ? null : await screenFor(ctx, current, id)
    if (screen) {
      const look = screenLeases.look(screen.instance, id, screen.who)
      if (!look.ok) respondJson(response, 409, { error: look.message })
      else if (look.jpeg === null) respondJson(response, 404, { error: 'No picture yet' })
      else respondTagged(ctx, 'image/jpeg', Buffer.from(look.jpeg, 'base64'))
      return true
    }
    const asked = Number(ctx.url.searchParams.get('w'))
    const width = Number.isFinite(asked) && asked > 0 ? Math.min(FRAME_WIDTH_MAX, Math.max(FRAME_WIDTH_MIN, Math.round(asked))) : FRAME_WIDTH_DEFAULT
    const peek = ctx.url.searchParams.get('peek') === '1'
    // A wrist on the page, saying its glass: the page lays out at a watch's size. A computer's screen keeps its own.
    const glass = peek ? null : watchViewport(Number(ctx.url.searchParams.get('vw')), Number(ctx.url.searchParams.get('vh')))
    if (glass) {
      const instance = await current.browser(id)
      if (instance && !instance.needsViewer) holdWatchView(id, instance, glass)
    }
    const frame = await current.frame(id, width, peek)
    if (!frame) respondJson(response, 404, { error: 'No picture yet' })
    else respondTagged(ctx, frame.type, frame.data)
    return true
  }
  if (method === 'GET' && item[2] === undefined) {
    const note = current.note(id)
    if (!note) respondJson(response, 404, { error: 'No such note' })
    else respondJson(response, 200, { name: note.name, content: note.content.slice(0, NOTE_MAX) })
    return true
  }
  return false
}

export type { WatchItem }
