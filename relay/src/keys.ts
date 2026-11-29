import { createHash, createPublicKey, type KeyObject } from 'node:crypto'
import { readJwk, type PublicJwk } from './config-values'
import { PASS_SKEW_MS } from './pass'

/**
 * THE KEYS A PASS MAY BE SIGNED WITH, AND THE IDS NO PASS MAY NAME ANY MORE.
 *
 * Pinned keys come from the config and are never dropped. The registry's keys
 * document (`registry.keysUrl`) adds to them and carries the two lists only
 * the registry can know: revoked ids (devices, sittings, token ids — the same
 * list /v2/keys has always published) and retired accounts, as the digests
 * the registry already keeps them under, so no deleted name travels.
 *
 * It is read on a poll (`registry.pollSeconds`), and once more — at most once
 * a minute — when a pass names a key this relay has not seen, which is how a
 * rotation reaches a relay before its next poll. A fetch that fails keeps the
 * last good document: a network blip must not forget every revocation.
 *
 * NOR MAY AN OLD LIST BE BELIEVED FOR EVER. With a keys url, the ring is
 * `fresh` only once a document has arrived and while the newest is younger
 * than `maxStaleMs`; a ring that is not fresh refuses every pass (pass.ts), so
 * a relay cut off from its registry stops admitting rather than admitting the
 * revoked. Asking whether it is fresh, when it is not, is also asking the
 * registry again — at most once a minute, the same budget as an unknown kid.
 * A ring with no keys url has no list to wait for; the config allows that only
 * when it says so (registry.allowNoRevocations).
 *
 * THE RELAY FEED (GET /v2/relay/keys, registry/src/v2-relay-pass.ts) is the
 * same shape with three more members, and is what a production relay reads
 * (`requireFeed`, from registry.legacyKeysDocument: false):
 *
 *   complete   false means the registry could not publish the whole window of
 *              revocations, withdrew its key, and sent only the newest ids.
 *              Partial is not a list: the ring is WITHDRAWN — fresh() is
 *              false, so no pass is let in, pinned key or not, and every held
 *              line ends — until a whole feed comes. Refused in either mode.
 *   at         when the registry wrote it (its ms). Refused when older than
 *              FEED_MAX_AGE_MS on arrival (a cache, a replay), further ahead
 *              than the skew the relay forgives, or older than a feed already
 *              taken (a rollback). In either mode, when it is there.
 *   windowMs   how long an id stays in it; must be a positive number.
 *
 * A requireFeed ring takes nothing else: a document without `complete: true`,
 * `at` and `windowMs` is not a feed (/v2/keys, a captive portal, a proxy's
 * page), however well formed. A refused document keeps the last good list and
 * lets it age, so a run of them ends in fail-closed at maxStaleMs.
 *
 * Both older shapes are read without requireFeed: the registry's own
 * `{ jwk, revoked }`, and `{ keys: [...], revoked, retired }`. A key without
 * a `kid` is known by its RFC 7638 thumbprint.
 */

export const REFETCH_MIN_MS = 60_000
export const KEYS_FETCH_TIMEOUT_MS = 5_000
export const KEYS_DOC_MAX_BYTES = 1024 * 1024
/** registry.maxStaleSeconds' default, in ms. */
export const KEYS_MAX_STALE_MS = 600_000
/**
 * The oldest a feed may be when it arrives, by `at` against this relay's
 * clock: the skew the relay forgives, and room for the registry's own cache
 * (2 s) and a slow fetch. Anything older came from a cache or a replay.
 */
export const FEED_MAX_AGE_MS = PASS_SKEW_MS + 30_000
const REVOKED_MAX = 200_000
const DIGEST = /^[0-9a-f]{64}$/

export interface KeysDocument {
  readonly keys: readonly PublicJwk[]
  readonly revoked: readonly string[]
  readonly retired: readonly string[]
  /** The relay feed's own members; null when the document does not carry them (the older shapes). */
  readonly complete: boolean | null
  readonly at: number | null
  readonly windowMs: number | null
}

export interface KeyRingStatus {
  readonly pinned: number
  readonly fetched: number
  readonly revoked: number
  readonly retired: number
  /** When the last good document arrived, by this relay's clock. */
  readonly fetchedAt: number | null
  /** Is the revocation list recent enough to admit anyone on? Always, without a keys url. */
  readonly fresh: boolean
  readonly maxStaleMs: number
  /** The registry said its last feed was incomplete: nothing is admitted until a whole one comes. */
  readonly withdrawn: boolean
  /** `at` of the last feed taken (the registry's clock), and the window it said it covers. */
  readonly feedAt: number | null
  readonly windowMs: number | null
  readonly lastError: string | null
  /** The registry's clock minus this one's, from the last answer's Date header. */
  readonly skewMs: number | null
  readonly fetches: number
}

