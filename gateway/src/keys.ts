import { createPublicKey, type KeyObject } from 'node:crypto'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { silentLog, type Log } from './log'
import type { PassKeys } from './pass'

/**
 * THE REGISTRY'S KEYS AND ITS REVOKED LIST, as GET /v2/keys publishes them:
 * `{ jwk, revoked }` (or `{ keys: [...], revoked }`). Cached for `ttlMs`;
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
export const KEYS_DOC_MAX_BYTES = 1024 * 1024
const REVOKED_MAX = 500_000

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

const isEd25519 = (jwk: unknown): jwk is Record<string, unknown> => {
  if (typeof jwk !== 'object' || jwk === null) return false
  const key = jwk as Record<string, unknown>
  return key.kty === 'OKP' && key.crv === 'Ed25519' && typeof key.x === 'string' && key.x !== ''
}

const named = (jwk: Record<string, unknown>): readonly (readonly [string, KeyObject])[] => {
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x } as never, format: 'jwk' })
    const names = [typeof jwk.kid === 'string' && jwk.kid !== '' ? jwk.kid : null, jwkThumbprint(jwk)]
    return [...new Set(names.filter((name): name is string => name !== null))].map((name) => [name, key] as const)
  } catch {
    return []
  }
}

/** The document, or null when it is not one: no revoked list, or no Ed25519 key in it. */
export function parseKeysDocument(body: unknown): PassKeys | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const doc = body as Record<string, unknown>
  if (!Array.isArray(doc.revoked) || doc.revoked.length > REVOKED_MAX) return null
  const offered = [...(doc.jwk === undefined ? [] : [doc.jwk]), ...(Array.isArray(doc.keys) ? doc.keys : [])]
  const keys = new Map(offered.filter(isEd25519).flatMap(named))
  if (keys.size === 0) return null
  return { keys, revoked: new Set(doc.revoked.filter((id): id is string => typeof id === 'string' && id !== '')) }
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
    const doc = parseKeysDocument(JSON.parse(text))
    if (doc === null) throw new Error('the keys url did not answer a keys document')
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
