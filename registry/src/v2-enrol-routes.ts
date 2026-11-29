import { mayGuessPassword } from './v2-step-up'
import { readJsonBody } from './http'
import { passwordGate } from './v2-hash-gate'
import { json, noContent, refuse, refuseFactor, relyingParty, spendChallenge } from './v2-factor-http'
import { factorError } from './v2-factor-copy'
import { parseRegistration } from './v2-passkeys'
import { qrRows } from './v2-qr'
import type { Decision } from './v2-pending'
import { signedIn, type Signed, type V2Context } from './v2-routes'
import { hasStepUpFactor, heldWhenFresh, stepUpHeld } from './v2-step-up'
import { freshlyVerified } from './v2-session-age'
import { refusedAsSandbox } from './v2-sandbox'

/**
 * IDENTITY v2, PHASE 4 — ADDING A FACTOR, AND ANSWERING FOR ONE.
 *
 * Everything under /v2/me that phase 4 owns: enrolling a passkey, setting up
 * an authenticator, and the approvals an account's own devices answer. It is
 * a separate file from the ladder because the ladder is what a STRANGER can
 * reach and this is what only a signed-in device can — two different threat
 * surfaces should not share a page of code.
 *
 * A PASSKEY IS A FACTOR, NOT A DEVICE. Adding one does not attach anything;
 * removing the last one is allowed, because the account still has a password
 * and the ladder simply gets shorter. The rule that cannot be broken is about
 * DEVICES — the last one of those cannot be revoked — and it lives with them.
 */

const SMALL_BODY = 16 * 1024
const ATTESTATION_BODY = 32 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Claimed before v2-routes' own `/v2/me`, and only for the paths phase 4 owns. */
export function handleMeFactorRoute(ctx: V2Context, rest: string[]): boolean {
  const { method } = ctx
  const owns =
    rest[0] === 'approvals' || rest[0] === 'totp' || rest[0] === 'passkeys' || rest[0] === 'factors'
  if (!owns) return false

  const signed = signedIn(ctx.request, ctx.v2)
  if (signed === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return true
  }
  const who = signed.account.username
  // A sandbox reads what the account has and changes none of it, nor answers a sign-in for it (v2-sandbox.ts).
  if (method !== 'GET' && refusedAsSandbox(ctx.response, signed.device)) return true

  /**
   * WHAT THIS ACCOUNT HAS, for a Security screen that is not this website's.
   *
   * The app half renders the same posture on the desktop, and a route it can
   * read is better than the desktop guessing from a 401 it has not been sent
   * yet. Never a secret: a passkey's name and when it arrived, and whether an
   * authenticator is active — not its seed.
   */
  if (rest.length === 1 && rest[0] === 'factors' && method === 'GET') {
    json(ctx.response, 200, ctx.v2.factors.store.summary(who))
    return true
  }
  if (rest.length === 1 && rest[0] === 'approvals' && method === 'GET') {
    listApprovals(ctx, who)
    return true
  }
  if (rest.length === 2 && rest[0] === 'approvals' && method === 'POST') {
    // WHO is answering, not just which sitting to keep: a step-up's asker is
    // already signed in, so the ceremony has to be able to tell it apart from
    // the other device it is supposed to be asking (C1).
    void answerApproval(ctx, signed, (ctx.decode(rest[1]) ?? '').toLowerCase())
    return true
  }
  if (rest.length === 2 && rest[0] === 'totp' && rest[1] === 'enrol' && method === 'POST') {
    void heldWhenFresh(ctx, signed, 'add-factor').then((go) => {
      if (go) beginTotp(ctx, who)
    })
    return true
  }
  if (rest.length === 2 && rest[0] === 'totp' && rest[1] === 'confirm' && method === 'POST') {
    void confirmTotp(ctx, who)
    return true
  }
  if (rest.length === 1 && rest[0] === 'totp' && method === 'DELETE') {
    void removeFactor(ctx, signed, () => {
      ctx.v2.factors.store.clearTotp(who)
      return true
    })
    return true
  }
  if (rest.length === 2 && rest[0] === 'passkeys' && rest[1] === 'options' && method === 'POST') {
    void heldWhenFresh(ctx, signed, 'add-factor').then((go) => {
      if (go) passkeyOptions(ctx, who, signed.account.displayName)
      else enrolLog(ctx, `refused why=${gateRefusal(ctx, who)} at=me-options`)
    })
    return true
  }
  if (rest.length === 1 && rest[0] === 'passkeys' && method === 'POST') {
    void addPasskey(ctx, who)
    return true
  }
  if (rest.length === 2 && rest[0] === 'passkeys' && method === 'DELETE') {
    const id = (ctx.decode(rest[1]) ?? '').toLowerCase()
    void removeFactor(ctx, signed, () => UUID.test(id) && ctx.v2.factors.store.removePasskey(who, id))
    return true
  }
  refuse(ctx.response, 404, 'not_found')
  return true
}

