import { isCanvasDeviceId, isCanvasName, canvasName } from '../../relay/src/canvas-policy'
// The relay's own numbers, read rather than copied: the window below is only safe while they agree.
import { PASS_SKEW_MS } from '../../relay/src/pass'
import { KEYS_DOC_MAX_BYTES } from '../../relay/src/keys'
import { Limiter } from './v2-limiter'
import { isSandbox, type V2Account, type V2Device } from './v2-accounts'
import type { V2Claims, V2RelayPassClaims } from './v2-tokens'

/**
 * RELAY PASSES — WHAT THE REGISTRY SIGNS FOR A STANDALONE RELAY.
 *
 * A relay that runs as its own program (relay/) has no account store. It
 * admits a desktop's line and a caller on a pass the registry signed and it
 * checks offline (relay/src/pass.ts), against the key and the revoked list
 * /v2/keys already publishes. This file is the registry's half: which relays
 * it signs for, what may be asked, and what a pass says. The route is
 * v2-relay-pass-route.ts; the signature is v2-tokens.ts · mintRelayPass.
 *
 * WHAT A PASS SAYS, AND WHY EACH PART IS BOUNDED:
 *
 *   aud   one relay from the operator's allow-list (COOKREW_RELAY_NODES). The
 *         asker names a node id, never an address: the registry dials nothing,
 *         signs for no relay it was not told of, and answers only the origin
 *         the operator configured for that id (`id=https://origin`), if any.
 *   role  'line' for a machine of the account holding its own line; 'caller'
 *         for any signed-in device reaching the account's machines. Never a
 *         line for a console page: the relay mounted here refuses one too
 *         (v2-canvas-relay.ts · sessionGate).
 *   sub, dev, mach  read from the session and the account, never the body:
 *         one account's pass names only its own machines.
 *   sid   the sitting, so a sign-out, a password change or "Not me" ends the
 *         pass where the relay can see it: the published revoked list.
 *   exp   ten minutes, and never past the session token it was asked with
 *         (a console's is fifteen minutes; a token capped at the sitting's
 *         thirtieth day caps the pass too).
 */

/** A pass is carried to one relay and spent, like a call token. */
export const RELAY_PASS_TTL_MS = 10 * 60 * 1000
/** Per device: a line reconnecting, a console page reloading. Not a stream. */
export const RELAY_PASSES_PER_MINUTE = 30
/** Per address, before any signature is checked: generous, since behind an unnamed proxy every caller is one address. */
export const RELAY_ASKS_PER_ADDRESS_PER_MINUTE = 240
export const RELAY_NODES_ENV = 'COOKREW_RELAY_NODES'
export const RELAY_NODES_MAX = 32
/** The relay's own rule for `node.id` (relay/src/config-values.ts): its audience is relay:<id>. */
const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const isRelayNodeId = (value: unknown): value is string => typeof value === 'string' && NODE_ID.test(value)

/**
 * THE RELAY'S REVOCATION FEED (GET /v2/relay/keys), AND HOW LONG AN ID STAYS IN IT.
 *
 * /v2/keys lists every id taken back for a month: past about 27,000 uuids it
 * is larger than the 1 MiB a relay reads (relay/src/keys.ts), the relay keeps
 * its last good list for good, and every revocation after that never reaches
 * it. A relay needs far less. A pass for an id taken back at R was minted no
 * later than R (the route signs in the same synchronous step that checked the
 * session), so its exp is at most R + TTL by the registry's clock, and a relay
 * admits it until its own clock reads exp + PASS_SKEW_MS. A relay whose clock
 * runs up to PASS_SKEW_MS behind ours (the skew it is built to tolerate) does
 * so until R + TTL + 2·skew of ours. The id stays that long, plus a margin for
 * the feed's own cache and a fetch in flight, then goes: no pass it could
 * refuse is still admitted anywhere.
 *
 * The same document shape the relay already reads ({ keys, revoked }), so a
 * relay changes its keysUrl and nothing else. No `retired` list: a digest of a
 * username is unsalted, and anyone could test a name against it. A deleted
 * account is ended by its device, session and sitting ids instead, all of
 * which v2-accounts.ts · close publishes.
 *
 * FAIL CLOSED. If the window itself is too large to publish whole, the feed
 * withdraws the key (`keys: []`, `complete: false`) rather than drop an id
 * that may still be live: a relay that reads its keys from here then admits
 * no pass at all, and the route mints none, until the window has drained.
 */
