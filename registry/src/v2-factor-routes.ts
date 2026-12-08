import { readJsonBody } from './http'
import type { V2Account } from './v2-accounts'
import {
  asking,
  completeSignIn,
  finishRung,
  deviceFor,
  deviceShape,
  json,
  refuse,
  refuseFactor,
  relyingParty,
  spendChallenge
} from './v2-factor-http'
import { handleMeFactorRoute } from './v2-enrol-routes'
import { handleSetupRoute, hasSecondStep, maySetUpHere, openSetup } from './v2-second-step'
import { factorSentence } from './v2-factor-copy'
import { FACTOR_ORDER, type Factor, type Pending } from './v2-pending'
import { verifyAssertion } from './v2-passkeys'
import type { V2Context, V2Identity } from './v2-routes'
import { PHONE_APP_MARK, type ProviderId } from '../../src/shared/oauth'

/**
 * IDENTITY v2, PHASE 4 — THE SIGN-IN LADDER.
 *
 * A password is the floor, not the door (P5). When an account has a passkey or
 * an authenticator, or when the device asking is one the account has never
 * seen while it already has others, the password buys ONE MORE STEP and
 * nothing else: a pending record that holds the name, the unattached device
 * and the single fact `passwordOk`, and a list of the ways this particular
 * account can finish.
 *
 *   passkey → authenticator → approve on a trusted device → recovery code
 *
 * in that order, recommended first and rescue last (owner's ruling), and
 * filtered to what the account actually has — a rung nobody can stand on is
 * worse than a shorter ladder.
 *
 * THE DEVICE IS NOT ATTACHED UNTIL A RUNG IS CLIMBED. Everything about this
 * file follows from that: `v2-pending.ts` holds the payload without acting on
 * it, and `completeSignIn` is the one place that attaches.
 *
 * Every route here is mounted from ONE line in v2-routes.ts, so phase 4 can
 * land beside phases 2 and 5 without three agents editing the same router.
 */

const SMALL_BODY = 16 * 1024
/** An assertion carries a signature and a client-data blob; a few KB, not more. */
const ASSERTION_BODY = 32 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * WHAT THIS ACCOUNT CAN FINISH WITH, in the ladder's order.
 *
 * AUTH UX 2026-11-09 put the second step at a passkey or an authenticator, and
 * a recovery code as the rescue; "approve on a device already signed in" was
 * removed, on the ground that a nod from a screen is not a factor the person
 * holds.
 *
 * OWNER RULING 2026-12-08, the other way: an account registered on one device
 * must be usable on another, and a passkey made on a phone cannot be used on
 * the next one — so the nod is offered again, beside them, for any account
 * with a signed-in device. The safeguards that stay: the asking device is not
 * among the devices it may ask (a person answers on a DIFFERENT one, and the
 * app shows the two digits to check), the answer can be a refusal, and the
 * request dies in five minutes. A passkey or authenticator, where the account
 * has one, remains the stronger rung.
 *
 * `recovery` only when codes were minted, since an empty rescue is a dead end
 * dressed as a way in.
 */
export function factorsFor(v2: V2Identity, account: V2Account): Factor[] {
  const has: Record<Factor, boolean> = {
    passkey: v2.factors.store.hasPasskey(account.username),
    totp: v2.factors.store.totpActive(account.username),
    // The owner's 12-08 ruling: any account with a signed-in device may be
    // approved on that device, whatever the ladder's mode.
    approve: account.devices.length > 0,
    recovery: account.recovery.length > 0
  }
  return FACTOR_ORDER.filter((factor) => has[factor])
}

/** How many device names a sign-in is told it can approve on. */
const APPROVERS_SHOWN = 3

/**
 * THE DEVICES THAT CAN ANSWER "APPROVE ON ANOTHER DEVICE" for a sign-in or a
 * step-up asked from `asker`: the account's other devices that still hold a
 * session, by name (signin-ux 12-08). A device the account once had but signed
 * out of cannot show a request, so offering it would be a twenty-minute wait
 * for nobody. Named, like Google's "check your Pixel": the person is told WHERE
 * to look, after their password was right and only then.
 */
export function approvers(account: V2Account, asker: string | null): string[] {
  const live = new Set(account.sessions.map((s) => s.dev))
  return account.devices
    .filter((d) => d.id !== asker && live.has(d.id))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((d) => d.name)
}

