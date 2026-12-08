import { readJsonBody } from './http'
import { overloaded, refuse, v2Json, type Signed, type V2Context } from './v2-http'
import { factorError } from './v2-factor-copy'
import { approvers, factorsFor } from './v2-factor-routes'
import { asking } from './v2-http'
import { STEP_UP_SENTENCE, isStepUpAct, type StepUpAct } from '../../src/shared/step-up'
import { freshlyVerified } from './v2-session-age'

/**
 * PROVE IT IS YOU, AGAIN, BEFORE THIS ONE.
 *
 * The session is thirty days long and renews on the device key, so the
 * password is no longer a monthly heartbeat. That is right for serving and it
 * leaves a gap: a stolen session is a month of quiet access. The step-up list
 * (src/shared/step-up.ts) is the answer — nothing in the ordinary day asks,
 * and everything that widens what the account opens from, or takes something
 * from another device, asks again.
 *
 * WHAT COUNTS AS PROOF — and one revision to V3-16's answer, argued.
 *
 *   A RUNG ALREADY CLIMBED for this act, spent once. The strongest proof, and
 *   the one the refusal offers first: same rungs as the sign-in ladder, same
 *   wire shape, same screens. The only difference is where it ends, and that
 *   difference lives in one place (finishRung).
 *
 *   OR THE CURRENT PASSWORD, whether or not the account holds a factor. V3-16
 *   took the password only from accounts with no factor, on the argument that
 *   "asking for the password would be asking for the weaker of the two". That
 *   argument is about PREFERENCE; a threshold is about SUFFICIENCY, and two
 *   facts decide it:
 *
 *     the threat this gate was built for is a STOLEN SESSION, and the password
 *     is precisely what the holder of a stolen session does not have. The one
 *     case where that stops being true — somebody else knows the password — is
 *     the not-me alarm, and the alarm closes this door above;
 *
 *     rung-only is not reachable today. Neither client can climb a step-up, so
 *     rung-only does not produce a stronger product: it produces an act that
 *     cannot be performed at all by any account holding so much as a sheet of
 *     rescue codes. An act nobody can perform is not a threshold that holds —
 *     it is a threshold somebody deletes.
 *
 *   THE HONEST COST, so that whoever tightens this can weigh it: against an
 *   attacker who has BOTH a phished password AND a stolen session, rung-only
 *   would hold and this does not. That attacker cannot simply sign in — a new
 *   device meets the ladder — so the case is real rather than theoretical.
 *   When a client can climb a step-up (V3-12/13), narrowing this to rungs for
 *   accounts that hold a factor is one condition and one test.
 *
 * `approve` is deliberately not counted as "has a factor" for choosing the
 * path, though it IS offered as a rung once the ladder starts. Every signed-in
 * caller has at least one device, so counting it would send every account down
 * the ladder and leave the password path dead code — a branch that is never
 * taken is a branch nobody notices breaking.
 *
 * AND THE ASKER IS NOT ONE OF THE DEVICES IT MAY ASK (C1).
 *
 * The gate shipped with a hole that every piece of it pointed at and none of
 * it owned. `factorsFor` offers `approve` whenever the account has ANY device;
 * the refusal hands the asker the two digits; `answerApproval` never asked who
 * answered. All three are right for a SIGN-IN, where the asking device is not
 * attached and therefore cannot hold a session at all. For a step-up the asker
 * IS attached — so a caller holding one stolen session asked for step-up, was
 * told the number in the refusal, approved its own request, and minted a join
 * code that attaches a machine for ever. The threshold was crossable by the
 * exact session it exists to stop.
 *
 * Two rules, and each is a complete answer on its own:
 *
 *   A RUNG NOBODY ELSE CAN ANSWER IS NOT OFFERED. With one device on the
 *   account, "ask my other device" has no other device; offering it is
 *   offering the caller a conversation with itself. So `approve` survives only
 *   when the account holds a device that is not the asker's.
 *
 *   AND THE NUMBER GOES ONLY WHERE IT IS FOR. The two digits exist for the
 *   approve rung and for nothing else; no rung, no number. Where the rung IS
 *   offered the digits still travel, because that is the ceremony — read off
 *   this screen, typed on the other — and the pending now records who asked,
 *   so the asker is refused by name at the answering end.
 *
 * Belt and braces on purpose. Either rule alone closes today's attack; both
 * together mean a future change to `factorsFor` cannot quietly reopen it.
 */

