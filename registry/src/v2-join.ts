import { readJsonBody } from './http'
import { qrRows } from './v2-qr'
import { relyingParty } from './v2-factor-http'
import { asking, cookie, refuse, signedIn, v2Json, type Signed, type V2Context } from './v2-http'
import { factorError } from './v2-factor-copy'
import { stepUpHeld } from './v2-step-up'
import { isJoinPurpose, type JoinCode } from './v2-join-codes'
import { isSandboxHost, refusedAsSandbox } from './v2-sandbox'
import { phoneJoinMessage, phoneMatchCode } from './v2-phone-match'
import { verifyDeviceSignature } from './v2-reach'

/** The same ceiling the other /v2/me writes read a body under. */
const SMALL_BODY = 16 * 1024

/**
 * THE TWO ROUTES OF JOINING BY CODE. The store they stand on is a leaf
 * module (v2-join-codes.ts) so that the assembly in v2-http can hold one
 * without importing a file that imports v2-http back.
 */

/**
 * POST /v2/me/join-codes — mint one, on a device that is already trusted.
 *
 * STEP-UP, because this is the act that adds a machine to the account: the
 * session alone is not enough for anything that widens what the account can be
 * opened from. Which proof is asked for is v2-step-up's to decide — the ladder
 * when the account holds something stronger than its password, the password
 * when it does not.
 */