/**
 * POST /v2/sessions — the password step, and the fork.
 *
 * Called from v2-routes' `openSession` after its limiter, so the two phases
 * meet at exactly one line. The refusals and their sentences are the same as
 * before for the accounts that answer as before.
 */
export async function signInWithLadder(ctx: V2Context, body: Record<string, unknown>): Promise<void> {
  const { v2, response } = ctx
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
  // The store stretches against a decoy when the name is unknown, so an
  // account nobody has and a password that is wrong cost the same and answer
  // the same.
  const right = await v2.accounts.verifyPassword(username, typeof body.password === 'string' ? body.password : '')
  const account = v2.accounts.get(username)
  if (!right || account === null) {
    refuse(response, 401, 'bad_credentials')
    return
  }
  /**
   * "NOT ME" LOCKS THE PASSWORD OUT, not the person. Someone said a sign-in
   * was not theirs, so this password is treated as known to a stranger until
   * it changes — and a passkey, which the stranger does not have, still opens
   * the account (GET /v2/sessions/passkey/options).
   */
  if (v2.factors.store.mustChangePassword(account.username)) {
    refuseFactor(response, 403, 'password_change_required')
    return
  }
  afterFirstFactor(ctx, account, body.device)
}

/**
 * THE FIRST FACTOR IS DONE: EVERYTHING FROM HERE IS THE SAME FOR ALL OF THEM.
 *
 * The password and a provider both end here, which is what "OAuth replaces only
 * the password step" means in code. There is one copy of the ladder decision
 * and one way a device reaches an account. `via` is set when a provider opened
 * this, so that "not me" knows what it is disowning.
 */
export function afterFirstFactor(
  ctx: V2Context,
  account: V2Account,
  rawDevice: unknown,
  via?: { provider: ProviderId; subject: string }
): void {
  const { v2, response } = ctx
  rawDevice = deviceFor(ctx, rawDevice)
  const device = deviceShape(rawDevice)
  /**
   * THE WHOLE DEVICE, CHECKED HERE. `deviceShape` reads only what the ladder
   * needs; the account store is the authority on the rest (a usable key, an
   * id no other account holds, an id this account has not revoked). Asking it
   * now means a rung is never climbed — and a recovery code never burned —
   * for a device that could not have been attached at the end of it.
   */
  if (device !== null && v2.accounts.deviceHeldElsewhere(account.username, rawDevice)) {
    refuseFactor(response, 409, 'device_elsewhere')
    return
  }
  if (device === null || !v2.accounts.mayAttach(account.username, rawDevice)) {
    refuse(response, 400, 'bad_device')
    return
  }
  if (v2.secondStep === 'legacy' && legacyFinish(ctx, account, rawDevice, device.id, via === undefined ? 'password' : 'provider')) return
  /**
   * NO SECOND STEP YET: set one up, here, before any session — on a device
   * the account already holds (v2-second-step.ts says why only there).
   */
  const others = approvers(account, device.id)
  if (v2.secondStep !== 'legacy' && !hasSecondStep(v2, account.username)) {
    if (!maySetUpHere(v2, account.username, device.id)) {
      /**
       * NOT A WALL WHEN ANOTHER DEVICE CAN SAY YES (signin-ux 12-08). This was
       * a sentence under the password field and nothing to press. An account
       * with a signed-in device is asked there instead — the number on this
       * screen, typed on that one — and once it approves, this device sets up
       * its own second step (pollPending). Only on the auth origin, where the
       * page has the screens; an old app keeps the sentence.
       */
      if (ctx.auth !== undefined && others.length > 0) {
        openLadder(ctx, account, rawDevice, device, ['approve', ...(account.recovery.length > 0 ? (['recovery'] as const) : [])], others, via)
        return
      }
      refuseFactor(response, 403, 'second_step_elsewhere')
      return
    }
    /**
     * ONLY WHERE THE DEVICE'S KEY IS PROVEN. A known device id and its public
     * key are not a secret, so on the direct path a stranger with a phished
     * password could name the owner's laptop and enrol a factor of their own
     * (review, 11-09). The auth origin binds a request to a key the client
     * proved by signing (auth-requests.ts), so the set-up runs there; here the
     * answer is the same plain sentence, with no pending to enrol through.
     */
    if (ctx.auth === undefined) {
      refuseFactor(response, 403, 'second_step_setup')
      return
    }
    openSetup(ctx, account.username, rawDevice, via)
    return
  }
  /**
   * ONLY WHAT THIS ACCOUNT CAN DO, AND ONLY WHAT ANOTHER DEVICE CAN ANSWER
   * (owner 12-08: 「必须是账户添加了对应的验证方式才能验证」). `approve` is offered
   * only when the account holds a device that is NOT the one asking: an asking
   * device already on the account (a phone signing in again) would otherwise
   * be asked to approve itself and the rung would sit there for twenty
   * minutes with nobody to answer it — the iPhone lane's dead end.
   */
  const next = factorsFor(v2, account).filter((factor) => factor !== 'approve' || others.length > 0)
  if (next.length === 0) {
    // Cannot happen — the account holds a passkey or an authenticator — and it
    // FAILS CLOSED if it ever does. A ladder's default branch must not be "in".
    refuseFactor(response, 403, 'no_factor')
    return
  }
  openLadder(ctx, account, rawDevice, device, next, others, via)
}

