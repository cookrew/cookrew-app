import { consoleMayAskCloud } from './console-scope'
import { readJsonBody } from './http'
import { factorError } from './v2-factor-copy'
import { noContent, refuse, signedIn, v2Json, type Signed, type V2Context } from './v2-http'
import { refusedAsSandbox } from './v2-sandbox'
import { isProviderDevice, modelsOffered, offerView, offersOf, readOffer } from './v2-cloud'
import { ORDERS_LISTED_MAX, orderView } from './v2-cloud-orders'
import { MODELS_ORIGIN, MODELS_PROVIDER_ID, OFFICIAL_MODELS, USER_DAILY_CREDIT, shownSentence, type ModelKeys } from '../../src/shared/cloud'
import { parseBootTook } from '../../src/shared/sandbox'

/**
 * COOKREW CLOUD — THE ROUTES (src/shared/cloud.ts, "registry routes").
 *
 *   PUBLIC    /v2/keys/models          GET               the model passes taken back, for the gateway
 *   USER      /v2/me/official-models   POST GET DELETE   a device's model pass
 *             /v2/providers            GET               every offer
 *             /v2/me/cloud-sandboxes   POST GET          order one; my orders
 *             /v2/me/cloud-sandboxes/:id   DELETE        end it
 *   PROVIDER  /v2/provider/offer       PUT
 *             /v2/provider/orders      GET ?wait=<s≤25>  this machine's live orders, long-polled
 *             /v2/provider/orders/:id/state      POST
 *             /v2/provider/orders/:id/join-code  POST    a code for ORDER.USER's account
 *
 * Claimed ahead of `/v2/me`, which would swallow the user half. Any signed-in
 * device is a user here; a sandbox may hold its own model pass and read
 * offers, and orders nothing. A provider is a proved machine of a provider
 * account (v2-cloud.ts · isProviderDevice), refused 403 not_provider otherwise.
 * Every read turns the clock first, so an answer is never older than endsAt.
 */

const SMALL_BODY = 16 * 1024
const NAME_MAX = 80
const TASK_MAX = 2000
const WAIT_MAX_S = 25
const ORDER_ID = /^[A-Za-z0-9_-]{22}$/
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PROVIDER_STATES = ['starting', 'ready', 'failed', 'ended'] as const
type ProviderState = (typeof PROVIDER_STATES)[number]

const offerFields = { origin: MODELS_ORIGIN, providerId: MODELS_PROVIDER_ID, models: OFFICIAL_MODELS, dailyCredit: USER_DAILY_CREDIT }

/**
 * GET /v2/keys/models — PUBLIC, as /v2/keys is: the key model passes are signed
 * with, under the kid they carry, and every model pass taken back that has not
 * expired. Its own list, so revoking model passes never grows /v2/keys.
 */
function modelKeys(ctx: V2Context): void {
  const { v2 } = ctx
  const answer: ModelKeys = { kid: v2.tokens.relayKeyId(), jwk: v2.tokens.publicKeyJwk(), revoked: v2.cloud.passes.revoked() }
  v2Json(ctx.response, 200, answer)
}

/** Answers true when it claimed the request. */
export function handleCloudRoute(ctx: V2Context, rest: readonly string[]): boolean {
  const { method } = ctx
  if (rest.length === 2 && rest[0] === 'keys' && rest[1] === 'models' && (method === 'GET' || method === 'HEAD')) {
    modelKeys(ctx)
    return true
  }
  const user =
    (rest.length === 2 && rest[0] === 'me' && rest[1] === 'official-models' && ['POST', 'GET', 'DELETE'].includes(method)) ||
    (rest.length === 1 && rest[0] === 'providers' && method === 'GET') ||
    (rest.length === 2 && rest[0] === 'me' && rest[1] === 'cloud-sandboxes' && (method === 'POST' || method === 'GET')) ||
    (rest.length === 3 && rest[0] === 'me' && rest[1] === 'cloud-sandboxes' && method === 'DELETE')
  const provider =
    (rest.length === 2 && rest[0] === 'provider' && rest[1] === 'offer' && method === 'PUT') ||
    (rest.length === 2 && rest[0] === 'provider' && rest[1] === 'orders' && method === 'GET') ||
    (rest.length === 4 && rest[0] === 'provider' && rest[1] === 'orders' && (rest[3] === 'state' || rest[3] === 'join-code') && method === 'POST')
  if (!user && !provider) return false
  const fromConsole = ctx.via !== 'auth' && consoleMayAskCloud(method, `/v2/${rest.join('/')}`)
  const signed = signedIn(ctx.request, ctx.v2, 'any', { console: fromConsole })
  if (signed === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return true
  }
  ctx.v2.cloud.sweep()
  ctx.response.setHeader('cache-control', 'private, no-store')
  if (user) void userRoute(ctx, signed, rest)
  else void providerRoute(ctx, signed, rest)
  return true
}

