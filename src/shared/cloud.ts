/**
 * COOKREW CLOUD: THE OFFICIAL PROVIDER (owner 2026-11-29). One official
 * server (Solis-Core, on the account `cookrew-cloud`) offers every Cookrew
 * user, as an option, two things:
 *
 *   MODELS     an official gateway at MODELS_ORIGIN. A user's device holds a
 *              registry-signed MODEL PASS (scope 'models') as its provider
 *              key; the gateway checks it, allows only OFFICIAL_MODELS, and
 *              forwards to the upstream (连连智枢 / RouterBrain, 51kik.com)
 *              with that user's OWN upstream sub-key, which carries the
 *              user's daily credit cap. The upstream key never leaves the
 *              gateway; the official subscription logins on the server are
 *              never offered to anyone.
 *   SANDBOXES  a user orders a sandbox; the registry queues the order; the
 *              official server takes it, starts a microVM, and has the
 *              registry mint a join code FOR THE ORDERING USER'S ACCOUNT.
 *              The VM joins as that user's own sandbox device, hosted by the
 *              provider (sandbox.hostedBy). It uses official models through
 *              its own model pass, never the server's Magpie.
 *
 * This file is the contract the registry, the gateway (gateway/) and the app
 * build against. Pure data and parsers: no I/O.
 */

/** The account that runs the official server. */
export const OFFICIAL_PROVIDER_ACCOUNT = 'cookrew-cloud'

/** Where the official model gateway answers (OpenAI-compatible under /v1, Anthropic-compatible under /anthropic). */
export const MODELS_ORIGIN = 'https://models.cookrew.dev'

/** The provider id a device's Magpie knows the gateway by, and the model ids it shows: `cookrew/<model>`. */
export const MODELS_PROVIDER_ID = 'cookrew'
export const MODELS_PROVIDER_NAME = 'Cookrew Cloud'

/** The models offered, as the upstream names them. Opened one at a time (owner 2026-11-29: DeepSeek first). */
export const OFFICIAL_MODELS: readonly string[] = ['DeepSeek-V4.1-Flash-HS']

/**
 * LIMITS (owner 2026-11-29: "按你的来"). Upstream credits: 1 CNY = 1,000,000
 * credits, 1 USD = 7,000,000 (51kik.com recharge rates, read 2026-11-29).
 */
export const CREDITS_PER_CNY = 1_000_000
/** Per user per day: about 2 USD. Enforced by the upstream on the user's sub-key (creditResetInterval daily). */
export const USER_DAILY_CREDIT = 14_000_000
/** All users together per day: the gateway refuses new requests past it. The official balance was about ¥759 on 2026-11-29. */
export const GLOBAL_DAILY_CREDIT = 100 * CREDITS_PER_CNY
/** Sandboxes: one at a time per user, a day each; the server takes at most SANDBOX_CAPACITY at once. */
export const USER_SANDBOXES_AT_ONCE = 1
export const SANDBOX_LIFETIME_MS = 24 * 60 * 60 * 1000
export const SANDBOX_CAPACITY = 4

/**
 * HOW LONG A TAKEN ORDER MAY TAKE TO BE READY, from the order taken (state
 * starting) to its agent started (state.json `ready`, after the boot's agentStep).
 * The provider fails it then (provider-host.ts · SETUP_FOR_MS), and the registry
 * a little after, should the provider not say so (registry · sweep).
 *
 * THE RULE (owner 2026-12-20: by the median of real opens): max(median × 3, p95 × 1.5).
 * THE DATA: the live registry's cloud-sandboxes.json read 2026-12-20 18:3x, 19 orders.
 *   · order → ready, the two ready orders (updatedAt − createdAt): 6.8 s, 6.5 s, so
 *     join → ready about 6.5 s (ready − codeAt: 6.7 s, 6.4 s).
 *   · order → its microVM up (codeAt − createdAt), 17 orders: 0.1 s ×14, 0.4, 0.7, 26.1 s.
 *   · each order's open, estimated as microVM up + 6.55 s: median 6.65 s, p95 32.65 s
 *     (the 26.1 s cold start). max(6.65 × 3, 32.65 × 1.5) = max(19.95, 48.98) ≈ 50 s.
 * Was 15 minutes. Orders now keep readyAt and their boot's step times (registry ·
 * StoredOrder); scripts/sandbox-open-times.mjs reads them and answers the rule again.
 * A boot that cannot make this is a boot to make faster, not a reason to raise it.
 */
export const SANDBOX_SETUP_FOR_MS = 50_000

/**
 * A model pass lives a day (security review 2026-11-29): the app renews it once
 * less than a quarter of its life is left (six hours). Short, so a revoked jti
 * need be kept only until its own exp, and the revocation list is bounded by
 * the passes alive at once.
 */
export const MODEL_PASS_TTL_MS = 24 * 60 * 60 * 1000

/**
 * THE MODEL PASS: the registry's existing two-part token,
 * base64url(claims).base64url(Ed25519 signature), signed with the same key as
 * device passes. Verified against MODEL_KEYS_PATH, NOT /v2/keys: model-pass
 * revocations are their own bounded list, so they never grow the list every
 * machine reads.
 */