async function mintJoinCode(ctx: V2Context, signed: Signed): Promise<void> {
  const username = signed.account.username
  // A sandbox adds nothing to the account: no code of any purpose, asked before the body is read.
  if (refusedAsSandbox(ctx.response, signed.device)) return
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  if (body.value.purpose === 'sandbox') {
    mintSandboxCode(ctx, signed)
    return
  }
  // The step-up itself lives in one place (v2-step-up.ts) because this is one
  // of seven acts that need it, and seven copies of a security boundary drift.
  // A phone's code is shown by a machine (⋯ → Phone app): a phone or a browser signed in with
  // the password must not mint one and promote itself to a phone that needs no proof again.
  if (body.value.purpose === 'phone' && signed.device.kind !== 'desktop') {
    refuse(ctx.response, 403, 'not_machine')
    return
  }
  if (!(await stepUpHeld(ctx, signed, 'mint-join-code', body.value))) return
  /**
   * SIX AN HOUR, PER ACCOUNT. A join code is a bearer that attaches a machine,
   * and a signed-in device that can mint them without a ceiling is a way to
   * keep a supply of them alive — one always fresh, one always unspent. Six is
   * more than a person adding machines and far less than a supply.
   */
  if (!ctx.v2.limits.joinCodes.take(`join-codes|${username}`)) {
    refuse(ctx.response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  // A watch's code (⋯ → Apple Watch) is the only way a watch is made, and a phone's
  // (⋯ → Phone app) the only way a trusted phone is: each enters every machine on its pairing alone.
  const purpose = isJoinPurpose(body.value.purpose) ? body.value.purpose : undefined
  // A phone's code remembers the Mac that showed it: that Mac is the one asked to keep the phone.
  const minted = ctx.v2.joinCodes.mint(username, purpose, purpose === 'phone' ? signed.device.id : undefined)
  answerCode(ctx, minted)
}

/**
 * A SANDBOX'S CODE (purpose `sandbox`) — minted by the host machine for a
 * microVM it started, with nobody at either end (v2-sandbox.ts).
 *
 * NO STEP-UP, which is the one difference from every other code and is
 * argued: the step-up guards acts that widen what the account opens from, and
 * a sandbox opens nothing — the caller already holds full machine trust and
 * mints a device strictly weaker than itself. What it does keep is "Not me"
 * (the alarm says a stranger may be on the account; nothing is added then), a
 * ceiling of its own, and the host's id on the code, which the joined device
 * carries for good.
 */
function mintSandboxCode(ctx: V2Context, signed: Signed): void {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (!isSandboxHost(signed.device)) {
    refuse(response, 403, 'not_sandbox_host')
    return
  }
  if (v2.factors.store.mustChangePassword(username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  if (!v2.limits.sandboxCodes.take(`sandbox-codes|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  answerCode(ctx, v2.joinCodes.mint(username, 'sandbox', signed.device.id))
}

function answerCode(ctx: V2Context, minted: JoinCode): void {
  /**
   * THE CODE, THE LINK AND THE PICTURE — one answer, because they are one
   * secret in three shapes and a screen that shows all three fits every way a
   * person moves it: a phone camera, a message to another machine, or fingers.
   *
   * THE CODE IS IN THE FRAGMENT (`/join#CODE`). A fragment is never put on the
   * wire, so a scanned link does not hand the code to this registry's access
   * log, to any proxy in front of it, or to `document.referrer` on the page it
   * lands on — and the page that reads it is ours. The architecture names this
   * URL; it is built here so the QR and the link cannot disagree about it.
   *
   * The QR is rendered HERE for the same reason the authenticator's is
   * (v2-qr.ts): the CSP forbids an inline script and no encoder ships in the
   * browser bundle, so the matrix travels with the secret it encodes, on an
   * answer that is already private and never cached.
   */
  const url = `${relyingParty(ctx).origin}/join#${minted.code}`
  v2Json(ctx.response, 201, { code: minted.code, url, qr: qrRows(url), expiresAt: minted.expiresAt })
}

/**
 * POST /v2/join {code, device} — the new machine, with nothing typed on it
 * but the code.
 *
 * The shape of `redeemRecovery`: a one-shot secret, a device, and a session at
 * the end of it. No username on the wire, because the code names the account —
 * and a caller who has to guess the username as well as the code learns
 * nothing from either refusal, since both answer the same 401.
 */
async function redeemJoinCode(ctx: V2Context): Promise<void> {
  const { response, v2 } = ctx
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  /**
   * FIVE A MINUTE FROM ONE ADDRESS. Eight characters of this alphabet is forty
   * bits, so guessing is not the threat a limiter is here for — a flood is.
   * Keyed by address alone because there is no username on this route to key
   * by, and counted before the code is read so a wrong code and a malformed
   * one cost the same.
   */
  const who = asking(ctx)
  if (!v2.limits.join.take(`join|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  const spent = v2.joinCodes.spend(body.value.code)
  const username = spent?.username ?? null
  if (username === null) {
    refuse(response, 401, 'bad_credentials')
    return
  }
  /**
   * "NOT ME" LOCKS THIS DOOR TOO, exactly as it locks the recovery route. A
   * code minted before the alarm was raised is a code the stranger may be
   * holding; the owner is not stranded, since they still hold the sitting they
   * pressed the alarm from and can mint another once the password has changed.
   */
  if (v2.factors.store.mustChangePassword(username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  // A watch's code joins a watch and nothing else, a phone's code a trusted phone and nothing
  // else; any other code joins anything but a watch, and trusts no phone.
  // A phone's code always names the Mac that showed it; one that does not is a bug, and makes no phone nobody can keep.
  if (spent?.purpose === 'phone' && spent.by === undefined) {
    refuse(response, 500, 'server_error')
    return
  }
  // So does a sandbox's, the host that vouched for it: a sandbox of nobody is the same bug.
  if (spent?.purpose === 'sandbox' && spent.by === undefined) {
    refuse(response, 500, 'server_error')
    return
  }
  // A phone's code joins only a phone that proves it holds the key it names: a public key read off
  // a Mac must not put another's phone back into question (security review 2026-11-17). The code is spent either way.
  if (spent?.purpose === 'phone' && !joinProved(body.value.device, spent.code, body.value.proof)) {
    refuse(response, 401, 'bad_credentials')
    return
  }
  /*
   * A HOSTED SANDBOX'S CODE (Cookrew Cloud) joins the ordering user's account
   * only while its order is starting, from the provider machine that took it,
   * and makes no device the order already has. Spent either way.
   */
  const hosted = spent?.hostedBy
  if (hosted !== undefined && !hostedOrderWaits(v2, hosted.orderId, username, spent?.by)) {
    refuse(response, 409, 'bad_move')
    return
  }
  // A sandbox's code joins a desktop marked a sandbox of its host, and never re-marks a device the account knows otherwise.
  const attached = v2.accounts.attachDevice(username, body.value.device, {
    watch: spent?.purpose === 'watch',
    ...(spent?.purpose === 'phone' && spent.by !== undefined ? { phoneKeptBy: spent.by } : {}),
    ...(spent?.purpose === 'sandbox' && spent.by !== undefined ? { sandboxBy: spent.by } : {}),
    ...(hosted === undefined ? {} : { hostedBy: hosted })
  })
  if (!attached.ok) {
    refuse(response, attached.reason === 'bad_device' ? 400 : 401, attached.reason)
    return
  }
  if (hosted !== undefined) {
    v2.cloud.orders.attach(hosted.orderId, attached.device.id)
    // A hosted VM is joined to be worked on: its room is there from the start (v2-rooms.ts).
    v2.rooms.open(username, attached.device.id)
  }
  const session = v2.accounts.startSession(username, attached.device.id)
  if (session === null) {
    refuse(response, 500, 'malformed')
    return
  }
  const minted = v2.tokens.mintSession(username, attached.device.id, session.jti)
  v2Json(
    response,
    201,
    {
      token: minted.token,
      exp: minted.exp,
      deviceId: attached.device.id,
      username,
      // A code-joined Mac asks for the password at its first lock. When there
      // is none to ask for, it has to know now and choose a passcode instead.
      hasPassword: attached.account.passwordless !== true,
      // A phone waiting to be kept: the salt its match number is made with, and the number, which the Mac asking shows too.
      ...(attached.device.phonePending === undefined
        ? {}
        : { matchSalt: attached.device.phonePending.salt, match: phoneMatchCode(attached.device.jwk, attached.device.phonePending.salt) })
    },
    { 'set-cookie': cookie(minted.token) }
  )
}

/** Is this hosted code's order still waiting for its VM: this user's, this provider machine's, starting, with no device yet? */
function hostedOrderWaits(v2: V2Context['v2'], orderId: string, username: string, by: string | undefined): boolean {
  const order = v2.cloud.orders.get(orderId)
  return order !== null && order.user === username && order.provider.deviceId === by && order.state === 'starting' && order.deviceId === null
}

/** The device's key signed `cookrew-join/1 <code> <deviceId>` (v2-phone-match.ts · phoneJoinMessage). */
function joinProved(device: unknown, code: string, proof: unknown): boolean {
  if (typeof device !== 'object' || device === null) return false
  const { id, jwk } = device as { id?: unknown; jwk?: unknown }
  if (typeof id !== 'string' || typeof jwk !== 'object' || jwk === null) return false
  const fields = Object.entries(jwk as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')
  return verifyDeviceSignature(Object.fromEntries(fields), phoneJoinMessage(code, id), proof)
}

/**
 * The two routes, claimed ahead of `/v2/me` for the same reason phase 4's are:
 * the router's own `me` branch would otherwise swallow `/v2/me/join-codes`.
 * Answers false for anything it does not own.
 */
export function handleJoinRoute(ctx: V2Context, rest: readonly string[]): boolean {
  const { method } = ctx
  if (rest.length === 1 && rest[0] === 'join' && method === 'POST') {
    void redeemJoinCode(ctx)
    return true
  }
  if (rest.length === 2 && rest[0] === 'me' && rest[1] === 'join-codes' && method === 'POST') {
    const signed = signedIn(ctx.request, ctx.v2)
    if (signed === null) {
      refuse(ctx.response, 401, 'unauthenticated')
      return true
    }
    void mintJoinCode(ctx, signed)
    return true
  }
  return false
}