/**
 * TAKING A FACTOR OFF COSTS THE PASSWORD.
 *
 * Changing a password needs the current one; deleting the thing that PROTECTS
 * the password needed nothing at all, which is the wrong way round. A stranger
 * who got one session — one mis-tapped Approve — could strip every passkey and
 * the authenticator and leave the account password-only for good, with the
 * owner's "not me" no longer able to restore anything.
 *
 * So both removals take `{current}` in the body. A DELETE with a body is
 * unusual and it is deliberate: the alternative is a verb that says "remove"
 * and a route that means "remove, and also lower the account's floor".
 */
async function removeFactor(ctx: V2Context, signed: Signed, remove: () => boolean): Promise<void> {
  const username = signed.account.username
  if (passwordGate.overloaded) {
    refuse(ctx.response, 503, 'busy', { 'retry-after': '5' })
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  /**
   * THE ALARM CLOSES THIS ONE TOO.
   *
   * This route asks for the password on its own, which is a step-up in
   * substance — but it never heard "not me". With the password disowned, the
   * stranger holding it could take the owner's authenticator off the account
   * and leave the password they already have as the only thing in the way.
   * Kept here rather than moved behind `stepUpHeld` because a client that can
   * climb a step-up ladder does not exist yet, and a route that asks for a
   * password today must not become one that asks for a screen nobody has.
   */
  if (ctx.v2.factors.store.mustChangePassword(username)) {
    refuseFactor(ctx.response, 403, 'password_change_required')
    return
  }
  // FIVE MINUTES (auth UX 2026-11-09): a sitting that proved itself just now
  // is not asked again.
  const fresh = freshlyVerified(ctx.v2.accounts.session(username, signed.claims.jti), ctx.v2.now(), undefined, ctx.v2.freshWindowMs)
  // A PASSWORDLESS ACCOUNT HAS NO `current` TO SEND, so it brings the proof a
  // provider round trip left instead, spent here like any other step-up.
  const passwordless = ctx.v2.accounts.get(username)?.passwordless === true
  if (fresh) {
    // Proved within the window: nothing more to ask.
  } else if (passwordless) {
    if (!ctx.v2.factors.pending.spendAuthorised(username, 'remove-factor', body.value.stepUp, signed.claims.jti)) {
      refuseFactor(ctx.response, 403, 'provider_required')
      return
    }
  } else if (typeof body.value.current !== 'string' || body.value.current === '') {
    refuseFactor(ctx.response, 403, 'password_required')
    return
  } else if (!mayGuessPassword(ctx, signed)) {
    return
  } else if (!(await ctx.v2.accounts.verifyPassword(username, body.value.current))) {
    refuse(ctx.response, 401, 'bad_credentials')
    return
  } else {
    ctx.v2.accounts.markVerified(username, signed.claims.jti, 'password')
  }
  if (!remove()) {
    refuse(ctx.response, 404, 'not_found')
    return
  }
  noContent(ctx.response)
}

// ── approvals (D6) ────────────────────────────────────────────────────────

/**
 * WHAT THE AVATAR'S REQUEST BADGE POLLS. Every field the D6 prompt needs and
 * nothing that would help whoever is asking: the address is shown because the
 * owner should see where the request came from, and the pending id is not,
 * because holding it is what lets a device finish the sign-in.
 */
function listApprovals(ctx: V2Context, username: string): void {
  json(
    ctx.response,
    200,
    ctx.v2.factors.pending.approvalsFor(username).map((a) => ({
      id: a.id,
      deviceName: a.deviceName,
      kind: a.kind,
      address: a.address,
      at: a.at,
      expiresAt: a.expiresAt,
      sentence: a.sentence
    }))
  )
}

const DECISIONS: readonly Decision[] = ['approve', 'deny', 'not-me']

/**
 * APPROVE, DENY, OR NOT ME.
 *
 * Approve lets the waiting browser finish (it collects the session from its
 * own poll, so the token is never handed to the device that approved it).
 * Deny ends that one request. "Not me" is the alarm: the request is denied,
 * every other sitting on the account ends — the caller's own survives, since
 * signing yourself out of the device you just used reads as a failure — and
 * the password is locked out until it is changed.
 */
async function answerApproval(ctx: V2Context, signed: Signed, id: string): Promise<void> {
  const username = signed.account.username
  // WHO is answering, not just which sitting to keep: a step-up's asker is
  // already signed in, so the ceremony has to be able to tell it apart from
  // the other device it is supposed to be asking (C1).
  const by = { jti: signed.claims.jti, device: signed.claims.dev }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const decision = body.value.decision
  if (typeof decision !== 'string' || !DECISIONS.includes(decision as Decision)) {
    refuseFactor(ctx.response, 400, 'bad_decision')
    return
  }
  /**
   * "NOT ME" ASKS AGAIN; APPROVE AND DENY DO NOT.
   *
   * The alarm signs every other device out and locks the password until it is
   * changed. Held by a stolen session that is a denial of service against the
   * owner, performed with nothing but a bearer — so it is on the step-up list,
   * and until now the list said so and the route did not.
   *
   * The two ordinary answers stay one tap, and that is not an oversight. A
   * person reaching for DENY is answering a prompt about somebody else's
   * request; asking for a password every time would put a password on every
   * sign-in the owner approves, which is how a prompt becomes a reflex.
   */
  if (decision === 'not-me' && !(await stepUpHeld(ctx, signed, 'not-me', body.value))) return
  const answered = ctx.v2.factors.pending.decide(username, id, decision as Decision, body.value.match, by)
  if (!answered.ok) {
    if (answered.reason === 'self_approval') {
      /**
       * NOT a 400 with a try spent, and not a 404. The request is real, the
       * number may well have been right, and the person is one screen away
       * from finishing — so it is 403 with the sentence that says which
       * screen. Answering 404 would teach a client to retry the same way.
       */
      refuseFactor(ctx.response, 403, 'self_approval')
      return
    }
    if (answered.reason === 'bad_match') {
      /**
       * THE COUNT IS ON THE WIRE, the number never is. The owner has to decide
       * whether to look at the other screen again or tell the person to start
       * over, and "wrong" with no idea how much rope is left is the sentence
       * people retype into until there is none.
       */
      json(ctx.response, 400, { ...factorError('bad_match'), triesLeft: answered.triesLeft })
      return
    }
    refuseFactor(ctx.response, 404, 'no_approval')
    return
  }
  if (decision === 'not-me') {
    ctx.v2.accounts.endOtherSessions(username, by.jti)
    // The password may be someone else's: every other machine proves itself again.
    ctx.v2.accounts.untrustOtherMachines(username, signed.device.id)
    /**
     * WHAT IS DISOWNED IS WHAT OPENED THE REQUEST.
     *
     * A provider sign-in says nothing about the password, so its link is paused
     * instead. And an account with no password is never put under the password
     * lock: the only way out of it is a password change, which that account
     * cannot make.
     */
    const via = ctx.v2.factors.pending.get(answered.approval.pending)?.via
    if (via !== undefined) ctx.v2.links.pause(username, via.provider, via.subject)
    else if (signed.account.passwordless !== true) ctx.v2.factors.store.setMustChangePassword(username, true)
    // Every OTHER sign-in in flight goes with it. A password-verified pending
    // that survives the alarm is the same stranger walking through the door
    // beside the one just slammed; this one is kept only so its own poll can
    // say "denied" rather than "expired".
    ctx.v2.factors.pending.closeAllFor(username, answered.approval.pending)
    // A code the stranger may be holding goes too. A password account's redeem
    // is shut by the password lock; a passwordless account has no such lock.
    if (signed.account.passwordless === true) ctx.v2.joinCodes.voidFor(username)
    // §06: every device is told. The queue is the pending sign-ins, closed above.
    ctx.v2.events.append(username, { kind: 'not-me' })
  }
  noContent(ctx.response)
}

// ── the authenticator ─────────────────────────────────────────────────────

/**
 * The secret, shown once: as a QR to scan, as base32 to type, and as the
 * otpauth URL for an app that takes one. All three of the same thing, because
 * a person enrolling an authenticator is at a phone with a camera OR at a
 * keyboard, and being told to pick is worse than being given both.
 *
 * NOTHING HERE IS LOGGED. The matrix IS the secret — a photograph of it
 * enrols the account elsewhere — so it goes into one private, no-store answer
 * and nowhere else.
 *
 * INACTIVE UNTIL CONFIRMED, which is what makes CANCEL free: an enrolment
 * nobody finished is replaced by the next `beginTotp`, and until a code proves
 * the app holds it, `totpActive` is false and the ladder never offers it.
 */
function beginTotp(ctx: V2Context, username: string): void {
  if (ctx.v2.factors.store.totpActive(username)) {
    refuseFactor(ctx.response, 409, 'totp_active')
    return
  }
  const started = ctx.v2.factors.store.beginTotp(username)
  json(ctx.response, 201, { ...started, qr: qrRows(started.otpauth) })
}

async function confirmTotp(ctx: V2Context, username: string): Promise<void> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  if (ctx.v2.factors.store.get(username).totp === null) {
    refuseFactor(ctx.response, 400, 'totp_not_started')
    return
  }
  // A code proves the app holds the secret. Until one does, the factor is not
  // active and the ladder does not offer it.
  if (!ctx.v2.factors.store.confirmTotp(username, body.value.code)) {
    refuseFactor(ctx.response, 401, 'bad_code')
    return
  }
  noContent(ctx.response)
}

