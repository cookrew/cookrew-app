import { shownSentence } from '../../shared/cloud'
import { REGISTRY_WORDS } from '../../shared/cloud-words'

/**
 * ONE AUTHENTICATED CALL TO THE REGISTRY, ANSWERED WITH ITS STATUS (Cookrew
 * Cloud's routes tell 409 `limit` from 503 `full`, which account-v2's `authed`
 * flattens into one reason). Built over Accounts.authedResponse, so the
 * session token stays inside Accounts: what comes back is a status and a body.
 */

export type RegistryAnswer = { readonly ok: true; readonly status: number; readonly body: unknown } | { readonly ok: false; readonly reason: string }

export interface RegistryInit {
  readonly method?: string
  readonly body?: unknown
  /** The most of an answer read; past it the answer is `too_big` (security review M8). */
  readonly maxBytes?: number
  /** The whole request, its body included; past it the answer is `timeout`. */
  readonly timeoutMs?: number
}

export type RegistryCall = (pathname: string, init?: RegistryInit) => Promise<RegistryAnswer>

type AuthedResponse = (pathname: string, init: RequestInit) => Promise<{ ok: true; response: Response } | { ok: false; reason: string }>

export const REGISTRY_MAX_BYTES = 1024 * 1024
export const REGISTRY_TIMEOUT_MS = 30_000

class Late extends Error {}

/** The body as text, no more than maxBytes; null past them. */
async function capped(response: Response, maxBytes: number): Promise<string | null> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) return null
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

export function registryCallOver(authedResponse: AuthedResponse): RegistryCall {
  return async (pathname, init = {}) => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new Late())
      }, init.timeoutMs ?? REGISTRY_TIMEOUT_MS)
    })
    const work = (async (): Promise<RegistryAnswer> => {
      const sent = await authedResponse(pathname, {
        method: init.method ?? 'GET',
        signal: abort.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
      }).catch((): { ok: false; reason: string } => ({ ok: false, reason: 'offline' }))
      if (!sent.ok) return { ok: false, reason: sent.reason }
      const text = await capped(sent.response, init.maxBytes ?? REGISTRY_MAX_BYTES)
      if (text === null) return { ok: false, reason: 'too_big' }
      let body: unknown = null
      try {
        body = text === '' ? null : JSON.parse(text)
      } catch {
        body = null
      }
      return { ok: true, status: sent.response.status, body }
    })()
    try {
      return await Promise.race([work, late])
    } catch (error) {
      if (error instanceof Late) return { ok: false, reason: 'timeout' }
      return { ok: false, reason: 'offline' }
    } finally {
      clearTimeout(timer)
      abort.abort()
    }
  }
}

/** A refusal's `{ error, message }`: the code as sent, the sentence made safe to show. */
export function refusalOf(body: unknown): { code: string | null; message: string | null } {
  const o = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  return { code: typeof o.error === 'string' && o.error.length <= 64 ? o.error : null, message: shownSentence(o.message) }
}

/** Why the registry could not be asked at all, in this app's words. */
export function unreachedWords(reason: string): string {
  if (reason === 'no_account') return REGISTRY_WORDS.signedOut
  if (reason === 'session-expired') return REGISTRY_WORDS.expired
  return REGISTRY_WORDS.offline
}

/** A refusal this module has no words of its own for: the registry's sentence, else its code. */
export function saidNo(status: number, body: unknown): string {
  const { code, message } = refusalOf(body)
  if (status === 401 && (code === null || code === 'unauthenticated')) return REGISTRY_WORDS.expired
  return message ?? REGISTRY_WORDS.saidNo(code ?? `http ${status}`)
}