export const RELAY_FEED_PATH = '/v2/relay/keys'
export const RELAY_FEED_MARGIN_MS = 60_000
export const RELAY_REVOKED_WINDOW_MS = RELAY_PASS_TTL_MS + 2 * PASS_SKEW_MS + RELAY_FEED_MARGIN_MS
/** Three quarters of what a relay will read: room for the key, and for a proxy's own bytes. */
export const RELAY_FEED_BYTES_MAX = Math.floor((KEYS_DOC_MAX_BYTES * 3) / 4)
export const RELAY_FEED_IDS_MAX = 16_384
/** The feed is built at most this often: a scan of every account, answered to whoever asks. */
export const RELAY_FEED_CACHE_MS = 2_000
/** Per address, before anything is known of the asker. A relay polls every 10 s at the most often. */
export const RELAY_FEED_PER_MINUTE = 120

export type RelayPassRole = 'line' | 'caller'

export interface RelayPassOptions {
  /** `id` or `id=https://origin` (COOKREW_RELAY_NODES' own syntax), or nodes already read. */
  readonly nodes: readonly RelayNodeEntry[]
  readonly passesPerMinute?: number
  readonly asksPerAddressPerMinute?: number
  readonly feedPerMinute?: number
  /** Tests set 0, so a revocation is in the very next answer. Never longer than the margin it is paid from. */
  readonly feedCacheMs?: number
}

/** The feature, on: which relays, and the limiters every ask passes. */
export interface RelayPassFeature {
  readonly nodes: ReadonlySet<string>
  /** The origin each node answers on, for the nodes the operator named one for. Only ever configured values. */
  readonly origins: ReadonlyMap<string, string>
  /** Per device, once the session is known. */
  readonly limiter: Limiter
  /** Per address, before it is. */
  readonly askLimiter: Limiter
  readonly feedLimiter: Limiter
  readonly feedCacheMs: number
  /** The last feed built, and when: see RELAY_FEED_CACHE_MS. */
  cached: { readonly at: number; readonly feed: RelayFeed } | null
}

export interface Revocation {
  readonly id: string
  readonly at: number
}

export interface RelayFeedBody {
  readonly keys: readonly Record<string, unknown>[]
  readonly revoked: readonly string[]
  /** False: the window did not fit, the key is withdrawn, and `revoked` is the newest part of it only. */
  readonly complete: boolean
  readonly windowMs: number
  readonly at: number
}

export interface RelayFeed {
  readonly complete: boolean
  readonly body: RelayFeedBody
}

const feedBytes = (body: RelayFeedBody): number => Buffer.byteLength(JSON.stringify(body), 'utf8')

/**
 * The feed at `now`: every id taken back within the window, newest first, once
 * each; or, when that will not fit, no key and as many of the newest ids as do.
 */
export function relayFeed(input: { jwk: Record<string, unknown>; kid: string; revocations: readonly Revocation[]; now: number }): RelayFeed {
  const { now } = input
  const since = now - RELAY_REVOKED_WINDOW_MS
  const newest = [...input.revocations].filter((r) => r.at >= since).sort((a, b) => b.at - a.at)
  const ids = [...new Set(newest.map((r) => r.id))]
  const whole: RelayFeedBody = { keys: [{ ...input.jwk, kid: input.kid }], revoked: ids, complete: true, windowMs: RELAY_REVOKED_WINDOW_MS, at: now }
  if (ids.length <= RELAY_FEED_IDS_MAX && feedBytes(whole) <= RELAY_FEED_BYTES_MAX) return { complete: true, body: whole }
  // Withdrawn. The newest part is still sent for a relay that pins the key and reads the list regardless.
  const kept: string[] = []
  let bytes = feedBytes({ ...whole, keys: [], revoked: [], complete: false })
  for (const id of ids.slice(0, RELAY_FEED_IDS_MAX)) {
    const cost = Buffer.byteLength(JSON.stringify(id), 'utf8') + 1
    if (bytes + cost > RELAY_FEED_BYTES_MAX) break
    kept.push(id)
    bytes += cost
  }
  return { complete: false, body: { ...whole, keys: [], revoked: kept, complete: false } }
}

