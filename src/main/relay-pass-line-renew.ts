/**
 * A LINE'S PASS, RENEWED IN PLACE — THE DESKTOP'S HALF OF THE WIRE.
 *
 *   POST <relay origin>/v2/canvas/link/<device>/pass
 *   Authorization: Bearer <the line pass the line stands on now>
 *   { "pass": "<the next line pass>" }           → 200 { ok: true, exp }
 *
 * The relay (relay/src/canvas.ts · renewal; gate-pass.ts · renewLine) re-seats
 * the line on the next pass: the same sockets, the same exchanges, a later
 * end. It takes only a later pass of the same account, device, node and
 * sitting, and a repeat of a request it already applied answers 200 again, so
 * a lost answer is safe to ask again. It takes one ask per line every 30 s.
 *
 * Both tokens on the wire are LINE PASSES for this relay: nothing here holds,
 * or could be handed, the account session. The answer is read to a verdict and
 * nothing else; `renewStep` says what each one means for the line, and
 * relay-pass-line.ts acts on it.
 */

export const renewPath = (deviceId: string): string => `/v2/canvas/link/${encodeURIComponent(deviceId)}/pass`
export const RENEW_TIMEOUT_MS = 15_000
/** `{ ok, exp }`, and a proxy's few bytes around it. */
export const RENEW_ANSWER_MAX = 4 * 1024
/** relay/src/canvas-policy.ts · RENEW_EVERY_MS: a refused ask is not answered sooner. */
export const RENEW_REFUSED_RETRY_MS = 30_000
/** No answer at all: the network, not the relay. Asked again soon; the relay's own limit says if too soon. */
export const RENEW_LOST_RETRY_MS = 10_000
const RETRY_AFTER_MIN_MS = 1_000
const RETRY_AFTER_MAX_MS = 60_000

export interface RenewCall {
  readonly url: string
  /** The pass the line stands on. */
  readonly bearer: string
  /** The pass it is to stand on next. */
  readonly pass: string
}

/** What came back: an answer, read; or none (`ok: false`), when nothing arrived to read. */
export type RenewAnswer =
  | { readonly ok: true; readonly status: number; readonly retryAfterMs: number | null; readonly exp: number | null }
  | { readonly ok: false }

export type RenewTransport = (call: RenewCall) => Promise<RenewAnswer>

/** `retry-after` in seconds, as a wait within bounds; null when there is none to read. */
const retryAfterOf = (raw: string | null): number | null => {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Number(raw.trim()) * 1000))
}

const expOf = (text: string): number | null => {
  if (text.length > RENEW_ANSWER_MAX) return null
  try {
    const body: unknown = JSON.parse(text)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    const { ok, exp } = body as Record<string, unknown>
    return ok === true && typeof exp === 'number' && Number.isFinite(exp) ? exp : null
  } catch {
    return null
  }
}

/** The renewal over fetch. Never follows a redirect: the passes go to this origin and no other. */
export const fetchRenewal =
  (fetchImpl: typeof fetch = fetch, timeoutMs: number = RENEW_TIMEOUT_MS): RenewTransport =>
  async (call) => {
    try {
      const response = await fetchImpl(call.url, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${call.bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ pass: call.pass }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const retryAfterMs = retryAfterOf(response.headers.get('retry-after'))
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined)
        return { ok: true, status: response.status, retryAfterMs, exp: null }
      }
      return { ok: true, status: 200, retryAfterMs, exp: expOf(await response.text()) }
    } catch {
      return { ok: false }
    }
  }

/**
 * What an answer means for the line.
 *
 *   applied      the line stands on the next pass now
 *   repeat       the same request again, after the wait: no answer, 429, or a relay hiccup
 *   remint       403 renewal_refused: that pass will not do; let it go, mint another, wait
 *   redial       401 / 409: the relay does not know this line on this pass; dial again
 *   unsupported  404: a relay from before renewals; redial before the pass runs out
 *   distrust     an answer this Mac will not act on (a 200 naming another exp, a 400/413)
 */
export type RenewStep =
  | { readonly do: 'applied' }
  | { readonly do: 'repeat'; readonly waitMs: number }
  | { readonly do: 'remint'; readonly waitMs: number }
  | { readonly do: 'redial' }
  | { readonly do: 'unsupported' }
  | { readonly do: 'distrust'; readonly waitMs: number }

export function renewStep(answer: RenewAnswer, nextExp: number): RenewStep {
  if (!answer.ok) return { do: 'repeat', waitMs: RENEW_LOST_RETRY_MS }
  const wait = answer.retryAfterMs ?? RENEW_REFUSED_RETRY_MS
  switch (answer.status) {
    case 200:
      // The relay answers the exp the line now stands on: it must be the pass offered, or it is not believed.
      return answer.exp === nextExp ? { do: 'applied' } : { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }
    case 429:
      return { do: 'repeat', waitMs: wait }
    case 403:
      return { do: 'remint', waitMs: RENEW_REFUSED_RETRY_MS }
    case 401:
    case 409:
      return { do: 'redial' }
    case 404:
      return { do: 'unsupported' }
    case 400:
    case 413:
      return { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }
    default:
      return { do: 'repeat', waitMs: wait }
  }
}