export interface KeyRing {
  key(kid: string): KeyObject | null
  /** A pass named a key this relay does not know: refetch, if a refetch is due. */
  missing(kid: string): void
  revoked(): ReadonlySet<string>
  retired(): ReadonlySet<string>
  /**
   * Recent enough to believe? False refuses every pass. When false, the
   * registry is asked again (at most once a minute).
   */
  fresh(): boolean
  /** Fetch the document now. True when a good one arrived. */
  refresh(): Promise<boolean>
  /** The fetch in flight, if any, has finished. */
  settled(): Promise<void>
  start(): void
  stop(): void
  status(): KeyRingStatus
}

export interface KeyRingOptions {
  readonly pinned: readonly PublicJwk[]
  readonly keysUrl: string | null
  readonly pollMs: number
  readonly refetchMinMs?: number
  /** A document older than this is not believed (KEYS_MAX_STALE_MS). */
  readonly maxStaleMs?: number
  /** Take only a whole, dated relay feed (GET /v2/relay/keys). Off: the older shapes too. */
  readonly requireFeed?: boolean
  /** FEED_MAX_AGE_MS, for a test. */
  readonly maxFeedAgeMs?: number
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly log?: (message: string) => void
}

/** RFC 7638: the SHA-256 of the required members, in order, as base64url. */
export const thumbprintOf = (jwk: PublicJwk): string =>
  createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x })).digest('base64url')

/** The name a pass uses for this key: its own `kid`, or its thumbprint. */
export const kidOf = (jwk: PublicJwk): string => (typeof jwk.kid === 'string' ? jwk.kid : thumbprintOf(jwk))

/** Every key under each name it answers to: its kid and its thumbprint. */
const indexKeys = (jwks: readonly PublicJwk[]): ReadonlyMap<string, KeyObject> =>
  new Map(
    jwks.flatMap((jwk) => {
      const key = createPublicKey({ key: jwk as never, format: 'jwk' })
      return [...new Set([kidOf(jwk), thumbprintOf(jwk)])].map((name) => [name, key] as const)
    })
  )

/** The document, or null when it is not one. Bad keys are skipped, not fatal. */
export function parseKeysDocument(body: unknown): KeysDocument | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const doc = body as Record<string, unknown>
  const offered = [...(doc.jwk === undefined ? [] : [doc.jwk]), ...(Array.isArray(doc.keys) ? doc.keys : [])]
  const keys = offered.flatMap((one, index) => {
    const read = readJwk(one, `keys[${index}]`)
    return read.ok ? [read.value] : []
  })
  if (!Array.isArray(doc.revoked) || doc.revoked.length > REVOKED_MAX) return null
  const revoked = doc.revoked.filter((id): id is string => typeof id === 'string' && id !== '')
  const retired = Array.isArray(doc.retired) ? doc.retired.filter((one): one is string => typeof one === 'string' && DIGEST.test(one)) : []
  // The feed's own members: absent is the older shape, present and wrong is no document at all.
  if (doc.complete !== undefined && typeof doc.complete !== 'boolean') return null
  const time = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value > 0
  if (doc.at !== undefined && !time(doc.at)) return null
  if (doc.windowMs !== undefined && !time(doc.windowMs)) return null
  return {
    keys,
    revoked,
    retired,
    complete: (doc.complete as boolean | undefined) ?? null,
    at: (doc.at as number | undefined) ?? null,
    windowMs: (doc.windowMs as number | undefined) ?? null
  }
}

/** Why this document's date cannot be believed, or null when it can (or it has none, in the older shapes). */
function dateRefusal(doc: KeysDocument, input: { lastAt: number | null; now: number; maxAgeMs: number }): string | null {
  if (doc.at === null) return null
  if (input.lastAt !== null && doc.at < input.lastAt) return `the feed is older than one already read (at ${doc.at} < ${input.lastAt}): a replay or a stale cache`
  if (input.now - doc.at > input.maxAgeMs) return `the feed is ${input.now - doc.at} ms old on arrival, more than ${input.maxAgeMs}: a stale cache or a replay`
  if (doc.at - input.now > PASS_SKEW_MS) return `the feed is dated ${doc.at - input.now} ms in the future, more than the ${PASS_SKEW_MS} ms skew forgiven`
  return null
}

const NOT_A_FEED =
  'the keys url did not answer a whole relay feed ({ keys, revoked, complete: true, windowMs, at }): point registry.keysUrl at /v2/relay/keys'
const WITHDRAWN = 'the registry says its revocation feed is incomplete and has withdrawn its key: every pass is refused until a whole feed comes'

interface Fetched {
  readonly keys: ReadonlyMap<string, KeyObject>
  readonly count: number
  readonly revoked: ReadonlySet<string>
  readonly retired: ReadonlySet<string>
  readonly at: number
}

