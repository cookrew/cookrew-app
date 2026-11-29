import { parseModelPassAnswer, parseModelUsage, type ModelUsage } from '../../shared/cloud'
import { sameIdentity, type CloudRecordStore, type PassIdentity } from './cloud-record'
import type { CloudProviderWriter } from './magpie-provider'
import { refusalOf, saidNo, unreachedWords, type RegistryCall } from './registry-call'
import { MODELS_WORDS, type CloudAnswer, type CloudModelsStatus } from '../../shared/cloud-words'

/**
 * COOKREW CLOUD MODELS ON THIS DEVICE (shared/cloud.ts · MODELS), as an option
 * the owner turns on and off, never on by itself.
 *
 *   enable    POST /v2/me/official-models → a pass, given to this device's
 *             Magpie as the `cookrew` provider (magpie-provider.ts)
 *   disable   the provider out of Magpie, then DELETE (the pass revoked); when
 *             cookrew.dev cannot be told, Turn off says so and tells it later
 *   renew     a pass lives 24 h: renewed once less than a quarter of its life
 *             is left, looked at on start and every hour
 *   usage     what the user's own upstream key spent today, from the gateway
 *
 * THE PASS BELONGS TO ONE REGISTRY, USERNAME AND DEVICE (security review M4):
 * the identity it was minted for is recorded (cloud-record.ts). Signed out,
 * another account, another registry: it is dropped, its Magpie entry removed,
 * and it is revoked where that can still be asked (else it ends by itself
 * within a day). An identity that changed while a pass was minted never gets
 * that pass installed.
 *
 * The pass lives in Magpie's providers.json and nowhere else: never in an
 * answer to a window, a log line or a command line.
 */

export const RENEW_EVERY_MS = 60 * 60 * 1000
/** The first look, once the account has loaded at start. */
export const RENEW_FIRST_MS = 30_000
const USAGE_MS = 10_000

export type { CloudAnswer, CloudModelsStatus }

export interface CloudModelsDeps {
  readonly registry: RegistryCall
  readonly writer: CloudProviderWriter
  readonly record: CloudRecordStore
  /** Who is signed in here, and at which registry; null when signed out. */
  identity(): PassIdentity | null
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
  /** The hourly look: a pass of another identity dropped, a revoke still owed told, a renewal when due. */
  tick(): Promise<void>
  /** The look at start and every hour; returns its stop. */
  start(): () => void
}

/** A pass's life from its own claims (base64url JSON, `iat` and `exp` in seconds); null when it cannot be read. */
function passLife(pass: string): { iat: number; exp: number } | null {
  try {
    const claims = JSON.parse(Buffer.from(pass.split('.')[0] ?? '', 'base64url').toString('utf8')) as { iat?: unknown; exp?: unknown }
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    return ok(claims.iat) && ok(claims.exp) && claims.exp > claims.iat ? { iat: claims.iat * 1000, exp: claims.exp * 1000 } : null
  } catch {
    return null
  }
}