// ── passkeys ──────────────────────────────────────────────────────────────

/**
 * ONE LINE PER ENROLMENT OUTCOME, so the next "a passkey cannot be added" is
 * in the registry log instead of only on somebody's screen. Never a name, a
 * credential or an id: the outcome and where it happened.
 */
export const enrolLog = (ctx: V2Context, line: string): void => ctx.v2.auth?.log(`passkey enrolment: ${line}`)

/**
 * What the shared gate just said, read back from the state it judged: a
 * passwordless account brings no password, so the gate answered the alarm,
 * the missing provider trip, or the ladder.
 */
function gateRefusal(ctx: V2Context, username: string): string {
  if (ctx.v2.factors.store.mustChangePassword(username)) return 'password_change_required'
  return hasStepUpFactor(ctx, username) ? 'step_up' : 'provider_required'
}

function passkeyOptions(ctx: V2Context, username: string, displayName: string): void {
  json(ctx.response, 200, creationOptions(ctx, username, displayName, ctx.v2.factors.challenges.issue(`enrol|${username}`)))
}

/**
 * WHAT navigator.credentials.create IS ASKED FOR, wherever the ceremony runs.
 * The rpId is the relying party's: on the auth origin it is still the
 * product's host, so a passkey made there opens the account on both.
 */