export interface RelayPassAsk {
  readonly node: string
  readonly role: RelayPassRole
}

export type RelayPassRefusal = 'unknown_relay' | 'console_scope' | 'not_machine' | 'bad_device' | 'expired'

/**
 * ONE RELAY OF THE OPERATOR'S LIST: its node id (the pass's audience), and the
 * origin it answers on when the operator named one. Null when it did not: the
 * registry invents no address, and the asker builds none from what it sent.
 */
export interface RelayNode {
  readonly id: string
  readonly origin: string | null
}

/** An entry as the environment writes it (`id` or `id=https://origin`), or one already read. */
export type RelayNodeEntry = string | RelayNode

export type RelayNodesRead = { readonly ok: true; readonly nodes: readonly RelayNode[] | null } | { readonly ok: false; readonly reason: string }

const ORIGIN_MAX = 256

/**
 * Is this a bare https origin, written as a browser writes it? Compared whole:
 * no path (not even '/'), query, fragment or credentials, a lowercase host, and
 * no default port spelled out, so the string handed to a client is exactly
 * the origin it will be compared against.
 */
export function isRelayOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > ORIGIN_MAX || /\s/.test(value)) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.hostname !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    url.origin === value
  )
}

/** The reason names the setting and the id, never the origin text: a mistyped one may carry credentials. */
const nodesRefused = (sentence: string): RelayNodesRead => ({ ok: false, reason: `${RELAY_NODES_ENV}: ${sentence}` })

const shownId = (id: string): string => JSON.stringify(id.slice(0, 80))

function readEntry(entry: RelayNodeEntry): RelayNode | string {
  const [rawId, ...rest] = typeof entry === 'string' ? entry.split('=') : [entry.id, ...(entry.origin === null ? [] : [entry.origin])]
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  if (!NODE_ID.test(id)) return `${shownId(id)} is not a relay node id (lowercase letters, digits and dashes)`
  if (rest.length === 0) return { id, origin: null }
  const origin = rest.join('=').trim()
  if (!isRelayOrigin(origin)) return `the origin for ${shownId(id)} must be a bare https origin such as https://relay-hkg.cookrew.dev (no path, query or credentials)`
  return { id, origin }
}

/** The operator's list, from one environment value or entries. Unset or blank is off; any bad entry refuses the whole list. */
export function readRelayNodes(value: string | readonly RelayNodeEntry[] | undefined): RelayNodesRead {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) return { ok: true, nodes: null }
  const entries = typeof value === 'string' ? value.split(',') : value
  const byId = new Map<string, string | null>()
  const byOrigin = new Map<string, string>()
  for (const entry of entries) {
    const node = readEntry(entry)
    if (typeof node === 'string') return nodesRefused(node)
    const known = byId.get(node.id)
    if (known !== undefined && known !== node.origin) return nodesRefused(`${shownId(node.id)} is listed twice, with two origins`)
    const holder = node.origin === null ? undefined : byOrigin.get(node.origin)
    if (holder !== undefined && holder !== node.id) return nodesRefused(`${shownId(holder)} and ${shownId(node.id)} name one origin: one origin is one relay`)
    byId.set(node.id, node.origin)
    if (node.origin !== null) byOrigin.set(node.origin, node.id)
  }
  if (byId.size > RELAY_NODES_MAX) return nodesRefused(`at most ${RELAY_NODES_MAX} relays`)
  return { ok: true, nodes: [...byId].map(([id, origin]) => ({ id, origin })) }
}