/** Open the pending a ladder is climbed on, and answer with its rungs. */
function openLadder(
  ctx: V2Context,
  account: V2Account,
  rawDevice: unknown,
  device: { name: string; kind: string },
  next: readonly Factor[],
  others: readonly string[],
  via?: { provider: ProviderId; subject: string }
): void {
  const pending = ctx.v2.factors.pending.open({
    username: account.username,
    device: rawDevice,
    deviceName: device.name,
    kind: device.kind,
    address: asking(ctx),
    next,
    ...(via === undefined ? {} : { via }),
    ...(ctx.auth === undefined ? {} : { authRequest: ctx.auth.request.id })
  })
  json(ctx.response, 401, {
    error: 'second_factor',
    message: factorSentence('second_factor'),
    next,
    pending: pending.id,
    expiresAt: pending.expiresAt,
    // The two digits the approving device must type; read off this screen.
    match: pending.match,
    // Where to look for the request, by name, when approve is a rung.
    ...(next.includes('approve') ? { approveOn: others.slice(0, APPROVERS_SHOWN) } : {})
  })
}

/**
 * THE LADDER BEFORE THE RULING, for V2Options.secondStep === 'legacy' only: a
 * password alone opened an account with no factor on a device it knew, or on
 * its first device. True means the sign-in finished here.
 */
function legacyFinish(ctx: V2Context, account: V2Account, rawDevice: unknown, deviceId: string, by: 'password' | 'provider'): boolean {
  const next = factorsFor(ctx.v2, account)
  const hasFactor = next.includes('passkey') || next.includes('totp')
  const known = account.devices.some((d) => d.id === deviceId)
  if (hasFactor || (!known && account.devices.length > 0)) return false
  completeSignIn(ctx, account.username, rawDevice, by, true, by)
  return true
}

// ── the router ────────────────────────────────────────────────────────────

/**
 * Phase 4's whole surface, claimed before v2-routes' own branches so that
 * `/v2/me/passkeys` is not swallowed by `/v2/me`. Answers false for anything
 * it does not own, which is how POST /v2/sessions still reaches its limiter.
 */