export interface ModelPassClaims {
  readonly scope: 'models'
  readonly aud: 'cookrew-models'
  /** The user's username. */
  readonly sub: string
  /** The device it was minted for. */
  readonly dev: string
  readonly jti: string
  /**
   * Whole SECONDS since the epoch (integers; a fraction is refused). Unlike the
   * registry's other passes, which count milliseconds. exp − iat is at most a day.
   */
  readonly iat: number
  readonly exp: number
  /** The signing key: the RFC 7638 thumbprint of the jwk MODEL_KEYS_PATH publishes. */
  readonly kid: string
}

/** GET <registry>/v2/keys/models: the key model passes are signed with, and every model pass taken back that has not expired. */
export const MODEL_KEYS_PATH = '/v2/keys/models'
/** The registry mints no new pass while live and revoked passes together reach this; a reader may refuse a longer list. */
export const MODEL_KEYS_MAX_ENTRIES = 20_000

export interface ModelKeys {
  readonly kid: string
  readonly jwk: Record<string, unknown>
  /** `exp` in seconds, as on the pass: drop an entry once it has passed. */
  readonly revoked: readonly { readonly jti: string; readonly exp: number }[]
}

/** POST /v2/me/official-models → 201. GET /v2/me/official-models → 200 the same without `pass` (null when none). */
export interface ModelPassAnswer {
  readonly pass: string
  readonly exp: number
  readonly origin: string
  readonly providerId: string
  readonly models: readonly string[]
  readonly dailyCredit: number
}

/** GET <MODELS_ORIGIN>/cookrew/usage with the pass as bearer: what the user's own sub-key has spent today. */
export interface ModelUsage {
  readonly usedCredit: number
  readonly dailyCredit: number
  /** The gateway is past GLOBAL_DAILY_CREDIT: every user waits for tomorrow (UTC+8 midnight, the upstream's reset). */
  readonly paused: boolean
}

/** Refusals the gateway answers, as `{ error, message }` with these codes. */
export type GatewayRefusal = 'unauthenticated' | 'model_not_offered' | 'user_daily_limit' | 'global_daily_limit' | 'rate_limited' | 'upstream_unavailable'

/* ── sandboxes ───────────────────────────────────────────────────────────── */

/** The official server's sandbox offer, as GET /v2/providers lists it. */
export interface ProviderOffer {
  readonly account: string
  readonly deviceId: string
  readonly name: string
  readonly official: boolean
  readonly online: boolean
  readonly sandboxes: { readonly capacity: number; readonly free: number; readonly lifetimeMs: number } | null
  readonly models: { readonly origin: string; readonly models: readonly string[] } | null
}

export const ORDER_STATES = ['queued', 'starting', 'joined', 'ready', 'failed', 'ending', 'ended'] as const
export type OrderState = (typeof ORDER_STATES)[number]

/** One sandbox order, as both the user (GET /v2/me/cloud-sandboxes) and the provider (its order feed) see it. */
export interface SandboxOrder {
  readonly id: string
  /** The ordering user. */
  readonly user: string
  readonly provider: { readonly account: string; readonly deviceId: string }
  readonly name: string
  readonly firstTask: string | null
  readonly state: OrderState
  /** The sandbox device in the user's account, once it joined. */
  readonly deviceId: string | null
  /** A sentence for a person; capped at 200 characters, never a secret. */
  readonly error: string | null
  readonly createdAt: number
  readonly endsAt: number
}

/**
 * The mark a provider-hosted sandbox device carries in the USER's account, next
 * to `sandbox: { by, at }` (`by` is then the provider's device id, a device of
 * ANOTHER account): which account hosts it and which order made it.
 */
export interface HostedMark {
  readonly account: string
  readonly orderId: string
}