/** When a pass is renewed: once less than a quarter of its life is left. Null when it cannot be read (renewed at once). */
export function passRenewsAt(pass: string): number | null {
  const life = passLife(pass)
  return life === null ? null : life.exp - (life.exp - life.iat) / 4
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

  /** The recorded pass is this identity's: anything else is never used. */
  const bound = (): boolean => sameIdentity(deps.record.read().owner, deps.identity())

  const owe = (where: { registry: string; deviceId: string }): void =>
    deps.record.write({ ...deps.record.read(), revoke: { registry: where.registry, deviceId: where.deviceId, at: deps.now() } })

  /** DELETE for this device's pass; true once cookrew.dev took it. */
  const revokeHere = async (): Promise<boolean> => {
    const sent = await deps.registry('/v2/me/official-models', { method: 'DELETE' }).catch(() => null)
    const done = sent !== null && sent.ok && (sent.status === 204 || sent.status === 200 || sent.status === 404)
    if (!done) console.error(`[cookrew] cloud models: this device’s pass could not be revoked at cookrew.dev (${sent === null ? 'no answer' : sent.ok ? `http ${sent.status}` : sent.reason}); told again later`)
    return done
  }

  /** A revoke still owed, told while that registry and device are signed in here. */
  const tellOwed = async (): Promise<void> => {
    const owed = deps.record.read().revoke
    const me = deps.identity()
    if (owed === null || me === null || me.registry !== owed.registry || me.deviceId !== owed.deviceId) return
    if (await revokeHere()) deps.record.write({ ...deps.record.read(), revoke: null })
  }

  /** A pass of another identity (or of none): its entry removed, its revoke owed to where it was minted. */
  const dropForeign = async (): Promise<void> => {
    const owner = deps.record.read().owner
    if (owner === null || bound()) return
    console.error('[cookrew] cloud models: the pass here was minted for another account, registry or device; dropped')
    await deps.writer.remove().catch(() => undefined)
    deps.record.write({ ...deps.record.read(), owner: null })
    owe(owner)
    void deps.catalogChanged()
  }

  const status = (): CloudModelsStatus => {
    if (!bound()) {
      if (deps.record.read().owner !== null) void serial(dropForeign)
      return OFF
    }
    const held = deps.writer.read()
    if (held === null || held.pass === null) return OFF
    return { on: true, models: held.models, renewsAt: passRenewsAt(held.pass) }
  }

  /** A pass minted and handed to Magpie: the one path enable and renew share. */
  const mint = async (): Promise<CloudAnswer<CloudModelsStatus>> => {
    await dropForeign()
    const asked = deps.identity()
    if (asked === null) return { ok: false, why: unreachedWords('no_account') }
    const sent = await deps.registry('/v2/me/official-models', { method: 'POST', body: {} })
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status !== 201) return { ok: false, why: mintRefusal(sent.status, sent.body) }
    const answer = parseModelPassAnswer(sent.body)
    if (answer === null) return { ok: false, why: MODELS_WORDS.unreadable }
    // Minted for whoever was signed in when it was asked: another identity now never gets it installed.
    if (!sameIdentity(asked, deps.identity())) {
      console.error('[cookrew] cloud models: the account changed while a pass was minted; it was not installed')
      owe(asked)
      return { ok: false, why: MODELS_WORDS.switched }
    }
    const written = await deps.writer.write({ origin: answer.origin, models: answer.models, pass: answer.pass })
    if (!written.ok) {
      // A pass no Magpie holds is a live credential for nothing: it goes.
      if (!(await revokeHere())) owe(asked)
      return { ok: false, why: written.why }
    }
    // A new pass revokes the device's previous one (shared/cloud.ts): nothing is owed for it any more.
    const owed = deps.record.read().revoke
    if (owed !== null && owed.registry === asked.registry && owed.deviceId === asked.deviceId) deps.record.write({ ...deps.record.read(), revoke: null })
    void deps.catalogChanged()
    return { ok: true, value: status() }
  }

  const disable = (): Promise<CloudAnswer<CloudModelsStatus>> =>
    serial(async () => {
      const owner = deps.record.read().owner ?? deps.identity()
      await deps.writer.remove()
      deps.record.write({ ...deps.record.read(), owner: null })
      void deps.catalogChanged()
      const told = await revokeHere()
      if (told || owner === null) return { ok: true, value: status() }
      owe(owner)
      return { ok: false, why: MODELS_WORDS.revokeLater }
    })

  const renewIfDue = (): Promise<'renewed' | 'fresh' | 'off' | 'failed'> =>
    serial(async () => {
      await dropForeign()
      if (!bound()) return 'off'
      const held = deps.writer.read()
      if (held === null || held.pass === null) return 'off'
      const at = passRenewsAt(held.pass)
      if (at !== null && deps.now() < at) return 'fresh'
      const renewed = await mint()
      if (!renewed.ok) console.error(`[cookrew] cloud models: the pass was not renewed: ${renewed.why}`)
      return renewed.ok ? 'renewed' : 'failed'
    })

  const usage = async (): Promise<CloudAnswer<ModelUsage>> => {
    if (!bound()) {
      await serial(dropForeign)
      return { ok: false, why: MODELS_WORDS.off }
    }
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

  const tick = async (): Promise<void> => {
    await serial(dropForeign)
    await serial(tellOwed)
    await renewIfDue()
  }

  const start = (): (() => void) => {
    const look = (): void => void tick().catch(() => undefined)
    const first = setTimeout(look, RENEW_FIRST_MS)
    const hourly = setInterval(look, RENEW_EVERY_MS)
    first.unref?.()
    hourly.unref?.()
    return () => {
      clearTimeout(first)
      clearInterval(hourly)
    }
  }

  return { status, enable: () => serial(mint), disable, usage, renewIfDue, tick, start }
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