/** A body already read by the caller, or the caller may let this read it. */
export interface StepUpBody {
  /** The pending whose rung was climbed, when the ladder path is being finished. */
  stepUp?: unknown
  /** The password, on the no-factor path. */
  current?: unknown
}

const SMALL_BODY = 16 * 1024

/**
 * MAY THIS SITTING TRY A PASSWORD NOW? False means the refusal is already written.
 *
 * A session can reach a password check at will, so a stolen one must pay for a
 * guess what a sign-in pays, and each guess is scrypt work on the process holding
 * every door. Counted per sitting and never per account: a thief who burned the
 * account's budget would lock the owner out of changing the password.
 */
export function mayGuessPassword(ctx: V2Context, signed: Signed): boolean {
  if (overloaded(ctx.response)) return false
  if (ctx.v2.limits.sessions.take(`step-up|${signed.claims.jti}`)) return true
  refuse(ctx.response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
  return false
}

/** Does this account hold something stronger than its password? */
export function hasStepUpFactor(ctx: V2Context, username: string): boolean {
  const account = ctx.v2.accounts.get(username)
  if (account === null) return false
  return (
    ctx.v2.factors.store.hasPasskey(username) ||
    ctx.v2.factors.store.totpActive(username) ||
    account.recovery.length > 0
  )
}

/**
 * May this act happen? TRUE means yes; FALSE means the response has already
 * been written and the caller must simply return.
 *
 * The body is passed in rather than read here because most callers need it for
 * their own fields too, and reading a request twice is reading it once and
 * getting nothing the second time.
 */
export async function stepUpHeld(
  ctx: V2Context,
  signed: Signed,
  act: StepUpAct,
  body: StepUpBody
): Promise<boolean> {
  // FROM THE SESSION, never from a parameter. A gate that took the name it was
  // to check as an argument could be asked to check the wrong one, and the
  // caller it must answer about is always the caller holding the request.
  const username = signed.account.username
  const account = ctx.v2.accounts.get(username)
  if (account === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return false
  }

  /**
   * "NOT ME" CLOSES THIS DOOR TOO — before either path, so both inherit it.
   *
   * The alarm means one thing: a stranger has this password. Sign-in honours
   * it, the rung honours it, join-redeem honours it and recovery honours it;
   * this gate was built precisely so that seven copies of a boundary could not
   * drift, and it was the copy that drifted — a locked account still minted a
   * live join code to whoever typed the disowned password.
   *
   * INSIDE THE GATE RATHER THAN AT EACH CALL SITE, which is the whole argument
   * for having a gate: an act wired in tomorrow gets the alarm without anybody
   * remembering to add it.
   *
   * IT REFUSES THE LADDER AS WELL AS THE PASSWORD, even though a passkey is
   * something the stranger does not have. A step-up is permission to widen
   * what the account opens from, and an account whose owner has just said it
   * is compromised should not be widening. The owner is not stranded: they
   * still hold the sitting they pressed the alarm from, and POST
   * /v2/me/password is deliberately NOT behind this gate — it is the one act
   * that clears the alarm, and putting it behind the alarm would be a lock
   * with its key inside.
   */
  if (ctx.v2.factors.store.mustChangePassword(username)) {
    v2Json(ctx.response, 403, factorError('password_change_required'))
    return false
  }

  /**
   * FIVE MINUTES (auth UX 2026-11-09). The sensitive acts pass without asking
   * again when this sitting proved itself — a sign-in or a step-up — within
   * the last five minutes; after that they ask, whatever the session's age.
   */
  if (SENSITIVE_ACTS.has(act) && freshlyVerified(ctx.v2.accounts.session(username, signed.claims.jti), ctx.v2.now(), undefined, ctx.v2.freshWindowMs)) return true

  // A rung already climbed for THIS act, spent here and never again.
  if (ctx.v2.factors.pending.spendAuthorised(username, act, body.stepUp, signed.claims.jti)) return true

  /**
   * THE PASSWORD, WHEN ONE WAS BROUGHT. Judged on what the caller offered: a
   * caller that sends a password has asked to be judged on it, so a wrong one
   * is a wrong password rather than an invitation to climb a ladder instead.
   */
  if (typeof body.current === 'string' && body.current !== '') {
    if (!mayGuessPassword(ctx, signed)) return false
    if (!(await ctx.v2.accounts.verifyPassword(username, body.current))) {
      refuse(ctx.response, 401, 'bad_credentials')
      return false
    }
    ctx.v2.accounts.markVerified(username, signed.claims.jti, 'password')
    return true
  }

  /**
   * NO PASSWORD TO ASK FOR, SO SAY WHAT WILL DO INSTEAD.
   *
   * A provider round trip from this session is the proof a passwordless account
   * has: it arrives as `stepUp` like a climbed rung (v2-oauth-routes.ts). The
   * holder of a stolen session cannot make one, for the same reason they cannot
   * type a password.
   */
  const providers = (account.links ?? []).map((link) => link.provider)
  if (!hasStepUpFactor(ctx, username)) {
    v2Json(
      ctx.response,
      403,
      account.passwordless === true ? { ...factorError('provider_required'), providers } : factorError('password_required')
    )
    return false
  }

  /**
   * The ladder this account can climb, minus the rung the asker would be
   * answering on its own. `hasStepUpFactor` has already said there is a
   * passkey, an authenticator or a rescue code, so what is left is never
   * empty — the fail-closed branch below stays unreachable, and stays.
   */
  // Only another device that holds a session can show the request (signin-ux 12-08).
  const others = approvers(account, signed.claims.dev)
  // A delete asks for the owner's own proof. The other device would be shown an
  // ordinary join prompt, and nobody should erase an account by answering one.
  const canAsk = others.length > 0 && act !== 'delete-account'
  const next = factorsFor(ctx.v2, account).filter((factor) => factor !== 'approve' || canAsk)
  if (next.length === 0) {
    // Cannot happen — hasStepUpFactor said there is one — and it FAILS CLOSED
    // if it ever does. A gate's default branch must not be "let them through".
    v2Json(ctx.response, 403, factorError('no_factor'))
    return false
  }
  /**
   * The pending carries no device, because nothing is being attached. It is a
   * sign-in's shape around a different ending, and the `act` on it is what
   * tells `finishRung` so.
   */
  const pending = ctx.v2.factors.pending.open({
    username,
    device: null,
    deviceName: account.username,
    kind: 'account',
    address: asking(ctx),
    next,
    act,
    // Who asked, so the answering end can refuse them by name.
    opener: { jti: signed.claims.jti, device: signed.claims.dev }
  })
  v2Json(ctx.response, 401, {
    error: 'step_up',
    message: STEP_UP_SENTENCE[act],
    act,
    next,
    pending: pending.id,
    expiresAt: pending.expiresAt,
    ...(account.passwordless === true ? { providers } : {}),
    /**
     * ONLY WITH THE RUNG IT BELONGS TO. The digits are the approve rung's
     * whole mechanism — read off this screen, typed on the other one — and
     * they mean nothing to a passkey, an authenticator or a rescue code. Sent
     * unconditionally they were a number handed to a caller that could answer
     * it, which is how the threshold came to be self-crossable.
     */
    ...(next.includes('approve') ? { match: pending.match, approveOn: others.slice(0, 3) } : {})
  })
  return false
}

/**
 * THE GATE, ON AN ACCOUNT WITH NO PASSWORD. Answers whether to carry on.
 *
 * A rescue code or a factor is a way past every other step-up, so on an account
 * whose only proof is its provider, a bearer must not be able to mint one. A
 * password account is left exactly as it was: its clients send nothing here.
 */
export async function heldIfPasswordless(ctx: V2Context, signed: Signed, act: StepUpAct): Promise<boolean> {
  if (signed.account.passwordless !== true) return true
  return (await readAndStepUp(ctx, signed, act)).ok
}

/**
 * THE SENSITIVE ACTS (auth UX 2026-11-09): a verification within the last five
 * minutes, or a proof now. Adding a factor used to ask only a passwordless
 * account; it asks every account now, since a factor is a way back in.
 */
export const SENSITIVE_ACTS: ReadonlySet<StepUpAct> = new Set<StepUpAct>([
  'change-password',
  'add-factor',
  'remove-factor',
  'delete-account',
  'revoke-device'
])

/**
 * WOULD THIS ACT PASS ON FRESHNESS ALONE, for this sitting, right now? The
 * question cookrew.dev/me asks before it puts a password field in front of
 * somebody, so a person is never asked to type a password that a trip to
 * auth.cookrew.dev would then throw away. The same predicate the gates use:
 * a first password on an account holding a passkey counts the passkey alone
 * (setFirstPassword); every other five-minute act counts any verification;
 * an act that always asks is never fresh.
 */
export function freshFor(v2: V2Context['v2'], signed: Signed, act: StepUpAct): boolean {
  const { username } = signed.account
  const session = v2.accounts.session(username, signed.claims.jti)
  const account = v2.accounts.get(username)
  if (act === 'change-password' && account?.passwordless === true && v2.factors.store.hasPasskey(username)) {
    return freshlyVerified(session, v2.now(), ['passkey'], v2.freshWindowMs)
  }
  return SENSITIVE_ACTS.has(act) && freshlyVerified(session, v2.now(), undefined, v2.freshWindowMs)
}

/** GET /v2/me/step-up/:act — `freshFor`, for the caller's own sitting. */
export function answerFresh(ctx: V2Context, signed: Signed, act: string): void {
  if (!isStepUpAct(act)) {
    refuse(ctx.response, 404, 'not_found')
    return
  }
  v2Json(ctx.response, 200, { act, fresh: freshFor(ctx.v2, signed, act) }, { 'cache-control': 'private, no-store' })
}

/** Fresh enough already, or prove it now. Reads the body; answers whether to go on. */
export async function heldWhenFresh(ctx: V2Context, signed: Signed, act: StepUpAct): Promise<boolean> {
  return (await readAndStepUp(ctx, signed, act)).ok
}

/** Read a body and step up in one go, for routes that need nothing else. */
export async function readAndStepUp(
  ctx: V2Context,
  signed: Signed,
  act: StepUpAct
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  /**
   * A BODY THAT IS NOT THERE IS NOT AN ERROR HERE — it is a request with no
   * proof in it, which is exactly what this gate exists to answer.
   *
   * Most of these acts used to be a bare DELETE with no body at all, so the
   * commonest way to meet the gate is to bring nothing; "malformed" would be
   * our word for our machinery in the one place a person most needs a next
   * step. The act does not happen either way — `stepUpHeld` refuses an empty
   * proof — and the refusal says which proof is missing. Only `too_large`
   * keeps its own status, because that one really is about the bytes.
   */
  if (!body.ok && body.reason === 'too_large') {
    refuse(ctx.response, 413, 'malformed')
    return { ok: false }
  }
  const value = body.ok ? body.value : {}
  if (!(await stepUpHeld(ctx, signed, act, value as StepUpBody))) return { ok: false }
  return { ok: true, body: value }
}