export function creationOptions(ctx: V2Context, username: string, displayName: string, challenge: string): Record<string, unknown> {
  const { rpId } = relyingParty(ctx)
  const known = ctx.v2.factors.store.passkeys(username)
  return {
    challenge,
    rp: { id: rpId, name: 'Cookrew' },
    user: {
      id: ctx.v2.factors.store.userHandle(username),
      name: username,
      displayName: displayName.trim() === '' ? username : displayName.trim()
    },
    // ES256 first, Ed25519 second — the two this registry can verify.
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -8 }
    ],
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    // Attestation is trusted on first use, so asking for one would be asking
    // for a certificate chain we have already decided not to read.
    attestation: 'none',
    timeout: 120_000,
    excludeCredentials: known.map((k) => ({ type: 'public-key', id: k.credentialId }))
  }
}

async function addPasskey(ctx: V2Context, username: string): Promise<void> {
  const body = await readJsonBody(ctx.request, ATTESTATION_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const credential = body.value.credential
  if (typeof credential !== 'object' || credential === null || Array.isArray(credential)) {
    refuse(ctx.response, 400, 'malformed')
    return
  }
  const inner = (credential as { response?: unknown }).response
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
    refuse(ctx.response, 400, 'malformed')
    return
  }
  const { clientDataJSON, attestationObject } = inner as Record<string, unknown>
  const challenge = spendChallenge(ctx.v2.factors.challenges, `enrol|${username}`, clientDataJSON)
  if (challenge === null) {
    enrolLog(ctx, 'refused why=challenge at=me')
    refuseFactor(ctx.response, 401, 'passkey_refused')
    return
  }
  const { origin, rpId } = relyingParty(ctx)
  const read = parseRegistration({ clientDataJSON, attestationObject }, { challenge, origin, rpId })
  if (!read.ok) {
    enrolLog(ctx, 'refused why=attestation at=me')
    refuseFactor(ctx.response, 400, 'passkey_refused')
    return
  }
  const added = ctx.v2.factors.store.addPasskey(username, {
    credentialId: read.credentialId,
    jwk: read.jwk,
    name: body.value.name,
    signCount: read.signCount
  })
  if (!added.ok) {
    const error = addRefusal(added.reason)
    enrolLog(ctx, `refused why=${error} at=me`)
    refuseFactor(ctx.response, added.reason === 'bad_name' ? 400 : 409, error)
    return
  }
  enrolLog(ctx, 'added at=me')
  json(ctx.response, 201, { id: added.passkey.id, name: added.passkey.name, addedAt: added.passkey.addedAt })
}

/** The store's refusal, in the ladder's words. */
export const addRefusal = (reason: 'too_many' | 'already_known' | 'bad_name'): 'passkey_limit' | 'passkey_known' | 'bad_name' =>
  reason === 'too_many' ? 'passkey_limit' : reason === 'already_known' ? 'passkey_known' : 'bad_name'
