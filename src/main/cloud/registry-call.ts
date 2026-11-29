import { shownSentence } from '../../shared/cloud'
import { REGISTRY_WORDS } from '../../shared/cloud-words'

/**
 * ONE AUTHENTICATED CALL TO THE REGISTRY, ANSWERED WITH ITS STATUS (Cookrew
 * Cloud's routes tell 409 `limit` from 503 `full`, which account-v2's `authed`
 * flattens into one reason). Built over Accounts.authedResponse, so the
 * session token stays inside Accounts: what comes back is a status and a body.
 */

export type RegistryAnswer = { readonly ok: true; readonly status: number; readonly body: unknown } | { readonly ok: false; readonly reason: string }

export type RegistryCall = (pathname: string, init?: { readonly method?: string; readonly body?: unknown }) => Promise<RegistryAnswer>

type AuthedResponse = (pathname: string, init: RequestInit) => Promise<{ ok: true; response: Response } | { ok: false; reason: string }>

export function registryCallOver(authedResponse: AuthedResponse): RegistryCall {
  return async (pathname, init = {}) => {
    const sent = await authedResponse(pathname, {
      method: init.method ?? 'GET',
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
    }).catch((): { ok: false; reason: string } => ({ ok: false, reason: 'offline' }))
    if (!sent.ok) return { ok: false, reason: sent.reason }
    const text = await sent.response.text().catch(() => '')
    let body: unknown = null
    try {
      body = text === '' ? null : JSON.parse(text)
    } catch {
      body = null
    }
    return { ok: true, status: sent.response.status, body }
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
