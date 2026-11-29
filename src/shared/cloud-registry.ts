import { shownSentence } from './cloud'
import { REGISTRY_WORDS } from './cloud-words'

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
  return message ?? REGISTRY_WORDS.saidNo(shownSentence(code) ?? `http ${status}`)
}
