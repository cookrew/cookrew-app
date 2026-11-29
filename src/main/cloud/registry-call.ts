import type { RegistryAnswer, RegistryCall } from '../../shared/cloud-registry'
export { refusalOf, saidNo, unreachedWords, type RegistryAnswer, type RegistryCall, type RegistryInit } from '../../shared/cloud-registry'

/**
 * ONE AUTHENTICATED CALL TO THE REGISTRY, ANSWERED WITH ITS STATUS (Cookrew
 * Cloud's routes tell 409 `limit` from 503 `full`, which account-v2's `authed`
 * flattens into one reason). Built over Accounts.authedResponse, so the
 * session token stays inside Accounts: what comes back is a status and a body.
 */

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