/** On with at least one node, off otherwise. A bad entry throws: a deployment that named one refuses to start. */
export function createRelayPasses(options: RelayPassOptions | undefined, now?: () => number): RelayPassFeature | null {
  if (options === undefined || options.nodes.length === 0) return null
  const read = readRelayNodes(options.nodes)
  if (!read.ok) throw new Error(read.reason)
  const listed = read.nodes ?? []
  const perMinute = options.passesPerMinute ?? RELAY_PASSES_PER_MINUTE
  const asks = options.asksPerAddressPerMinute ?? RELAY_ASKS_PER_ADDRESS_PER_MINUTE
  const feeds = options.feedPerMinute ?? RELAY_FEED_PER_MINUTE
  for (const limit of [perMinute, asks, feeds]) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('a relay pass limit must be a whole number above 0')
  }
  const feedCacheMs = options.feedCacheMs ?? RELAY_FEED_CACHE_MS
  if (!(feedCacheMs >= 0 && feedCacheMs <= RELAY_FEED_MARGIN_MS / 2)) throw new Error('the relay feed cache must be shorter than half its margin')
  return {
    nodes: new Set(listed.map((node) => node.id)),
    origins: new Map(listed.flatMap((node) => (node.origin === null ? [] : [[node.id, node.origin] as const]))),
    limiter: new Limiter(perMinute, 60_000, now),
    askLimiter: new Limiter(asks, 60_000, now),
    feedLimiter: new Limiter(feeds, 60_000, now),
    feedCacheMs,
    cached: null
  }
}

/** The feed as it stands, built at most once per cache period. Mutates only the feature's own cache. */
export function currentFeed(feature: RelayPassFeature, build: () => RelayFeed, now: number): RelayFeed {
  const held = feature.cached
  if (held !== null && now >= held.at && now - held.at < feature.feedCacheMs) return held.feed
  const feed = build()
  feature.cached = { at: now, feed }
  return feed
}

/** `{ node, role }` and nothing else of the body: who the pass names is the session's to say. */
export function readRelayPassAsk(body: unknown): RelayPassAsk | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const { node, role } = body as Record<string, unknown>
  if (typeof node !== 'string' || (role !== 'line' && role !== 'caller')) return null
  return { node, role }
}

/** A device that holds a line of its own: a desktop, or a desktop's key from before passwords. */
const isMachine = (device: V2Device): boolean => device.kind === 'desktop' || device.kind === 'legacy'

/** The account's machines, as a relay can read them. A pending phone is no machine; an id the relay refuses is left out. */
export const machinesOf = (account: V2Account): string[] =>
  account.devices.filter((d) => isMachine(d) && d.phonePending === undefined && isCanvasDeviceId(d.id)).map((d) => d.id)

export interface RelayPassInput {
  readonly account: V2Account
  readonly device: V2Device
  /** The verified session token the pass was asked with. */
  readonly claims: V2Claims
  /** The sign-in that session continues (v2-accounts.ts · V2Session.sitting). */
  readonly sitting: string
  readonly ask: RelayPassAsk
  readonly nodes: ReadonlySet<string>
  readonly now: number
  readonly jti: string
  readonly kid: string
}

export type RelayPassBuilt = { readonly ok: true; readonly claims: V2RelayPassClaims } | { readonly ok: false; readonly reason: RelayPassRefusal }

/** The claims of a pass, or why none. Pure: the route reads the request, this decides. */
export function relayPassClaims(input: RelayPassInput): RelayPassBuilt {
  const { account, device, claims, ask, now } = input
  if (!input.nodes.has(ask.node)) return { ok: false, reason: 'unknown_relay' }
  if (ask.role === 'line' && claims.via === 'console') return { ok: false, reason: 'console_scope' }
  if (ask.role === 'line' && !isMachine(device)) return { ok: false, reason: 'not_machine' }
  // The relay names a line, and checks every pass, as @account/desktop/<device id>.
  if (!isCanvasName(canvasName(account.username, device.id))) return { ok: false, reason: 'bad_device' }
  const exp = Math.min(now + RELAY_PASS_TTL_MS, claims.exp)
  if (exp <= now) return { ok: false, reason: 'expired' }
  return {
    ok: true,
    claims: {
      sub: account.username,
      dev: device.id,
      dn: device.name,
      scope: 'relay',
      aud: `relay:${ask.node}`,
      role: ask.role,
      // A sandbox reaches no other machine of the account (v2-canvas-relay.ts · callerOf): its pass names itself alone.
      mach: isSandbox(device) ? [device.id] : machinesOf(account),
      sid: input.sitting,
      iat: now,
      exp,
      jti: input.jti,
      kid: input.kid
    }
  }
}