export function handleFactorRoute(ctx: V2Context): boolean {
  const { method, parts } = ctx
  const rest = parts.slice(1)
  if (rest[0] === 'me') return handleMeFactorRoute(ctx, rest.slice(1))
  if (rest[0] !== 'sessions') return false

  // Passwordless: the W1 sheet's first button, with no username typed.
  if (rest.length === 3 && rest[1] === 'passkey' && rest[2] === 'options' && method === 'GET') {
    discoveryOptions(ctx)
    return true
  }
  if (rest.length === 2 && rest[1] === 'passkey' && method === 'POST') {
    void passwordlessPasskey(ctx)
    return true
  }

  const id = (ctx.decode(rest[1] ?? '') ?? '').toLowerCase()
  if (!UUID.test(id)) return false
  // A sign-in opened on the auth origin is climbed only there, by the browser
  // that claimed its request; every other pending only off it. The other side
  // reads it as gone, which is what it is to them.
  const held = ctx.v2.factors.pending.get(id)
  if (held !== null && (held.authRequest ?? null) !== (ctx.auth?.request.id ?? null)) {
    refuseFactor(ctx.response, 410, 'expired')
    return true
  }
  // A passkey set up in this sign-in, used once before it ends (owner 2026-12-07).
  if (rest.length === 5 && method === 'POST' && rest[2] === 'setup' && rest[3] === 'prove' && rest[4] === 'options') {
    setupProveOptions(ctx, id)
    return true
  }
  if (rest.length === 4 && method === 'POST' && rest[2] === 'setup' && rest[3] === 'prove') {
    void setupProve(ctx, id)
    return true
  }
  if (handleSetupRoute(ctx, id, rest.slice(2))) return true
  if (rest.length === 2 && method === 'GET') {
    pollPending(ctx, id)
    return true
  }
  if (rest.length === 3 && method === 'POST' && rest[2] === 'totp') {
    void totpStep(ctx, id)
    return true
  }
  if (rest.length === 3 && method === 'POST' && rest[2] === 'recovery') {
    void recoveryStep(ctx, id)
    return true
  }
  if (rest.length === 3 && method === 'POST' && rest[2] === 'approve') {
    askForApproval(ctx, id)
    return true
  }
  if (rest.length === 3 && method === 'POST' && rest[2] === 'elsewhere') {
    openElsewhere(ctx, id)
    return true
  }
  if (rest.length === 4 && method === 'GET' && rest[2] === 'passkey' && rest[3] === 'options') {
    pendingPasskeyOptions(ctx, id)
    return true
  }
  if (rest.length === 3 && method === 'POST' && rest[2] === 'passkey') {
    void pendingPasskey(ctx, id)
    return true
  }
  return false
}

// ── one rung at a time ────────────────────────────────────────────────────

/**
 * The pending this request names, having spent one of its five tries.
 *
 * THE ALARM CLOSES EVERY DOOR, not just the one it was pressed on. A request
 * the account denied — or an account whose password was disowned — must not
 * remain climbable by the OTHER rungs: the whole point of "deny" and "not
 * me" is that the sign-in they answered does not happen.
 */
function attemptOn(ctx: V2Context, id: string, factor: Factor): Pending | null {
  const held = ctx.v2.factors.pending.get(id)
  if (held !== null && !held.next.includes(factor)) {
    // Checked before a try is spent: asking for a rung that was never offered
    // is a client bug, and it should not cost the person their budget.
    refuseFactor(ctx.response, 400, 'not_offered')
    return null
  }
  const tried = ctx.v2.factors.pending.attempt(id)
  if (!tried.ok) {
    // An id that was never real and one that went cold read the same — but a
    // BUDGET that has run out is a different thing to do about it, and saying
    // "this took too long" to somebody who has just typed five wrong codes
    // sends them looking for a clock problem they do not have.
    refuseFactor(ctx.response, 410, tried.reason)
    return null
  }
  const pending = tried.pending
  if (ctx.v2.factors.pending.refused(pending)) {
    ctx.v2.factors.pending.close(id)
    refuseFactor(ctx.response, 410, pending.stopped === 'match' ? 'match_failed' : 'denied')
    return null
  }
  if (ctx.v2.factors.store.mustChangePassword(pending.username)) {
    ctx.v2.factors.pending.close(id)
    refuseFactor(ctx.response, 403, 'password_change_required')
    return null
  }
  return pending
}

async function totpStep(ctx: V2Context, id: string): Promise<void> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const pending = attemptOn(ctx, id, 'totp')
  if (pending === null) return
  if (!ctx.v2.factors.store.checkTotp(pending.username, body.value.code)) {
    refuseFactor(ctx.response, 401, 'bad_code')
    return
  }
  finishRung(ctx, pending, id, 'totp')
}

async function recoveryStep(ctx: V2Context, id: string): Promise<void> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const pending = attemptOn(ctx, id, 'recovery')
  if (pending === null) return
  // CONSUMED HERE, before the device is looked at: a code that was read out
  // is spent whether or not the rest of the request was well formed.
  if (!ctx.v2.accounts.useRecoveryCode(pending.username, body.value.code)) {
    refuseFactor(ctx.response, 401, 'bad_recovery')
    return
  }
  finishRung(ctx, pending, id, 'recovery')
}