/* ── registry routes (errors are { error, message } as everywhere in /v2) ───

USER (any signed-in device; sandbox devices may use the official-models routes
for their own account, but may not order sandboxes):
  POST   /v2/me/official-models            {} → 201 ModelPassAnswer. One live pass per device: a new one revokes
                                           the device's previous jti. 10 an hour per device. 403 sandbox_device
                                           never (a sandbox's own pass is the point); 503 not_offered when no
                                           official provider offers models; 503 passes_full at MODEL_KEYS_MAX_ENTRIES.
  GET    /v2/keys/models                   → 200 ModelKeys, public: what the gateway verifies passes against.
  GET    /v2/me/official-models            → 200 { active: boolean, exp: number|null, origin, providerId, models, dailyCredit }
  DELETE /v2/me/official-models            → 204, this device's pass revoked (its jti published on /v2/keys/models).
  GET    /v2/providers                     → 200 { providers: ProviderOffer[] }
  POST   /v2/me/cloud-sandboxes            { provider: <deviceId>, name?, firstTask? } → 201 SandboxOrder (queued).
                                           409 limit (USER_SANDBOXES_AT_ONCE live), 503 full (no free capacity),
                                           404 not_found (no such offering provider), 403 sandbox_device.
  GET    /v2/me/cloud-sandboxes            → 200 { orders: SandboxOrder[] } newest first, at most 20.
  DELETE /v2/me/cloud-sandboxes/:id        → 202 SandboxOrder (ending). Ended orders: 204.

PROVIDER (a proved machine — machine === true, not a sandbox — of an account the
registry's config names as a provider (--providers; OFFICIAL_PROVIDER_ACCOUNT by default), AND one of that
account's device ids provisioned by --provider-devices; else 403 not_provider. Every configured provider name is
reserved: no sign-up may claim it. The official provider's capacity is held to the registry's own maximum
(SANDBOX_CAPACITY by default) whatever its offer says; an order queued 10 minutes without being taken fails):
  PUT    /v2/provider/offer                { sandboxes: { capacity, lifetimeMs } | null, models: { origin, models } | null } → 200 ProviderOffer
  GET    /v2/provider/orders?wait=<s≤25>   → 200 { orders: SandboxOrder[] } this device's live orders
                                           (queued|starting|joined|ready|ending); long-polls until one changes.
  POST   /v2/provider/orders/:id/state     { state: 'starting'|'ready'|'failed'|'ended', error? } → 200 SandboxOrder.
                                           Allowed moves: queued→starting, joined→ready, any live→failed,
                                           ending→ended. 409 bad_move otherwise.
  POST   /v2/provider/orders/:id/join-code {} → 201 { code, expiresAt }: a 'sandbox' join code for ORDER.USER's
                                           account, by = the provider's device, hostedBy { account, orderId }.
                                           Only in state starting; once per order (409 already).

REGISTRY DOES BY ITSELF:
  · redeeming that code (POST /v2/join) attaches a desktop device to order.user's account with
    sandbox: { by: <provider device id>, at, hostedBy: HostedMark }; sets order.deviceId, state joined.
  · an order reaching ended or failed revokes its device (if any), as DELETE /v2/me/sandboxes would.
  · an order past endsAt becomes ending; an ending order whose provider has not said ended in 5 minutes
    is ended by the registry (device revoked).
  · the provider account learns nothing of the user's account but the username, the order and the
    device id; the user's other devices and data are never on any provider answer.
*/

/* ── parsers (untrusted input on every side) ─────────────────────────────── */

const isString = (v: unknown, max = 256): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

export function isOrderState(v: unknown): v is OrderState {
  return typeof v === 'string' && (ORDER_STATES as readonly string[]).includes(v)
}

/** A sentence from another party, made safe to show: control characters out, 200 characters at most. */
export function shownSentence(v: unknown): string | null {
  if (typeof v !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()
  return clean === '' ? null : clean.slice(0, 200)
}

export function parseSandboxOrder(raw: unknown): SandboxOrder | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const provider = o.provider as Record<string, unknown> | undefined
  if (!isString(o.id, 64) || !isString(o.user, 64) || !provider || !isString(provider.account, 64) || !isString(provider.deviceId, 64)) return null
  if (!isString(o.name, 80) || !isOrderState(o.state) || !isCount(o.createdAt) || !isCount(o.endsAt)) return null
  return {
    id: o.id,
    user: o.user,
    provider: { account: provider.account, deviceId: provider.deviceId },
    name: o.name,
    firstTask: isString(o.firstTask, 2000) ? o.firstTask : null,
    state: o.state,
    deviceId: isString(o.deviceId, 64) ? o.deviceId : null,
    error: shownSentence(o.error),
    createdAt: o.createdAt,
    endsAt: o.endsAt
  }
}

export function parseModelPassAnswer(raw: unknown): ModelPassAnswer | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isString(o.pass, 4096) || !isCount(o.exp) || !isString(o.origin) || !isString(o.providerId, 64) || !isCount(o.dailyCredit)) return null
  if (!Array.isArray(o.models) || !o.models.every((m) => isString(m, 128))) return null
  return { pass: o.pass, exp: o.exp, origin: o.origin, providerId: o.providerId, models: o.models as string[], dailyCredit: o.dailyCredit }
}

/** GET MODEL_KEYS_PATH, read by the gateway: null when any part of it is not one, or it is longer than the cap. */
export function parseModelKeys(raw: unknown): ModelKeys | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isString(o.kid, 64) || typeof o.jwk !== 'object' || o.jwk === null || Array.isArray(o.jwk)) return null
  if (!Array.isArray(o.revoked) || o.revoked.length > MODEL_KEYS_MAX_ENTRIES) return null
  const revoked = o.revoked.map((r) => (typeof r === 'object' && r !== null ? (r as Record<string, unknown>) : {}))
  if (!revoked.every((r) => isString(r.jti, 64) && Number.isInteger(r.exp))) return null
  return { kid: o.kid, jwk: o.jwk as Record<string, unknown>, revoked: revoked.map((r) => ({ jti: r.jti as string, exp: r.exp as number })) }
}

export function parseModelUsage(raw: unknown): ModelUsage | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isCount(o.usedCredit) || !isCount(o.dailyCredit) || typeof o.paused !== 'boolean') return null
  return { usedCredit: o.usedCredit, dailyCredit: o.dailyCredit, paused: o.paused }
}

