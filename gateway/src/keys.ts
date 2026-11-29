import { createPublicKey } from 'node:crypto'
import { MODEL_KEYS_MAX_ENTRIES, parseModelKeys } from '../../src/shared/cloud'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { silentLog, type Log } from './log'
import type { PassKeys } from './pass'

/**
 * THE KEY MODEL PASSES ARE SIGNED WITH, AND THE ONES TAKEN BACK, as GET
 * /v2/keys/models publishes them (src/shared/cloud.ts · ModelKeys, read with
 * the contract's parseModelKeys): `{ kid, jwk, revoked: [{ jti, exp }] }`.
 * The kid must be the RFC 7638 thumbprint of the jwk, or the document is not
 * believed; a revoked entry is held until its exp (seconds) and dropped
 * after, when the pass it names could no longer verify anyway. Cached for `ttlMs`;
 * past that the cached copy is still used while a fresh one is fetched. A
 * fetch that fails keeps the last good document, but never past
 * `maxStaleMs`: an older revoked list is not believed, and every pass is
 * refused until a new one arrives (fail closed; the config holds it to ten
 * minutes at most). The document is read as a stream and dropped the moment
 * it passes `maxBytes`, never held whole first. Asking out of turn (an unknown key, a
 * failed fetch) happens at most once per `refetchMinMs`, so a stranger's
 * garbage cannot make the gateway hammer the registry.
 */

export const KEYS_FETCH_TIMEOUT_MS = 5_000
/** Room for MODEL_KEYS_MAX_ENTRIES revoked entries (a jti of up to 64 characters and an exp, ~100 bytes as JSON), and the key. */
export const KEYS_DOC_MAX_BYTES = MODEL_KEYS_MAX_ENTRIES * 128 + 16 * 1024

export interface KeyRingOptions {
  readonly url: string
  readonly ttlMs: number
  readonly maxStaleMs: number
  readonly refetchMinMs: number
  /** KEYS_DOC_MAX_BYTES by default. */
  readonly maxBytes?: number
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly log?: Log
}

export interface KeyRing {
  /** The keys to verify with now, or null when there is no list recent enough to believe. */
  current(): Promise<PassKeys | null>
  /** Ask the registry again (a pass named a key not held), unless that was done within refetchMinMs. */
  refetch(): Promise<PassKeys | null>
  /** The fetch in flight, if any, has finished. */
  settled(): Promise<void>
  /** Refresh every ttlMs on a clock of its own, so freshness does not wait on traffic. */
  start(): void
  stop(): void
}

/** A body read as a stream, given up the moment it passes `max` bytes. */
export async function readCapped(answer: Response, max: number): Promise<string> {
  if (Number(answer.headers.get('content-length') ?? '0') > max) throw new Error(`the keys document is larger than ${max} bytes`)
  const reader = answer.body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  const read = async (size: number, text: string): Promise<string> => {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    if (size + value.byteLength > max) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`the keys document is larger than ${max} bytes`)
    }
    return read(size + value.byteLength, text + decoder.decode(value, { stream: true }))
  }
  return read(0, '')
}

const isEd25519 = (jwk: Record<string, unknown>): boolean => jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.x === 'string' && jwk.x !== ''

/** The keys to verify with now, from a ModelKeys document; null when it is not one, or its kid is not its jwk's thumbprint. */
export function modelKeysOf(body: unknown, now: number): PassKeys | null {
  const doc = parseModelKeys(body)
  if (doc === null || !isEd25519(doc.jwk) || jwkThumbprint(doc.jwk) !== doc.kid) return null
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: doc.jwk.x } as never, format: 'jwk' })
    const seconds = Math.floor(now / 1000)
    return { keys: new Map([[doc.kid, key]]), revoked: new Set(doc.revoked.filter((entry) => entry.exp > seconds).map((entry) => entry.jti)) }
  } catch {
    return null
  }
}

export function createKeyRing(options: KeyRingOptions): KeyRing {
  const now = options.now ?? Date.now
  const fetcher = options.fetch ?? fetch
  const log = options.log ?? silentLog
  let held: { readonly keys: PassKeys; readonly at: number } | null = null
  let inFlight: Promise<void> | null = null
  let lastAskAt: number | null = null
  let timer: NodeJS.Timeout | null = null

  const download = async (): Promise<PassKeys> => {
    const answer = await fetcher(options.url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(KEYS_FETCH_TIMEOUT_MS) })
    if (!answer.ok) throw new Error(`the keys url answered ${answer.status}`)
    const text = await readCapped(answer, options.maxBytes ?? KEYS_DOC_MAX_BYTES)
    const doc = modelKeysOf(JSON.parse(text), now())
    if (doc === null) throw new Error('the keys url did not answer a model keys document whose kid is its key')
    return doc
  }

  /** One fetch at a time, and none sooner than refetchMinMs after the last. */
  const ask = (): Promise<void> => {
    if (inFlight !== null) return inFlight
    const at = now()
    if (lastAskAt !== null && at - lastAskAt < options.refetchMinMs) return Promise.resolve()
    lastAskAt = at
    inFlight = download()
      .then((keys) => {
        held = { keys, at: now() }
      })
      .catch((error: unknown) => {
        log({ ev: 'keys_fetch_failed', note: error instanceof Error ? error.message : 'unknown error' })
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  const believed = (): PassKeys | null => (held !== null && now() - held.at <= options.maxStaleMs ? held.keys : null)

  return {
    current: async () => {
      if (held === null || now() - held.at > options.maxStaleMs) {
        await ask()
        return believed()
      }
      if (now() - held.at > options.ttlMs) void ask()
      return held.keys
    },
    refetch: async () => {
      await ask()
      return believed()
    },
    settled: async () => {
      if (inFlight !== null) await inFlight
    },
    start: () => {
      if (timer !== null) return
      void ask()
      timer = setInterval(() => void ask(), options.ttlMs)
      timer.unref()
    },
    stop: () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    }
  }
}