export function createKeyRing(options: KeyRingOptions): KeyRing {
  const now = options.now ?? Date.now
  const log = options.log ?? ((): void => undefined)
  const fetcher = options.fetch ?? fetch
  const refetchMinMs = options.refetchMinMs ?? REFETCH_MIN_MS
  const maxStaleMs = options.maxStaleMs ?? KEYS_MAX_STALE_MS
  const maxFeedAgeMs = options.maxFeedAgeMs ?? FEED_MAX_AGE_MS
  const requireFeed = options.requireFeed ?? false
  const timeoutMs = options.timeoutMs ?? KEYS_FETCH_TIMEOUT_MS
  const pinned = indexKeys(options.pinned)
  let fetched: Fetched | null = null
  /** The last feed said it was incomplete: nothing stands until a whole one comes. */
  let withdrawn = false
  /** `at` of the newest feed taken, so an older one is never taken after it. */
  let lastAt: number | null = null
  let windowMs: number | null = null
  let lastError: string | null = null
  let skewMs: number | null = null
  let fetches = 0
  let inFlight: Promise<boolean> | null = null
  /** The last fetch asked for out of turn (an unknown kid, a stale list): at most one a minute. */
  let lastAskAt: number | null = null
  let timer: NodeJS.Timeout | null = null

  const download = async (url: string): Promise<KeysDocument> => {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    })
    const date = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(date)) skewMs = date - now()
    if (!response.ok) throw new Error(`the keys url answered ${response.status}`)
    // Said too large before a byte of it is read, when the answer says how large it is.
    if (Number(response.headers.get('content-length') ?? '0') > KEYS_DOC_MAX_BYTES) throw new Error('the keys document is larger than 1 MiB')
    const text = await response.text()
    if (Buffer.byteLength(text) > KEYS_DOC_MAX_BYTES) throw new Error('the keys document is larger than 1 MiB')
    const doc = parseKeysDocument(JSON.parse(text))
    if (doc === null) throw new Error('the keys url did not answer a keys document ({ jwk | keys, revoked })')
    return doc
  }

  const refresh = (): Promise<boolean> => {
    const url = options.keysUrl
    if (url === null) return Promise.resolve(false)
    if (inFlight !== null) return inFlight
    fetches += 1
    const attempt = download(url)
      .then((doc) => {
        const at = now()
        const undated = dateRefusal(doc, { lastAt, now: at, maxAgeMs: maxFeedAgeMs })
        if (undated !== null) throw new Error(undated)
        if (doc.at !== null) lastAt = doc.at
        if (doc.complete === false) {
          // Partial is not a list. What it does say is kept — the newest ids taken back count
          // against any pass already held — but nothing stands until a whole feed comes.
          if (!withdrawn) log(`keys: ${WITHDRAWN}`)
          withdrawn = true
          if (fetched !== null) fetched = { ...fetched, revoked: new Set([...fetched.revoked, ...doc.revoked]) }
          lastError = WITHDRAWN
          return false
        }
        if (requireFeed && (doc.complete !== true || doc.at === null || doc.windowMs === null)) throw new Error(NOT_A_FEED)
        fetched = { keys: indexKeys(doc.keys), count: doc.keys.length, revoked: new Set(doc.revoked), retired: new Set(doc.retired), at }
        if (withdrawn) log('keys: a whole revocation feed again; passes are admitted')
        withdrawn = false
        windowMs = doc.windowMs
        lastError = null
        return true
      })
      .catch((error: unknown) => {
        lastError = error instanceof Error ? error.message : String(error)
        log(`keys: refresh failed, keeping the last good list (${lastError})`)
        return false
      })
      .finally(() => {
        inFlight = null
      })
    inFlight = attempt
    return attempt
  }

  const empty: ReadonlySet<string> = new Set()

  /** Fetch out of turn, unless one is under way or the last was less than a minute ago. */
  const askAgain = (why: string): void => {
    if (options.keysUrl === null || inFlight !== null) return
    const at = now()
    if (lastAskAt !== null && at - lastAskAt < refetchMinMs) return
    lastAskAt = at
    log(`keys: ${why}, refetching`)
    void refresh()
  }

  const isFresh = (): boolean => options.keysUrl === null || (!withdrawn && fetched !== null && now() - fetched.at <= maxStaleMs)

  return {
    key: (kid) => pinned.get(kid) ?? fetched?.keys.get(kid) ?? null,
    missing: (kid) => askAgain(`a pass named kid ${JSON.stringify(kid.slice(0, 64))}`),
    revoked: () => fetched?.revoked ?? empty,
    retired: () => fetched?.retired ?? empty,
    fresh: () => {
      if (isFresh()) return true
      askAgain(
        withdrawn
          ? 'the revocation feed is incomplete; every pass is refused'
          : fetched === null
            ? 'no revocation list has arrived yet; every pass is refused'
            : 'the revocation list is stale; every pass is refused'
      )
      return false
    },
    refresh,
    settled: async () => {
      if (inFlight !== null) await inFlight
    },
    start: () => {
      if (options.keysUrl === null || timer !== null) return
      void refresh()
      timer = setInterval(() => void refresh(), options.pollMs)
      timer.unref?.()
    },
    stop: () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    },
    status: () => ({
      pinned: options.pinned.length,
      fetched: fetched?.count ?? 0,
      revoked: fetched?.revoked.size ?? 0,
      retired: fetched?.retired.size ?? 0,
      fetchedAt: fetched?.at ?? null,
      fresh: isFresh(),
      maxStaleMs,
      withdrawn,
      feedAt: lastAt,
      windowMs,
      lastError,
      skewMs,
      fetches
    })
  }
}