// ── the user's half ──────────────────────────────────────────────────────

async function userRoute(ctx: V2Context, signed: Signed, rest: readonly string[]): Promise<void> {
  const { method, response, v2 } = ctx
  if (rest[0] === 'providers') {
    v2Json(response, 200, { providers: offersOf(v2.cloud, v2.accounts, ctx.presence) })
    return
  }
  if (rest[1] === 'official-models') {
    modelPass(ctx, signed)
    return
  }
  if (method === 'GET') {
    const orders = v2.cloud.orders.ofUser(signed.account.username).slice(0, ORDERS_LISTED_MAX)
    v2Json(response, 200, { orders: orders.map(orderView) })
    return
  }
  // A sandbox orders nothing and ends nothing: it acts on nothing but itself (v2-sandbox.ts).
  if (refusedAsSandbox(response, signed.device)) return
  if (method === 'DELETE') {
    endOrder(ctx, signed, ctx.decode(rest[2]) ?? '')
    return
  }
  await placeOrder(ctx, signed)
}

/**
 * THE MODEL PASS: one live per device, its predecessor revoked by the write
 * that records it. A sandbox holds its own (the contract's point); an account
 * under "Not me" gets none until the password changes, as a guest pass.
 */
function modelPass(ctx: V2Context, signed: Signed): void {
  const { method, response, v2 } = ctx
  const { account, device } = signed
  if (method === 'DELETE') {
    v2.cloud.passes.revokeDevice(device.id)
    noContent(response)
    return
  }
  if (!modelsOffered(v2.cloud, v2.accounts)) {
    refuse(response, 503, 'not_offered', undefined, { 'retry-after': '3600' })
    return
  }
  if (method === 'GET') {
    const live = v2.cloud.passes.live(device.id)
    v2Json(response, 200, { active: live !== null, exp: live?.exp ?? null, ...offerFields })
    return
  }
  if (v2.factors.store.mustChangePassword(account.username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  const room = v2.cloud.limits.passes.take(`model-pass|${device.id}`) ? v2.cloud.passes.room(device.id) : 'device'
  if (room === 'device') {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  // The published list is at its cap: no pass is minted until some expire (a day at the most).
  if (room === 'full') {
    refuse(response, 503, 'passes_full', undefined, { 'retry-after': '3600' })
    return
  }
  const minted = v2.tokens.mintModelPass(account.username, device.id)
  const { claims } = minted
  v2.cloud.passes.record({ username: claims.sub, deviceId: claims.dev, jti: claims.jti, iat: claims.iat, exp: claims.exp })
  v2Json(response, 201, { pass: minted.token, exp: claims.exp, ...offerFields })
}

/** What the user may name: a name a person reads (cleaned, 80 at most) and a first task (2,000 at most). */
function readOrder(body: Record<string, unknown>): { provider: string; name: string | null; firstTask: string | null } | null {
  const provider = typeof body.provider === 'string' ? body.provider.toLowerCase() : ''
  if (!DEVICE_ID.test(provider)) return null
  if (body.name !== undefined && body.name !== null && typeof body.name !== 'string') return null
  if (body.firstTask !== undefined && body.firstTask !== null && typeof body.firstTask !== 'string') return null
  const name = typeof body.name === 'string' ? shownSentence(body.name) : null
  if (name !== null && name.length > NAME_MAX) return null
  // A task may run over lines; every other control character goes.
  // eslint-disable-next-line no-control-regex
  const task = typeof body.firstTask === 'string' ? body.firstTask.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ').trim() : ''
  if (task.length > TASK_MAX) return null
  return { provider, name, firstTask: task === '' ? null : task }
}

async function placeOrder(ctx: V2Context, signed: Signed): Promise<void> {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (!v2.cloud.limits.orders.take(`cloud-order|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  // The VM joins this account: an account under "Not me" adds nothing (v2-join.ts refuses its code too).
  if (v2.factors.store.mustChangePassword(username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const asked = readOrder(body.value)
  if (asked === null) {
    refuse(response, 400, 'bad_order')
    return
  }
  const stored = v2.cloud.orders.offer(asked.provider)
  const offer = stored === null ? null : offerView(v2.cloud, v2.accounts, stored)
  if (offer === null || offer.sandboxes === null) {
    refuse(response, 404, 'not_found')
    return
  }
  const out = v2.cloud.orders.create({ user: username, provider: { account: offer.account, deviceId: offer.deviceId }, name: asked.name, firstTask: asked.firstTask })
  if (!out.ok) {
    if (out.reason === 'limit') refuse(response, 409, 'limit')
    else if (out.reason === 'full') refuse(response, 503, 'full', undefined, { 'retry-after': '300' })
    else refuse(response, 404, 'not_found')
    return
  }
  v2Json(response, 201, orderView(out.order))
}

/** The user ends an order: ending, for the provider to stop; an order already over is 204. */
function endOrder(ctx: V2Context, signed: Signed, id: string): void {
  const { response, v2 } = ctx
  const order = ORDER_ID.test(id) ? v2.cloud.orders.get(id) : null
  if (order === null || order.user !== signed.account.username) {
    refuse(response, 404, 'not_found')
    return
  }
  if (order.state === 'ended' || order.state === 'failed') {
    noContent(response)
    return
  }
  const out = order.state === 'ending' ? { ok: true as const, order } : v2.cloud.orders.move(id, 'ending', 'user')
  if (!out.ok) {
    refuse(response, 409, 'bad_move')
    return
  }
  v2Json(response, 202, orderView(out.order))
}

// ── the provider's half ──────────────────────────────────────────────────

async function providerRoute(ctx: V2Context, signed: Signed, rest: readonly string[]): Promise<void> {
  const { response, v2 } = ctx
  const { account, device } = signed
  if (!isProviderDevice(v2.cloud, account.username, device)) {
    refuse(response, 403, 'not_provider')
    return
  }
  if (!v2.cloud.limits.provider.take(`provider|${device.id}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  if (rest[1] === 'orders' && rest.length === 2) {
    feed(ctx, signed)
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  if (rest[1] === 'offer') {
    const offer = readOffer(body.value, account.username, device.id, v2.cloud.officialCapacity)
    if (offer === null) {
      refuse(response, 400, 'bad_offer')
      return
    }
    v2.cloud.orders.putOffer(offer)
    v2Json(response, 200, offerView(v2.cloud, v2.accounts, offer, ctx.presence))
    return
  }
  // Only this machine's orders: another machine of the same account is told there is nothing here.
  const id = ctx.decode(rest[2]) ?? ''
  const order = ORDER_ID.test(id) ? v2.cloud.orders.get(id) : null
  if (order === null || order.provider.deviceId !== device.id) {
    refuse(response, 404, 'not_found')
    return
  }
  if (rest[3] === 'state') moveOrder(ctx, id, body.value)
  else joinCode(ctx, signed, id)
}

/** GET /v2/provider/orders — now, or when one of them changes within `wait` seconds. */
function feed(ctx: V2Context, signed: Signed): void {
  const { response, v2, request } = ctx
  const deviceId = signed.device.id
  const answer = (): void => {
    if (response.writableEnded) return
    v2.cloud.sweep()
    v2Json(response, 200, { orders: v2.cloud.orders.liveOf(deviceId).map(orderView) })
  }
  const asked = Number(new URL(request.url ?? '', 'http://x').searchParams.get('wait') ?? '0')
  const seconds = Number.isFinite(asked) ? Math.min(WAIT_MAX_S, Math.max(0, asked)) : 0
  if (seconds === 0) {
    answer()
    return
  }
  const stop = v2.cloud.orders.listen(deviceId, seconds * 1000, answer)
  // A provider that hung up is not waited for.
  response.on('close', stop)
}

function moveOrder(ctx: V2Context, id: string, body: Record<string, unknown>): void {
  const { response, v2 } = ctx
  const state = body.state
  if (typeof state !== 'string' || !(PROVIDER_STATES as readonly string[]).includes(state)) {
    refuse(response, 400, 'malformed')
    return
  }
  const error = (state as ProviderState) === 'failed' ? shownSentence(body.error) : null
  // A ready move may carry the boot's step times: numbers only, each checked (parseBootTook), kept for counting.
  const boot = (state as ProviderState) === 'ready' ? parseBootTook(body.boot) : null
  const out = v2.cloud.orders.move(id, state as ProviderState, 'provider', error, boot)
  if (!out.ok) {
    refuse(response, out.reason === 'bad_move' ? 409 : 404, out.reason)
    return
  }
  v2Json(response, 200, orderView(out.order))
}

/**
 * THE HOSTED CODE: a sandbox's code for ORDER.USER's account, `by` this
 * provider machine, naming the order. Once, and only while starting. No
 * step-up and no person at either end, as a host's own sandbox code; "Not me"
 * on the provider's account mints nothing.
 */
function joinCode(ctx: V2Context, signed: Signed, id: string): void {
  const { response, v2 } = ctx
  if (v2.factors.store.mustChangePassword(signed.account.username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  const marked = v2.cloud.orders.markCode(id)
  if (!marked.ok) {
    refuse(response, marked.reason === 'not_found' ? 404 : 409, marked.reason)
    return
  }
  const order = marked.order
  const minted = v2.joinCodes.mint(order.user, 'sandbox', signed.device.id, { account: order.provider.account, orderId: order.id })
  v2Json(response, 201, { code: minted.code, expiresAt: minted.expiresAt })
}