/** The options a browser needs to ask its authenticator for an assertion. */
function assertionOptions(
  ctx: V2Context,
  key: string,
  allow: readonly { id: string }[],
  verify: 'preferred' | 'required' = 'preferred'
): Record<string, unknown> {
  const { rpId } = relyingParty(ctx)
  return {
    challenge: ctx.v2.factors.challenges.issue(key),
    rpId,
    timeout: 120_000,
    // A rung behind a password asks; the passwordless button REQUIRES. There
    // the passkey is the whole answer, and a tap on a key somebody found is
    // not an answer.
    userVerification: verify,
    allowCredentials: allow.map((c) => ({ type: 'public-key', id: c.id }))
  }
}

function pendingPasskeyOptions(ctx: V2Context, id: string): void {
  if (!ctx.v2.factors.options.take(`ladder|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  const pending = ctx.v2.factors.pending.get(id)
  if (pending === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  if (!pending.next.includes('passkey')) {
    refuseFactor(ctx.response, 400, 'not_offered')
    return
  }
  const keys = ctx.v2.factors.store.passkeys(pending.username)
  json(ctx.response, 200, assertionOptions(ctx, `pending|${id}`, keys.map((k) => ({ id: k.credentialId }))))
}

interface Assertion {
  id: unknown
  response: { clientDataJSON: unknown; authenticatorData: unknown; signature: unknown; userHandle?: unknown }
}

/** The credential a body carries, or null — it is a stranger's JSON. */
function assertionOf(value: unknown): Assertion | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const held = value as { id?: unknown; rawId?: unknown; response?: unknown }
  const inner = held.response
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return null
  const parts = inner as Record<string, unknown>
  const id = typeof held.id === 'string' ? held.id : typeof held.rawId === 'string' ? held.rawId : null
  if (id === null) return null
  return {
    id,
    response: {
      clientDataJSON: parts.clientDataJSON,
      authenticatorData: parts.authenticatorData,
      signature: parts.signature,
      userHandle: parts.userHandle
    }
  }
}

async function pendingPasskey(ctx: V2Context, id: string): Promise<void> {
  const body = await readJsonBody(ctx.request, ASSERTION_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const pending = attemptOn(ctx, id, 'passkey')
  if (pending === null) return
  const credential = assertionOf(body.value.credential)
  if (credential === null) {
    refuse(ctx.response, 400, 'malformed')
    return
  }
  const found = ctx.v2.factors.store.byCredentialId(credential.id)
  // The key must be one of THIS account's: another account's perfectly good
  // passkey is not a way into this name.
  if (found === null || found.username !== pending.username) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  if (!checkAssertion(ctx, `pending|${id}`, credential, found)) return
  finishRung(ctx, pending, id, 'passkey')
}

/**
 * The shared half of both passkey routes: spend the challenge, verify the
 * signature, move the counter. One refusal sentence for every way it can
 * fail, because a caller learning WHICH check refused learns how to pass it.
 */
function checkAssertion(
  ctx: V2Context,
  key: string,
  credential: Assertion,
  found: { username: string; passkey: { id: string; jwk: Record<string, string>; signCount: number } },
  requireUserVerification = false
): boolean {
  const challenge = spendChallenge(ctx.v2.factors.challenges, key, credential.response.clientDataJSON)
  if (challenge === null) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return false
  }
  const { origin, rpId } = relyingParty(ctx)
  const out = verifyAssertion(
    {
      clientDataJSON: credential.response.clientDataJSON,
      authenticatorData: credential.response.authenticatorData,
      signature: credential.response.signature
    },
    found.passkey,
    { challenge, origin, rpId, requireUserVerification }
  )
  if (!out.ok) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return false
  }
  ctx.v2.factors.store.noteSignCount(found.username, found.passkey.id, out.signCount)
  return true
}

// ── the passkey rung, climbed in another browser ──────────────────────────

/**
 * POST /v2/sessions/:id/elsewhere — A LINK FOR THE PASSKEY RUNG (owner 2026-12-08).
 * Asked by the browser that signed in, when it cannot use passkeys itself. The
 * link opens one thing: an assertion with one of this account's own passkeys,
 * once, for this pending; the session is still issued to this browser, on its
 * poll. Without the passkey a link is worth nothing, so a stolen one is too.
 */
function openElsewhere(ctx: V2Context, id: string): void {
  const auth = ctx.v2.auth
  const pending = ctx.v2.factors.pending.get(id)
  if (auth === null || pending === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  const agent = ctx.request.headers['user-agent']
  const token = ctx.v2.factors.pending.openElsewhere(id, typeof agent === 'string' && agent.includes(PHONE_APP_MARK))
  if (token === null) {
    refuseFactor(ctx.response, 400, 'not_offered')
    return
  }
  ctx.v2.auth?.log('passkey elsewhere: link opened')
  json(ctx.response, 201, { url: `${auth.origin}/continue?t=${token}`, expiresAt: pending.expiresAt })
}

/** POST /auth/api/elsewhere/options {token}: the assertion options in the browser the link was opened in. */
export async function elsewhereOptions(ctx: V2Context): Promise<void> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!ctx.v2.factors.options.take(`ladder|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  const pending = body.ok ? ctx.v2.factors.pending.byElsewhere(body.value.token) : null
  if (pending === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  const keys = ctx.v2.factors.store.passkeys(pending.username)
  json(ctx.response, 200, {
    ...assertionOptions(ctx, `elsewhere|${pending.id}`, keys.map((k) => ({ id: k.credentialId }))),
    username: pending.username,
    device: pending.deviceName,
    // The sign-in waits in the Cookrew phone app: the last screen here leads back to it.
    ...(pending.elsewhere?.app === true ? { app: true } : {})
  })
}

/** POST /auth/api/elsewhere {token, credential}: the passkey answered; the browser that asked finishes on its poll. */
export async function elsewhereProve(ctx: V2Context): Promise<void> {
  const body = await readJsonBody(ctx.request, ASSERTION_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const held = ctx.v2.factors.pending.byElsewhere(body.value.token)
  if (held === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  // A try of the sign-in's own five, like the rung climbed where it began.
  const pending = attemptOn(ctx, held.id, 'passkey')
  if (pending === null) return
  const credential = assertionOf(body.value.credential)
  const found = credential === null ? null : ctx.v2.factors.store.byCredentialId(credential.id)
  if (credential === null || found === null || found.username !== pending.username) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  if (!checkAssertion(ctx, `elsewhere|${pending.id}`, credential, found)) return
  ctx.v2.factors.pending.provedElsewhere(pending.id)
  ctx.v2.auth?.log('passkey elsewhere: proved')
  json(ctx.response, 200, { proved: true })
}

// ── the passkey just set up, used once ────────────────────────────────────

/** The setup pending whose passkey waits to be used; null = answered. The assertion spends a try, as every rung does; asking for options does not. */
function proveOn(ctx: V2Context, id: string, spend: boolean): Pending | null {
  const held = ctx.v2.factors.pending.get(id)
  if (held === null || held.setup === undefined) {
    refuseFactor(ctx.response, 410, 'expired')
    return null
  }
  if (held.setup.by !== 'passkey' || held.setup.credentialId === undefined) {
    refuseFactor(ctx.response, 400, 'not_offered')
    return null
  }
  if (!spend) return held
  const tried = ctx.v2.factors.pending.attempt(id)
  if (!tried.ok) {
    refuseFactor(ctx.response, 410, tried.reason)
    return null
  }
  return tried.pending
}

function setupProveOptions(ctx: V2Context, id: string): void {
  if (!ctx.v2.factors.options.take(`ladder|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  const pending = proveOn(ctx, id, false)
  if (pending === null) return
  // Only the passkey made in this sign-in: proving it works is the point, not proving any key.
  json(ctx.response, 200, assertionOptions(ctx, `setup-prove|${id}`, [{ id: pending.setup?.credentialId ?? '' }], 'required'))
}

async function setupProve(ctx: V2Context, id: string): Promise<void> {
  const body = await readJsonBody(ctx.request, ASSERTION_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const pending = proveOn(ctx, id, true)
  if (pending === null) return
  const credential = assertionOf(body.value.credential)
  const found = credential === null ? null : ctx.v2.factors.store.byCredentialId(credential.id)
  if (credential === null || found === null || found.username !== pending.username || found.passkey.credentialId !== pending.setup?.credentialId) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  if (!checkAssertion(ctx, `setup-prove|${id}`, credential, found, true)) return
  ctx.v2.factors.pending.proveSetup(id)
  json(ctx.response, 200, { proved: true })
}

// ── approve on a device the account already trusts ────────────────────────

function askForApproval(ctx: V2Context, id: string): void {
  if (!ctx.v2.factors.options.take(`ladder|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  const pending = ctx.v2.factors.pending.get(id)
  if (pending === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  if (!pending.next.includes('approve')) {
    refuseFactor(ctx.response, 400, 'not_offered')
    return
  }
  const approval = ctx.v2.factors.pending.ask(id)
  if (approval === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  json(ctx.response, 202, {
    approval: approval.id,
    expiresAt: approval.expiresAt,
    sentence: approval.sentence
  })
}

/**
 * THE WAITING SCREEN'S ONE QUESTION, asked every two seconds.
 *
 * Not counted against the five attempts: polling is not guessing. Approval
 * finishes the sign-in here rather than at the approving device, so the
 * session and its cookie are handed to the browser that is waiting for them
 * and to nothing else.
 */
function pollPending(ctx: V2Context, id: string): void {
  const pending = ctx.v2.factors.pending.get(id)
  if (pending === null) {
    refuseFactor(ctx.response, 410, 'expired')
    return
  }
  // The passkey answered in the browser this sign-in was handed to: it finishes here, where it began.
  if (pending.elsewhere?.proved === true) {
    finishRung(ctx, pending, id, 'passkey')
    return
  }
  if (pending.stopped === 'match') {
    ctx.v2.factors.pending.close(id)
    refuseFactor(ctx.response, 410, 'match_failed')
    return
  }
  const approval = pending.approval
  if (approval === null || approval.decision === null) {
    json(ctx.response, 202, { status: 'waiting', expiresAt: pending.expiresAt })
    return
  }
  /**
   * APPROVED FINISHES (owner ruling 12-08: approve is a rung again). Until
   * signin-ux 12-08 only the legacy ladder finished here, so in production a
   * person who typed the number on their Mac and pressed Approve was told
   * "This sign-in timed out" — the approval was read as expiry.
   *
   * An account with no second step yet was offered approve INSTEAD of the
   * set-up (afterFirstFactor): the nod proves this device belongs to the owner,
   * so it now sets up its own second step, exactly as a known device would.
   */
  if (approval.decision === 'approve') {
    if (ctx.v2.secondStep !== 'legacy' && pending.act === undefined && !hasSecondStep(ctx.v2, pending.username)) {
      ctx.v2.factors.pending.close(id)
      openSetup(ctx, pending.username, pending.device, pending.via)
      return
    }
    finishRung(ctx, pending, id, null)
    return
  }
  ctx.v2.factors.pending.close(id)
  refuseFactor(ctx.response, 410, 'denied')
}

// ── passwordless: the W1 sheet's first button ─────────────────────────────

/**
 * A CHALLENGE BOUND TO THIS ADDRESS, for two minutes, with no username asked.
 *
 * Discoverable credentials mean the authenticator knows which account it is
 * for; the page does not, and neither do we until the assertion arrives. So
 * there is nothing here to enumerate accounts with — the answer is the same
 * for every caller.
 */
function discoveryOptions(ctx: V2Context): void {
  if (!ctx.v2.factors.options.take(`passkey|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  json(ctx.response, 200, assertionOptions(ctx, `ip|${asking(ctx)}`, [], 'required'))
}

async function passwordlessPasskey(ctx: V2Context): Promise<void> {
  const body = await readJsonBody(ctx.request, ASSERTION_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  if (!ctx.v2.factors.options.take(`passkey|${asking(ctx)}`)) {
    refuse(ctx.response, 429, 'rate_limited', { 'retry-after': '60' })
    return
  }
  const credential = assertionOf(body.value.credential)
  const device = deviceFor(ctx, body.value.device)
  if (credential === null || deviceShape(device) === null) {
    refuse(ctx.response, 400, credential === null ? 'malformed' : 'bad_device')
    return
  }
  const found = ctx.v2.factors.store.byCredentialId(credential.id)
  if (found === null) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  // The user handle is the authenticator's own account pointer. When it sends
  // one it must be the account the credential belongs to; a mismatch is a
  // credential being offered for somebody else's name.
  const handle = credential.response.userHandle
  if (typeof handle === 'string' && handle !== '' && handle !== ctx.v2.factors.store.userHandle(found.username)) {
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  if (!checkAssertion(ctx, `ip|${asking(ctx)}`, credential, found, true)) return
  // A passkey with user verification is the whole sign-in: both steps at once.
  completeSignIn(ctx, found.username, device, 'passkey')
}
