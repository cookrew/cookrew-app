import { parseModelPassAnswer, parseModelUsage, type ModelUsage } from '../../shared/cloud'
import type { CloudProviderWriter } from './magpie-provider'
import { refusalOf, saidNo, unreachedWords, type RegistryCall } from './registry-call'
import { MODELS_WORDS, type CloudAnswer, type CloudModelsStatus } from '../../shared/cloud-words'

/**
 * COOKREW CLOUD MODELS ON THIS DEVICE (shared/cloud.ts · MODELS), as an option
 * the owner turns on and off, never on by itself.
 *
 *   enable    POST /v2/me/official-models → a pass, given to this device's
 *             Magpie as the `cookrew` provider (magpie-provider.ts)
 *   disable   the provider out of Magpie, then DELETE (the pass revoked)
 *   renew     a day before the pass ends: at start and every day after
 *   usage     what the user's own upstream key spent today, from the gateway
 *
 * The pass lives in Magpie's providers.json and nowhere else: never in an
 * answer to a window, a log line or a command line.
 */

export const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000
export const RENEW_EVERY_MS = 24 * 60 * 60 * 1000
/** The first look, once the account has loaded at start. */
export const RENEW_FIRST_MS = 30_000
const USAGE_MS = 10_000

export type { CloudAnswer, CloudModelsStatus }

export interface CloudModelsDeps {
  readonly registry: RegistryCall
  readonly writer: CloudProviderWriter
  /** Routing reads Magpie's catalog again (magpie-remote/catalog-refresh.ts). */
  catalogChanged(): unknown
  http(url: string, init?: RequestInit): Promise<Response>
  now(): number
}

export interface CloudModels {
  status(): CloudModelsStatus
  enable(): Promise<CloudAnswer<CloudModelsStatus>>
  disable(): Promise<CloudAnswer<CloudModelsStatus>>
  usage(): Promise<CloudAnswer<ModelUsage>>
  renewIfDue(): Promise<'renewed' | 'fresh' | 'off' | 'failed'>
  /** The renewal at start and every day; returns its stop. */
  start(): () => void
}

/** When a pass ends, from its own claims (base64url JSON, `exp` in seconds); null when it cannot be read. */
export function passExpiresAt(pass: string): number | null {
  try {
    const claims = JSON.parse(Buffer.from(pass.split('.')[0] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp) && claims.exp > 0 ? claims.exp * 1000 : null
  } catch {
    return null
  }
}

const OFF: CloudModelsStatus = { on: false, models: [], renewsAt: null }

export function createCloudModels(deps: CloudModelsDeps): CloudModels {
  /** One change at a time: an enable and a renewal at once would mint two passes, the first revoked by the second. */
  let lane: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lane.then(work, work)
    lane = next.catch(() => undefined)
    return next
  }

  const status = (): CloudModelsStatus => {
    const held = deps.writer.read()
    if (held === null || held.pass === null) return OFF
    const ends = passExpiresAt(held.pass)
    return { on: true, models: held.models, renewsAt: ends === null ? null : ends - RENEW_BEFORE_MS }
  }

  const revoke = async (): Promise<boolean> => {
    const sent = await deps.registry('/v2/me/official-models', { method: 'DELETE' })
    const done = sent.ok && (sent.status === 204 || sent.status === 200 || sent.status === 404)
    if (!done) console.error(`[cookrew] cloud models: this device’s pass could not be revoked at cookrew.dev (${sent.ok ? `http ${sent.status}` : sent.reason}); it ends by itself`)
    return done
  }

  /** A pass minted and handed to Magpie: the one path enable and renew share. */
  const mint = async (): Promise<CloudAnswer<CloudModelsStatus>> => {
    const sent = await deps.registry('/v2/me/official-models', { method: 'POST', body: {} })
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status !== 201) return { ok: false, why: mintRefusal(sent.status, sent.body) }
    const answer = parseModelPassAnswer(sent.body)
    if (answer === null) return { ok: false, why: MODELS_WORDS.unreadable }
    const written = await deps.writer.write({ origin: answer.origin, models: answer.models, pass: answer.pass })
    if (!written.ok) {
      // A pass no Magpie holds is a live credential for nothing: it goes.
      await revoke().catch(() => false)
      return { ok: false, why: written.why }
    }
    void deps.catalogChanged()
    return { ok: true, value: status() }
  }

  const disable = (): Promise<CloudAnswer<CloudModelsStatus>> =>
    serial(async () => {
      await deps.writer.remove()
      await revoke().catch(() => false)
      void deps.catalogChanged()
      return { ok: true, value: status() }
    })

  const renewIfDue = (): Promise<'renewed' | 'fresh' | 'off' | 'failed'> =>
    serial(async () => {
      const held = deps.writer.read()
      if (held === null || held.pass === null) return 'off'
      const ends = passExpiresAt(held.pass)
      if (ends !== null && ends - deps.now() > RENEW_BEFORE_MS) return 'fresh'
      const renewed = await mint()
      if (!renewed.ok) console.error(`[cookrew] cloud models: the pass was not renewed: ${renewed.why}`)
      return renewed.ok ? 'renewed' : 'failed'
    })

  const usage = async (): Promise<CloudAnswer<ModelUsage>> => {
    const held = deps.writer.read()
    if (held === null || held.pass === null) return { ok: false, why: MODELS_WORDS.off }
    let response: Response
    try {
      response = await deps.http(`${held.origin}/cookrew/usage`, { headers: { authorization: `Bearer ${held.pass}` }, signal: AbortSignal.timeout(USAGE_MS) })
    } catch {
      return { ok: false, why: MODELS_WORDS.gatewayDown }
    }
    const body = (await response.json().catch(() => null)) as unknown
    if (response.ok) {
      const used = parseModelUsage(body)
      return used === null ? { ok: false, why: MODELS_WORDS.unreadable } : { ok: true, value: used }
    }
    return { ok: false, why: usageRefusal(body) }
  }

  const start = (): (() => void) => {
    const tick = (): void => void renewIfDue().catch(() => undefined)
    const first = setTimeout(tick, RENEW_FIRST_MS)
    const daily = setInterval(tick, RENEW_EVERY_MS)
    first.unref?.()
    daily.unref?.()
    return () => {
      clearTimeout(first)
      clearInterval(daily)
    }
  }

  return { status, enable: () => serial(mint), disable, usage, renewIfDue, start }
}

function mintRefusal(status: number, body: unknown): string {
  const { code } = refusalOf(body)
  if (status === 503 || code === 'not_offered') return MODELS_WORDS.notOffered
  if (status === 429 || code === 'rate_limited') return MODELS_WORDS.tooMany
  return saidNo(status, body)
}

/** The gateway's refusal codes (shared/cloud.ts · GatewayRefusal), in this app's words; another, its own sentence. */
function usageRefusal(body: unknown): string {
  const { code, message } = refusalOf(body)
  if (code === 'unauthenticated') return MODELS_WORDS.passRefused
  if (code === 'global_daily_limit') return MODELS_WORDS.paused
  if (code === 'user_daily_limit') return MODELS_WORDS.limit
  return message ?? MODELS_WORDS.gatewayDown
}
