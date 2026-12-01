import type { AdmittedDevice } from './admitted-devices'
import type { PhoneInvite } from '../shared/join-code'
import type {
  AccountRefusal,
  AccountStatus,
  AccountResult,
  ApprovalAsked,
  SignInAnswer,
  UsernameCheck,
} from '../shared/account-v2'
import { isTypedFactor } from './account-ladder'
import type { DeviceCode, TripProof } from './account-oauth'
import { isBrowserIntent, type BrowserCode } from './account-browser-auth'
import { isProviderId, type ProviderId, type ProviderOffer } from '../shared/oauth'
import type { StepUpAct, StepUpProof } from '../shared/step-up'
import type { PairingHandout } from '../shared/account-v2'
import type { AccountDevice, AccountProfile } from '../shared/account-v2'
import type {
  ApprovalDecision,
  ApprovalRequest,
  FactorsView,
  PasskeySummary,
  TotpEnrolment,
} from '../shared/account-approvals'
import type { SeatFace, SeatsSurface } from '../shared/seats'
import type { Accounts } from './account-v2'
import type { DecideOutcome, Requests } from './requests'
import type { AnsweredRow, QueueRow, RowAction } from '../shared/account-requests'
import { seatsSurface, teamForSlug, type DoorSeats, type ServedTeamRef } from './door-seats'
import type { Factors } from './factors'
import type { AccountDoor } from './login-cli'
import { machineCopy } from '../shared/machine-words'
import type { IdleLock, UnlockOutcome } from './lock'

/**
 * THE ACCOUNT'S IPC, and why it is a module rather than twelve lines in index.
 *
 * Every channel here is OWNER-ONLY. Not "IPC, therefore private" — the app
 * renders pages it did not author (browser cards, install pages, presets that
 * ship a URL), and the account surface can claim a name, revoke a device and
 * mint recovery codes. So this module never touches ipcMain at all: it hands
 * main a table of handlers, and main registers each one through the same
 * `ownerOnly` wrapper the grant surface uses (owner-grant.ts, isOwnerSender).
 * A channel that forgets the wrapper is then a missing argument, not a silent
 * hole.
 *
 * NOTHING SECRET CROSSES THE BRIDGE. The status is public facts about the
 * account; the private key, the session token and the unlock verifier stay in
 * main. The renderer never needs them and a renderer that had them would put
 * them one XSS away from a page the owner browsed to.
 */

/** What main hands the handlers so they can answer without importing index. */
export interface AccountIpcDeps {
  accounts: Accounts
  lock: IdleLock
  /**
   * The account password, just typed at this lock and checked: the one moment
   * this machine can prove itself to its account's others, once
   * (index.ts · trustThisMachine). Never a passcode.
   */
  onAccountPassword?: (password: string) => void
  /**
   * THE ONE QUEUE (D11) — the sign-ins waiting for a nod. The producer of
   * `status.requests`, the count the avatar's badge shows.
   */
  requests: Requests
  /** The second-factor ladder (D3): passkeys, the authenticator app. */
  factors: Factors
  /** COOKREW_HANDLE, when serving was pointed at a name by the environment. */
  envUsername: string | null
  /**
   * THE HANDLE THIS MAC HELD BEFORE PASSWORDS (phase 6), or null.
   *
   * Read at boot, when it decides what the claim sheet is FOR: a Mac with a
   * key and no account is not claiming a name, it is setting a password on
   * the one it already serves under.
   */
  legacy?: { handle: string } | null
  /** This Mac's workspaces, by id and name — never their content (P1). */
  workspaces: () => readonly { id: string; name: string }[]
  /**
   * The one URL the popout draws as a QR (pairing-handout.ts). Owner-only
   * like everything else here, and for a sharper reason than the rest: it
   * carries the live pairing token, so any page that could read it could pair
   * itself. That is the trade v2.1 makes deliberately — one credential shown
   * in two places (this sheet and `cookrew mobile`) beats three that can
   * disagree, and this channel is behind the same ownerOnly wrapper that
   * guards claiming a name and revoking a device.
   */
  pairingHandout?: () => PairingHandout | null
  /** Phones this Mac has admitted, listed beside the registry's devices. */
  admitted?: {
    list: () => readonly AdmittedDevice[]
    forget: (deviceId: string) => boolean
  }
  /** Republish the reach card — the reachability toggle's other half. */
  publishReach?: (reason: string) => void
  /**
   * THIS MAC LEFT THE ACCOUNT (v3, D12): withdraw the doors it serves and let
   * go of the relay line. Called AFTER the registry has removed the device
   * and the file is gone — a door withdrawn ahead of a refusal would be a
   * sign-out that failed and still took the team offline. The canvas is not
   * this hook's business and must stay exactly as it is.
   */
  signedOut?: () => Promise<void> | void
  /**
   * Keep the owner's display name and avatar where the mobile server can
   * reach them. The profile is a network read; the phone's avatar must not be.
   */
  rememberFace?: (face: { displayName?: string; avatar?: string | null }) => void
  /**
   * Put the pending recovery codes on disk, behind a save dialog.
   *
   * Injected because this module must stay free of Electron — it is the one
   * account surface a rendered page could try to reach, and the guard test's
   * whole premise is that it never touches ipcMain or a dialog itself. Main
   * supplies the dialog; the CODES come from the account, never from the
   * renderer, so nothing here can be talked into writing chosen bytes.
   */
  saveCodes: (codes: readonly string[]) => Promise<{ ok: boolean; reason?: string }>
  /**
   * Touch ID, where the hardware has it. Injected for the same reason as
   * `saveCodes`: this module must stay free of Electron. The OS draws the
   * prompt, so a page in the renderer has nothing to fake.
   */
  touchId?: { available: () => boolean; prompt: (reason: string) => Promise<boolean> }
  /**
   * SEATS (phase 5). Optional because a desktop that never claimed a name has
   * no seats to read and no team to grant one at — and because the four seat
   * channels must still EXIST and still refuse in that state, rather than
   * being absent and looking like a feature that was never built.
   */
  seats?: SeatsIpcDeps
}

/** What the four seat channels are wired to. */
export interface SeatsIpcDeps {
  /** Null on a desktop with no account. */
  door: DoorSeats | null
  /** The teams this desktop is serving right now. */
  serving: () => readonly ServedTeamRef[]
}

/** An IPC handler as this module writes them: args in, a value or promise out. */
export type AccountHandler = (...args: readonly unknown[]) => unknown

/**
 * The channels, named once.
 *
 * Exported so the guard test can assert the whole set is registered through
 * the owner check rather than trusting a reader to notice a thirteenth.
 */
export const ACCOUNT_CHANNELS = [
  'account:status',
  'account:activity',
  'account:check',
  'account:claim',
  // Phase 6: the same sheet, for a name this Mac already holds a key for.
  'account:migrate',
  'account:lock',
  'account:unlock',
  'account:resume',
  // v3: the second Mac — a name typed in, a fresh device key minted here. It
  // may answer the same ladder `account:resume` does, and the three rungs
  // below finish it unchanged.
  'account:signIn',
  // v3 (D8 · D12): the OTHER way onto an account — a code minted on a device
  // that is already trusted, spent once here. `join` takes the code; the
  // password is never typed on this machine. `joinCode` is the minting side,
  // and steps up for the password because it widens what the account opens
  // from.
  'account:join',
  'account:joinCode',
  // ── the second-factor ladder, on the way back in ──
  //
  // The password step is `account:resume`; these three are the rungs after a
  // 401 second_factor. They take a PENDING ID, never a password — main is
  // holding that for the length of the ladder (account-ladder.ts), so nothing
  // secret crosses the bridge a second time.
  'account:resumeCode',
  'account:resumeAsk',
  'account:resumeWait',
  'account:profile',
  'account:devices',
  'account:revoke',
  // v3 (D12): this device leaves the account. Password first, at cookrew.dev;
  // the device removed there; the file removed here; the doors withdrawn.
  'account:signOut',
  // Proof first, the account removed there, the file removed here, the doors withdrawn.
  'account:delete',
  'account:recoveryCodes',
  'account:saveRecoveryCodes',
  'account:codesSaved',
  'account:setLock',
  'account:setProfile',
  'account:workspacesReachable',
  'account:pairingUrl',
  'account:admittedDevices',
  'account:forgetAdmitted',
  // ── the one queue (D11) and the factor ladder (D3) ──
  'account:approvals',
  'account:requests',
  'account:decideRequest',
  'account:setPassword',
  'account:factors',
  'account:totpEnrol',
  'account:totpConfirm',
  'account:totpRemove',
  'account:passkeys',
  'account:passkeyOptions',
  'account:passkeyAdd',
  'account:passkeyBrowser',
  'account:passkeyRemove',
  // ── seats (phase 5) — owner-only like every other channel here ──
  'account:seats',
  'account:teamSeats',
  'account:grantSeat',
  'account:endSeat',
  // ── third-party sign-in (account-oauth.ts) ──
  //
  // The browser round trip runs in main, so nothing here carries a verifier, a
  // handoff or a ticket: the renderer names a provider and reads a status.
  'account:oauthProviders',
  'account:oauthStart',
  'account:oauthCancel',
  'account:oauthClaim',
  'account:oauthLink',
  'account:oauthUnlink',
  // ── the one sign-in page (account-browser-auth.ts) ──
  //
  // The same rule: the request, the proof, the verifier and the code stay in
  // main. Each answers 'unsupported' on a registry without the page, and the
  // surface goes the old way; the trip is ended by `account:oauthCancel`.
  'account:browserSignIn',
  'account:browserResume',
  'account:browserLink',
  // ── the passcode, for a Mac where no password was typed ──
  'account:setPasscode',
  'account:adoptPassword',
  'account:setTouchId',
  'account:unlockTouchId',
  'account:rescueUnlock',
] as const

export type AccountChannel = (typeof ACCOUNT_CHANNELS)[number]

const asString = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A sentence of main's own, in this machine's word. */
const here = (sentence: string): string => machineCopy(sentence, process.platform)

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

/**
 * Three verbs and no fourth: a button this build has never heard of is
 * refused, never guessed at. They are the row actions' own ids (D11), so what
 * arrives here is exactly what was pressed.
 */
const ROW_ACTIONS: readonly RowAction['id'][] = [
  'approve',
  'deny',
  'not-me',
]
const isRowAction = (value: unknown): value is RowAction['id'] =>
  typeof value === 'string' && (ROW_ACTIONS as readonly string[]).includes(value)

/**
 * What answering a row came to, as the card reads it: the fresh status on
 * success, and on a wrong number the count of tries left.
 */
export type RequestDecided =
  | { ok: true; value: AccountStatus }
  | Exclude<DecideOutcome, { ok: true }>

/**
 * A CHANNEL THAT WRITES TO THIS MAC ANSWERS A SENTENCE, NEVER A REJECTION.
 *
 * Locking, changing the lock delay and recording that the codes were saved
 * all WRITE ~/.cookrew/account.json. A full disk, a permission, a read-only
 * home — any of those threw out of the handler, rejected the invoke, and
 * surfaced in the renderer as one apology with no cause in it. The refusal
 * vocabulary already exists for exactly this, so these use it: the status
 * when the write happened, and a sentence naming what did not when it did
 * not.
 */
function settled(
  deps: AccountIpcDeps,
  doing: string,
  act: () => void,
): AccountResult<AccountStatus> {
  try {
    act()
    return { ok: true, value: accountStatus(deps) }
  } catch (error) {
    return { ok: false, reason: 'unknown', message: `${doing}: ${detailOf(error)}` }
  }
}

/** The same guarantee for a channel that already answers a result. */
async function attempt<T>(
  doing: string,
  run: () => Promise<AccountResult<T>>,
): Promise<AccountResult<T>> {
  try {
    return await run()
  } catch (error) {
    return { ok: false, reason: 'unknown', message: `${doing}: ${detailOf(error)}` }
  }
}

/** What a throwable can honestly be said to have told us. */
function detailOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return typeof error === 'string' && error !== '' ? error : 'the app got no reason back'
}

/** The status, rebuilt from main's own state on every ask. */
export function accountStatus(deps: AccountIpcDeps): AccountStatus {
  const account = deps.accounts.account()
  return {
    username: account?.username ?? null,
    displayName: account?.username ?? '',
    avatar: null,
    locked: deps.lock.locked,
    lockAfterMs: deps.lock.lockAfterMs,
    // THE PRODUCER, at last (phase 4): the polled queue of devices asking to
    // sign in. The seam phase 1 left is now live, and the avatar's rose badge
    // and the profile sheet's card read this one number.
    requests: deps.requests.count,
    envUsername: deps.envUsername,
    // Only until the crossing: once account.json exists this is null, and the
    // sheet is an ordinary claim sheet again.
    legacy: account === null ? (deps.legacy ?? null) : null,
    recoveryCodesSavedAt: account?.recoveryCodesSavedAt ?? null,
    recoveryCodesLeft: null,
    sessionExpired: account !== null && !deps.accounts.sessionLive(),
    // D8: this Mac joined by a code and has not met the password yet, so the
    // lock screen asks for it once and says why.
    passwordPending: deps.accounts.passwordPending(),
    passwordless: account?.passwordless === true,
    unlockBy: deps.accounts.unlockMethod(),
    lockWaits: deps.accounts.lockWaits(),
    fromTerminal: deps.accounts.isFromTerminal(),
    touchId: {
      available: deps.touchId?.available() ?? false,
      on: deps.accounts.touchIdOn(),
    },
    // Non-null only when account.json names one registry and this process is
    // talking to another — the state in which a 401 means nothing at all.
    registryMismatch: account === null ? null : deps.accounts.registryMismatch(),
    signInAgainBecause: account === null ? null : deps.accounts.signInAgainBecause(),
    workspacesReachable: account?.workspacesReachable ?? false,
  }
}

/**
 * Unlock, and — while the password is in hand — renew a dead session.
 *
 * A DELIBERATE FOLD, called out because the wire contract has no refresh. The
 * session cannot be renewed without the password (there is no refresh token by
 * design), so the only honest moment to renew is the one moment the owner
 * types it. Adding a second channel for the same secret would mean two places
 * that take a password instead of one.
 */
async function unlock(deps: AccountIpcDeps, password: string): Promise<UnlockAnswer> {
  if (deps.accounts.passwordPending()) return firstUnlock(deps, password)
  const outcome = deps.lock.unlock(password)
  if (!outcome.ok) return deps.accounts.unlockMethod() === 'passcode' ? foldOnUnlock(deps, password, outcome) : outcome
  // WHAT WAS TYPED IS A PASSCODE, and a passcode never leaves this Mac. Offered
  // to cookrew.dev below it would be a local secret in a sign-in request.
  if (deps.accounts.unlockMethod() === 'passcode') return outcome
  deps.onAccountPassword?.(password)
  if (deps.accounts.account() === null || deps.accounts.sessionLive()) return outcome
  const renewed = await deps.accounts.resume(password)
  return { ...outcome, sessionRenewed: renewed.ok }
}

/**
 * THE PASSCODE FOLDS INTO THE ACCOUNT PASSWORD ON THE FIRST UNLOCK THAT USES IT
 * (owner's ruling, 2026-11-09). On a passcode machine of an account that now
 * has a password, what was typed and did not match the passcode may be the
 * account password: cookrew.dev is asked, and a yes makes it this machine's
 * unlock from now on. The passcode keeps working until then, so nobody is
 * stranded. Only when the account HAS a password, and only for text long
 * enough to be one: a passcode typo never leaves the machine.
 */
const ACCOUNT_PASSWORD_MIN = 12

async function foldOnUnlock(deps: AccountIpcDeps, password: string, local: UnlockOutcome): Promise<UnlockAnswer> {
  // A passcode typo is short; an account password is twelve characters or more.
  // Only something that COULD be the account password leaves this machine.
  if (local.ok || local.reason !== 'wrong' || !deps.accounts.hasAccountPassword() || password.length < ACCOUNT_PASSWORD_MIN) return local
  if (!(await deps.accounts.isAccountPassword(password))) return local
  deps.accounts.foldPasscode(password)
  deps.lock.proven()
  deps.onAccountPassword?.(password)
  return { ok: true }
}

/**
 * WHAT THE LOCK CHANNEL ANSWERS — the lock's own outcomes, and one more.
 *
 * `IdleLock` answers about a password it checked itself. On the first lock of
 * a code-joined Mac there is nothing to check against and cookrew.dev is
 * asked instead (`firstUnlock`), so the channel can now also fail for a
 * reason that is not about the password at all. That arm carries the
 * registry's own refusal rather than a sentence: main does not write the
 * renderer's words, and the lock screen already maps a refusal to one.
 */
export type UnlockAnswer =
  | (UnlockOutcome & { sessionRenewed?: boolean })
  | { ok: false; reason: 'unproven'; refusal: AccountRefusal; message?: string }

/**
 * THE FIRST LOCK ON A MAC THAT JOINED BY A CODE (v3, D8).
 *
 * There is no verifier to check against: nothing was typed here, so nothing
 * could be derived (account-v2.ts · saveClaimed). cookrew.dev is the only
 * party that can say whether this is the password, and `resume` asks it —
 * landing a fresh session and, through `landSession`, WRITING THE VERIFIER.
 * From the next lock on this is an ordinary offline unlock and this function
 * is never reached again. That is the whole of "zero password on the new
 * machine until trust exists".
 *
 * THE LOCAL LOCK STILL COUNTS THE TRIES. It is asked FIRST, where it answers
 * `paused` if the pause is running and otherwise spends one try and says
 * `wrong` (its verify cannot succeed — there is nothing to verify against).
 * Only then is the registry asked, and a YES calls `proven()`, which clears
 * the count. So the five-tries-then-a-minute rule is one rule wherever the
 * password is checked, and a stolen laptop is no cheaper to guess at.
 *
 * A REFUSAL THAT IS NOT A WRONG PASSWORD IS NOT REPORTED AS ONE. A dead
 * socket, a rate limit, a ladder — none of them is the owner getting it
 * wrong, and "Not it. 4 tries left" would send them to change what they are
 * typing. Those come back as `unproven`, carrying the registry's own reason
 * for the screen to say.
 */
async function firstUnlock(deps: AccountIpcDeps, password: string): Promise<UnlockAnswer> {
  const local = deps.lock.unlock(password)
  // `ok` is unreachable while there is no verifier, and is passed through
  // rather than asserted away: if that ever changes, the lock has opened and
  // this must not be the code that argues about it.
  if (local.ok || local.reason === 'paused') return local
  // Asked with this machine's own session (the pass route checks it and counts
  // wrong tries): a fresh sign-in would now climb a second step (auth UX
  // 2026-11-09), and this machine is already signed in.
  const checked = await deps.accounts.checkAccountPassword(password)
  // A DEAD SESSION CANNOT ASK, and there is no verifier to fall back on: a
  // machine left idle past its session would be shut out by its own lock. So
  // only then the password signs in afresh, as the first unlock always did
  // (a ladder comes back `unproven`, in the registry's words).
  const proven = !checked.ok && checked.reason === 'session-expired' ? await deps.accounts.resume(password) : checked
  if (proven.ok) {
    deps.accounts.foldPasscode(password)
    deps.lock.proven()
    return { ok: true, ...(checked.ok ? {} : { sessionRenewed: true }) }
  }
  if (proven.reason === 'bad_credentials' || proven.reason === 'session-expired') return local
  return {
    ok: false,
    reason: 'unproven',
    refusal: proven.reason,
    ...(proven.ok === false && 'message' in proven && proven.message
      ? { message: proven.message }
      : {}),
  }
}

/**
 * JOIN THIS MAC TO AN ACCOUNT WITH A CODE (v3, D8).
 *
 * Same wrapper as `signIn`: a landed session is the same work to unblock —
 * the lock proven, the approvals listening, the desktop filed with its
 * reach card — and the renderer is answered with the STATUS, never the file,
 * which holds a private key.
 */
async function join(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<AccountStatus>> {
  const fields = asRecord(input)
  const name = fields.name === undefined ? undefined : asString(fields.name)
  const result = await deps.accounts.join({
    code: asString(fields.code),
    ...(name ? { name } : {}),
  })
  return result.ok ? { ok: true, value: signedIn(deps) } : result
}

/**
 * THE SESSION ENDED — trade the password for a new one.
 *
 * A SEPARATE CHANNEL FROM UNLOCK, and the live bug is the argument for it.
 * `unlock` checks the password against the LOCAL verifier first, and after a
 * password change made on the web that verifier holds the old one: the new
 * password fails the offline check before it is ever offered to cookrew.dev,
 * and the old one is refused there. Neither opens anything, and the owner is
 * left typing correct passwords into a box that keeps coming back.
 *
 * So this goes STRAIGHT to /v2/sessions with the existing device — which is
 * still attached, so there is no ladder to climb — and `resume` re-derives the
 * local verifier from the password the registry accepted. One password again.
 */
async function resume(
  deps: AccountIpcDeps,
  password: string,
): Promise<SignInAnswer<AccountStatus>> {
  const held = deps.accounts.account() !== null
  const result = await deps.accounts.resume(password)
  if (result.ok) return { ok: true, value: signedIn(deps) }
  // The file went during that call: the account was deleted elsewhere, and this
  // Mac winds down as it would for a sign-out, doors included.
  return held && deps.accounts.account() === null ? leftTheAccount(deps) : result
}

/**
 * THE SECOND MAC: sign in with the password to an account this Mac has never
 * held (v3, D9 · D10). Same wrapper as `resume`: a landed session is the same
 * work to unblock — lock proven, approvals listening, reach published — and
 * a ladder is handed up as-is for the same three rungs to climb.
 *
 * Shape is checked here and nothing more: an empty name is refused without a
 * socket, but the password is not measured — it is an existing account's,
 * and only cookrew.dev knows whether it is right.
 */
async function signIn(
  deps: AccountIpcDeps,
  input: unknown,
): Promise<SignInAnswer<AccountStatus>> {
  const fields = asRecord(input)
  const name = fields.name === undefined ? undefined : asString(fields.name)
  const result = await deps.accounts.signIn({
    username: asString(fields.username),
    password: asString(fields.password),
    ...(name ? { name } : {}),
  })
  return result.ok ? { ok: true, value: signedIn(deps) } : result
}

/**
 * A RUNG OF THE LADDER: the authenticator's six digits, or a rescue code.
 *
 * It takes the pending id and the code and NOTHING ELSE. The password that
 * opened this pending is in main already; asking the renderer to hand it back
 * for every rung would put it on the bridge once per keystroke's worth of
 * retries, and would leave it in React state across a ten-minute poll.
 *
 * A factor this app cannot type is refused as `not_offered` rather than being
 * passed through — the registry would answer the same, and spending one of the
 * five tries to learn it is a try the owner does not get back.
 */
async function resumeCode(
  deps: AccountIpcDeps,
  input: unknown,
): Promise<SignInAnswer<AccountStatus>> {
  const fields = asRecord(input)
  const factor = fields.factor
  if (!isTypedFactor(factor)) return { ok: false, reason: 'not_offered' }
  const pending = asString(fields.pending)
  const finish = finisherFor(deps, pending)
  const result = await deps.accounts.resumeWithCode(pending, factor, asString(fields.code))
  return result.ok ? { ok: true, value: finish(deps) } : result
}

/** The approve rung's other half: wait for the nod, then be signed in. */
async function resumeWait(
  deps: AccountIpcDeps,
  pending: string,
  signal?: AbortSignal,
): Promise<SignInAnswer<AccountStatus>> {
  const finish = finisherFor(deps, pending)
  const result = await deps.accounts.resumeWait(pending, signal ? { signal } : {})
  return result.ok ? { ok: true, value: finish(deps) } : result
}

/**
 * THE WORK A LIVE SESSION UNBLOCKS, in one place — whatever rung landed it.
 *
 * A signed-out Mac is not a Mac with a stale token: it stopped hearing devices
 * ask to sign in, its reach card went unpublished and its relay line went
 * down, and the door read offline. None of that comes back on its own, because
 * every one of those is armed at BOOT from the account on disk. So the moment
 * a session lands, this does what a fresh claim does (see `claim` below).
 *
 * FOUR CALLERS, ONE FUNCTION. The password step and the three rungs all end
 * here, so a Mac signed in with an authenticator code is exactly as reachable
 * as one signed in with a password alone — which is the failure that started
 * this: an owner who got past the ladder would still have had a dark Mac.
 */
/**
 * REVOKE ANOTHER DEVICE — behind the password (v3, D12).
 *
 * The registry does not ask for the password on the DELETE; this Mac does,
 * because a revoke is the one thing on the Devices tab that acts on somebody
 * else's key, and a sheet left open on an unlocked Mac must not be enough to
 * do it. The step-up is the same `resume` sign-out uses, so the two verbs on
 * the tab cost the same proof.
 */
async function revoke(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<void>> {
  const record = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const deviceId = asString(record.deviceId)
  if (deviceId.length === 0) return { ok: false, reason: 'bad_device' }
  const result = await revokeAtRegistry(deps, deviceId, asString(record.password))
  // ITS ADMISSION HERE ENDS WITH IT (owner 2026-11-25): the Devices tab lists a
  // device once, so the row a revoke removed must not come back as "admitted on
  // this Mac" until the revoked-list poll prunes it a minute later.
  if (result.ok) deps.admitted?.forget(deviceId)
  return result
}

async function revokeAtRegistry(deps: AccountIpcDeps, deviceId: string, password: string): Promise<AccountResult<void>> {
  const proof = await providerProof(deps, 'revoke-device')
  if (proof !== null) return proof.ok ? deps.accounts.revokeDevice(deviceId, { stepUp: proof.value }) : proof
  const proven = await deps.accounts.stepUp(password)
  if (!proven.ok) return proven
  // The same password, carried to the registry with the act. The step-up above
  // stays: it fails early, in the sheet's own words, and it is what makes the
  // fresh session the act is then made under.
  return deps.accounts.revokeDevice(deviceId, password)
}

/**
 * SIGN OUT ON THIS MAC (v3, D12). The account class does the ordered part —
 * password, registry, file — and this does what main owns afterwards: the
 * request queue stops polling (there is no session to poll with), the doors
 * come down, and the status handed back is the one an empty avatar draws.
 */
async function signOut(deps: AccountIpcDeps, password: string): Promise<AccountResult<AccountStatus>> {
  if (deps.accounts.isPasswordless() && deps.lock.locked) return LOCKED
  if (await deps.accounts.forgetIfDeleted()) return leftTheAccount(deps)
  const result =
    deps.accounts.isPasswordless()
      ? await deps.accounts.signOutWithProvider()
      : await deps.accounts.signOutThisMac(password)
  if (!result.ok) return result
  return leftTheAccount(deps)
}

/**
 * DELETE THE ACCOUNT. The password is proved the way a revoke proves it; on an
 * account with no password the provider trip stands in. The act carries the same
 * proof, because the registry is the judge of it.
 */
async function deleteAccount(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<AccountStatus>> {
  const record = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const confirm = asString(record.confirm)
  const password = asString(record.password)
  if (await deps.accounts.forgetIfDeleted()) return leftTheAccount(deps)
  const provider = await providerProof(deps, 'delete-account')
  if (provider !== null && !provider.ok) return provider
  if (provider === null) {
    const proven = await deps.accounts.stepUp(password)
    if (!proven.ok) return proven
  }
  const removed = await deps.accounts.deleteAccount(provider === null ? password : { stepUp: provider.value }, confirm)
  if (!removed.ok) return removed
  return leftTheAccount(deps)
}

/** The account is gone from this Mac, by a sign-out or a delete. */
async function leftTheAccount(deps: AccountIpcDeps): Promise<{ ok: true; value: AccountStatus }> {
  // `cookrew logout` can leave from behind the lock, and with no account there is
  // nothing left that could open it.
  deps.lock.proven()
  deps.requests.stop()
  try {
    await deps.signedOut?.()
  } catch (error) {
    // The account is already gone from this Mac and from the registry; a door
    // that would not come down is logged, not turned into a refusal of a
    // sign-out that has already happened.
    console.error('after sign-out:', error)
  }
  return { ok: true, value: accountStatus(deps) }
}

function signedIn(deps: AccountIpcDeps): AccountStatus {
  // cookrew.dev has just asked for the password and, where the account wants
  // one, a second factor. That is more than the idle lock asks for.
  deps.lock.proven()
  return landed(deps)
}

/**
 * HOW A RUNG ENDS, read before it is climbed, while the ladder is still held.
 *
 * A password ladder opens the lock, since someone typed the password here. A
 * provider's does not: its first step answered from a browser, so its landing
 * says nothing about who is at this keyboard.
 */
const finisherFor = (deps: AccountIpcDeps, pending: string): ((deps: AccountIpcDeps) => AccountStatus) =>
  deps.accounts.providerLadder(pending) ? landed : signedIn

/**
 * A SESSION LANDED, without opening the lock.
 *
 * A provider's answer is not proof a person is at this keyboard: a browser
 * already signed in answers by itself. So a provider landing does the work a
 * session unblocks and leaves the lock exactly as it found it.
 */
function landed(deps: AccountIpcDeps): AccountStatus {
  deps.requests.start()
  // The reach publisher refreshes the canvas link and files the desktop with
  // its addresses; without one wired, the plain registration still happens so
  // the Workspaces tab is not empty until the next boot.
  if (deps.publishReach) deps.publishReach('signed in again')
  else void deps.accounts.registerDesktop(deps.workspaces()).catch(() => undefined)
  return accountStatus(deps)
}

/**
 * Claiming answers with the STATUS, not the account file.
 *
 * The file holds a private key. Handing the renderer "the account it just
 * claimed" would put that key on the bridge for the convenience of drawing two
 * initials, so the sheet is told what it needs: it worked, and here is what the
 * avatar now shows.
 */
async function claim(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<AccountStatus>> {
  const record = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >
  const result = await deps.accounts.claim({
    username: asString(record.username),
    password: asString(record.password),
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
  })
  if (!result.ok) return result
  deps.lock.setLockAfterMs(result.value.lockAfterMs)
  // Register the workspaces at once: a name claimed and no desktop filed under
  // it is an account whose Workspaces tab is empty until the next boot.
  void deps.accounts.registerDesktop(deps.workspaces()).catch(() => undefined)
  // AND START LISTENING FOR THE PHONE. The poll is armed at boot only when an
  // account is already on disk, so a Mac that claims its name while running
  // never heard the first device ask to sign in — the phone waited out its
  // whole expiry against a badge that could not appear until a restart.
  deps.requests.start()
  return { ok: true, value: accountStatus(deps) }
}

/**
 * SETTING A PASSWORD ON THE NAME THIS MAC ALREADY HAS (phase 6).
 *
 * The same answer as a claim, because from the sheet's side it IS one: the
 * status, never the account file. The username is not taken from the call —
 * it is whatever the key on this Mac holds, so a renderer cannot ask for a
 * password to be set on somebody else's name.
 */
async function migrate(
  deps: AccountIpcDeps,
  input: unknown,
): Promise<AccountResult<AccountStatus>> {
  const record = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >
  const result = await deps.accounts.migrate({
    password: asString(record.password),
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
  })
  if (!result.ok) return result
  deps.lock.setLockAfterMs(result.value.lockAfterMs)
  void deps.accounts.registerDesktop(deps.workspaces()).catch(() => undefined)
  deps.requests.start()
  return { ok: true, value: accountStatus(deps) }
}

/**
 * A SEAT CHANNEL WITH NO ACCOUNT BEHIND IT REFUSES; it does not disappear.
 *
 * `no_account` is the same refusal every other call in this file gives on a
 * local-only desktop, so the tab shows one sentence for one state instead of
 * an empty pane that could equally mean "no seats yet".
 */
function seatDeps(deps: AccountIpcDeps): SeatsIpcDeps | null {
  return deps.seats?.door ? deps.seats : null
}

/** The team a slug publishes as, or the refusal that says why there is none. */
function teamOf(
  seats: SeatsIpcDeps,
  slug: unknown,
): { ok: true; team: string } | { ok: false; reason: 'no_account' | 'not_found' } {
  const team = teamForSlug(seats.serving(), asString(slug))
  // A door that is not on the relay has no published name, so it has no seats
  // — the same absence as a slug nobody is serving, and told the same way.
  return team === null ? { ok: false, reason: 'not_found' } : { ok: true, team }
}

const record = (value: unknown): Record<string, unknown> =>
  (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>

/** The whole SEATS & TEAMS tab, in one ask. */
async function seats(deps: AccountIpcDeps): Promise<AccountResult<SeatsSurface>> {
  const wired = seatDeps(deps)
  if (wired === null) return { ok: false, reason: 'no_account' }
  return {
    ok: true,
    value: await seatsSurface({ seats: wired.door, serving: wired.serving }),
  }
}

/** One team's seats — what a SERVING row redraws after a grant or an END. */
async function teamSeats(
  deps: AccountIpcDeps,
  slug: unknown,
): Promise<AccountResult<readonly SeatFace[]>> {
  const wired = seatDeps(deps)
  if (wired === null || wired.door === null) return { ok: false, reason: 'no_account' }
  const team = teamOf(wired, slug)
  if (!team.ok) return team
  return wired.door.forTeam(team.team)
}

async function grantSeat(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<SeatFace>> {
  const wired = seatDeps(deps)
  if (wired === null || wired.door === null) return { ok: false, reason: 'no_account' }
  const fields = record(input)
  const team = teamOf(wired, fields.slug)
  if (!team.ok) return team
  // Trimmed HERE as well as at the registry: an empty field must not become a
  // POST that the registry answers 404 to, which reads as "no such person"
  // when the truth is that nobody typed one.
  const username = asString(fields.username).trim()
  if (username.length === 0) return { ok: false, reason: 'bad_username' }
  return wired.door.grant(team.team, username)
}

async function endSeat(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<void>> {
  const wired = seatDeps(deps)
  if (wired === null || wired.door === null) return { ok: false, reason: 'no_account' }
  const fields = record(input)
  const team = teamOf(wired, fields.slug)
  if (!team.ok) return team
  const id = asString(fields.id).trim()
  if (id.length === 0) return { ok: false, reason: 'not_found' }
  const proof = await providerProof(deps, 'end-seat')
  if (proof === null) return wired.door.end(team.team, id)
  return proof.ok ? wired.door.end(team.team, id, { stepUp: proof.value }) : proof
}

const LOCKED = { ok: false, reason: 'locked' } as const

/**
 * THE PROOF A PASSWORDLESS ACCOUNT BRINGS, or null for an account with a
 * password, whose callers carry on with what was typed.
 */
async function providerProof(deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>, act: StepUpAct): Promise<AccountResult<string> | null> {
  if (!deps.accounts.isPasswordless()) return null
  if (deps.lock.locked) return LOCKED
  const proved = await deps.accounts.providerProve(act)
  // The Mac locked during the trip: a person may have walked away, and the act
  // must not finish behind a screen that says nothing is happening.
  return deps.lock.locked ? LOCKED : proved
}

/** A join code under step-up: the password typed, or a provider's trip when there is none. */
async function mintUnderProof(
  deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>,
  current: string,
  purpose?: 'watch' | 'phone',
): Promise<AccountResult<{ code: string; expiresAt: number; url: string }>> {
  const proof = await providerProof(deps, 'mint-join-code')
  const mint = (proved: StepUpProof) => (purpose ? deps.accounts.mintJoinCode(proved, purpose) : deps.accounts.mintJoinCode(proved))
  if (proof === null) return mint(current)
  return proof.ok ? mint({ stepUp: proof.value }) : proof
}

/**
 * A join code for a watch. `here` is false when a phone asked: a provider's trip
 * opens a browser on this Mac, which nobody holding that phone may be looking at.
 */
export async function mintWatchInvite(
  deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>,
  current: string,
  here: boolean,
): Promise<{ ok: true; code: string; expiresAt: number } | { ok: false; reason: string; message?: string }> {
  // A watch's code: the only kind a watch joins with, and it joins nothing but a watch.
  const minted = await mintInvite(deps, current, here, 'watch')
  return minted.ok ? { ok: true, code: minted.code, expiresAt: minted.expiresAt } : minted
}

/** A code for a device that pairs once, under step-up; never a provider trip for someone not at this Mac. */
async function mintInvite(
  deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>,
  current: string,
  here: boolean,
  purpose: 'watch' | 'phone',
): Promise<PhoneInvite> {
  if (deps.accounts.account() === null) return { ok: false, reason: 'no_account' }
  if (!here && deps.accounts.isPasswordless()) return { ok: false, reason: 'provider_required' }
  const minted = await mintUnderProof(deps, current, purpose)
  if (!minted.ok) return { ok: false, reason: minted.reason, ...(minted.message ? { message: minted.message } : {}) }
  return { ok: true, code: minted.value.code, expiresAt: minted.value.expiresAt, url: minted.value.url }
}

/**
 * A join code for the phone app (⋯ → Phone app, owner 2026-11-16): the only code
 * a trusted phone is made by. `here` as for a watch: a provider's trip opens on
 * this Mac, so a phone asking cannot take one. The link rides along because it
 * is what the QR holds (join-code.ts · joinLink).
 */
export async function mintPhoneInvite(
  deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>,
  current: string,
  here: boolean,
): Promise<PhoneInvite> {
  return mintInvite(deps, current, here, 'phone')
}

/**
 * A PAIR CODE FOR A PHONE IN THE NEW DEVICE DIALOG (console-pair.ts): the account's PLAIN join code,
 * the one a phone joined with before the QR (ADD A PHONE, until 0.6.40). Not a phone's code: a phone
 * that joins with one waits to be kept, and the registry opens nothing for it in the meantime, not the
 * machine list and not the relay, so it could never reach the computer to be kept (QA 2026-11-30).
 */
export async function mintPairInvite(deps: Pick<AccountIpcDeps, 'accounts' | 'lock'>, current: string): Promise<PhoneInvite> {
  if (deps.accounts.account() === null) return { ok: false, reason: 'no_account' }
  const minted = await mintUnderProof(deps, current)
  if (!minted.ok) return { ok: false, reason: minted.reason, ...(minted.message ? { message: minted.message } : {}) }
  return { ok: true, code: minted.value.code, expiresAt: minted.value.expiresAt, url: minted.value.url }
}

/**
 * ADDING A WAY BACK IN, on an account whose only proof is its provider: the
 * trip comes first. On a password account `proof` is simply absent.
 */
async function withAddProof<T>(
  deps: AccountIpcDeps,
  act: (proof?: { stepUp: string }) => Promise<AccountResult<T>>,
): Promise<AccountResult<T>> {
  const proof = await providerProof(deps, 'add-factor')
  if (proof === null) return act()
  return proof.ok ? act({ stepUp: proof.value }) : proof
}

/** The proof a factor removal sends: what was typed, or a provider's. */
async function removalProof(
  deps: AccountIpcDeps,
  current: unknown,
): Promise<AccountResult<string | { stepUp: string }>> {
  const proof = await providerProof(deps, 'remove-factor')
  if (proof === null) return { ok: true, value: asString(current) }
  return proof.ok ? { ok: true, value: { stepUp: proof.value } } : proof
}

/** The terminal's way in. A landing does not unlock, as with the browser. */
async function deviceSignIn(deps: AccountIpcDeps, onCode: (code: DeviceCode) => void, signal: AbortSignal) {
  if (deps.lock.locked) return LOCKED
  const result = await deps.accounts.providerDeviceSignIn('github', { onCode, signal })
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

/** Sign in with a provider. See `landed` for why this does not unlock. */
async function oauthStart(deps: AccountIpcDeps, provider: unknown) {
  if (!isProviderId(provider)) return { ok: false as const, reason: 'not_offered' as const }
  if (deps.lock.locked) return LOCKED
  // This button is how an account with no password resumes, so it is where a Mac
  // that missed a delete finds out. Asked before any browser opens.
  if (await deps.accounts.forgetIfDeleted()) return leftTheAccount(deps)
  const result = await deps.accounts.providerSignIn(provider)
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

async function oauthClaim(deps: AccountIpcDeps, username: unknown) {
  if (deps.lock.locked) return LOCKED
  const result = await deps.accounts.providerClaim(asString(username))
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

/** What proves a link or an unlink: the password typed, or a provider trip. */
async function linkProof(
  deps: AccountIpcDeps,
  act: StepUpAct,
  current: unknown,
): Promise<AccountResult<{ current: string } | { stepUp: string }>> {
  const proof = await providerProof(deps, act)
  if (proof === null) return { ok: true, value: { current: asString(current) } }
  return proof.ok ? { ok: true, value: { stepUp: proof.value } } : proof
}

function oauthLink(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<void>> {
  return linkUnderProof(deps, input, (provider, proof) => deps.accounts.providerLink(provider, proof))
}

/**
 * LINK ON THE PAGE, under the same fresh proof. An older registry answers
 * 'unsupported' having seen nothing, so that proof is still unspent and goes
 * the old way in the same act: a rescue code is never asked for twice.
 */
function browserLink(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<void>> {
  return linkUnderProof(deps, input, async (provider, proof) => {
    const viaPage = await deps.accounts.browserLink(provider, proof)
    if (viaPage.ok || viaPage.reason !== 'unsupported') return viaPage
    return deps.accounts.providerLink(provider, proof)
  })
}

async function linkUnderProof(
  deps: AccountIpcDeps,
  input: unknown,
  link: (provider: ProviderId, proof: TripProof) => Promise<AccountResult<void>>,
): Promise<AccountResult<void>> {
  const fields = asRecord(input)
  if (!isProviderId(fields.provider)) return { ok: false, reason: 'not_offered' }
  if (deps.lock.locked) return LOCKED
  const { provider, rescue, current } = fields
  return deps.accounts.providerAct(async () => {
    // The provider that would prove this is the one that was lost.
    const proof =
      typeof rescue === 'string' && rescue !== ''
        ? await rescueProof(deps, provider, rescue)
        : await linkProof(deps, 'link-provider', current)
    return proof.ok ? link(provider, proof.value) : proof
  })
}

/** Sign in or create on the page. A landing does not unlock, as with a provider. */
async function browserSignIn(deps: AccountIpcDeps, intent: unknown, username: unknown) {
  if (!isBrowserIntent(intent)) return { ok: false as const, reason: 'not_offered' as const }
  if (deps.lock.locked) return LOCKED
  const prefill = asString(username).trim()
  const result = await deps.accounts.browserSignIn(intent, prefill === '' ? {} : { username: prefill })
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

/** The session ended: the page, for this account. Where a missed delete is found, as with a provider. */
async function browserResume(deps: AccountIpcDeps) {
  if (deps.lock.locked) return LOCKED
  if (await deps.accounts.forgetIfDeleted()) return leftTheAccount(deps)
  const result = await deps.accounts.browserResume()
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

/** `cookrew login` on the page: a code to type, and a poll. A landing does not unlock. */
async function browserTerminal(
  deps: AccountIpcDeps,
  onCode: (code: BrowserCode) => void,
  signal: AbortSignal,
  username: string | null,
) {
  if (deps.lock.locked) return LOCKED
  const result = await deps.accounts.browserTerminalSignIn({ onCode, signal, ...(username === null ? {} : { username }) })
  return result.ok ? { ok: true as const, value: landed(deps) } : result
}

/** A rescue code in place of the provider. The Mac may lock while it is spent. */
async function rescueProof(
  deps: AccountIpcDeps,
  provider: ProviderId,
  code: string,
): Promise<AccountResult<{ stepUp: string }>> {
  const spent = await deps.accounts.providerRescueProof(provider, code)
  if (deps.lock.locked) return LOCKED
  return spent.ok ? { ok: true, value: { stepUp: spent.value } } : spent
}

async function oauthUnlink(deps: AccountIpcDeps, input: unknown): Promise<AccountResult<void>> {
  const fields = asRecord(input)
  if (!isProviderId(fields.provider)) return { ok: false, reason: 'not_offered' }
  if (deps.lock.locked) return LOCKED
  const { provider, current } = fields
  return deps.accounts.providerAct(async () => {
    const proof = await linkProof(deps, 'unlink-provider', current)
    return proof.ok ? deps.accounts.providerUnlink(provider, proof.value) : proof
  })
}

/**
 * CHOOSE OR CHANGE THE PASSCODE. Changing one goes through the lock's own
 * check, so a wrong guess here spends the same five tries as the lock screen.
 */
function setPasscode(deps: AccountIpcDeps, input: unknown): AccountResult<AccountStatus> {
  const fields = asRecord(input)
  if (deps.lock.locked) return LOCKED
  if (deps.accounts.unlockMethod() === 'passcode') {
    const checked = deps.lock.unlock(asString(fields.current))
    if (!checked.ok) return { ok: false, reason: checked.reason === 'paused' ? 'rate_limited' : 'bad_credentials' }
  }
  const set = deps.accounts.setPasscode(asString(fields.next))
  return set.ok ? { ok: true, value: accountStatus(deps) } : set
}

/**
 * THE ACCOUNT PASSWORD, TYPED HERE ONCE (owner, 2026-11-09): a machine signed
 * in from a terminal keeps its lock off until this; cookrew.dev confirms it
 * through this machine's own session, and it becomes the lock.
 */
async function adoptPassword(deps: AccountIpcDeps, password: unknown): Promise<AccountResult<AccountStatus>> {
  if (deps.lock.locked) return LOCKED
  const typed = asString(password)
  if (typed.length === 0) return { ok: false, reason: 'bad_credentials' }
  // THE LOCAL LOCK COUNTS THESE TRIES TOO, as at the first unlock: five wrong
  // ones buy a minute here, before cookrew.dev's own count is even reached.
  const local = deps.lock.unlock(typed)
  if (!local.ok && local.reason === 'paused') return { ok: false, reason: 'rate_limited' }
  const checked = await deps.accounts.checkAccountPassword(typed)
  if (!checked.ok) return checked
  deps.accounts.foldPasscode(typed)
  deps.lock.proven()
  return { ok: true, value: accountStatus(deps) }
}

/** Turning it on needs a passing touch: it proves a finger is enrolled here. */
async function setTouchId(deps: AccountIpcDeps, on: unknown): Promise<AccountResult<AccountStatus>> {
  if (deps.lock.locked) return LOCKED
  if (accountStatus(deps).touchId.available !== true) return { ok: false, reason: 'not_offered' }
  if (on === true && !(await deps.touchId?.prompt('turn on Touch ID for Cookrew'))) {
    return { ok: false, reason: 'cancelled' }
  }
  deps.accounts.setTouchId(on === true)
  return { ok: true, value: accountStatus(deps) }
}

async function unlockTouchId(deps: AccountIpcDeps): Promise<{ ok: boolean }> {
  if (!deps.accounts.touchIdOn() || deps.touchId?.available() !== true) return { ok: false }
  const passed = await deps.touchId.prompt('unlock Cookrew').catch(() => false)
  if (passed) deps.lock.proven()
  return { ok: passed }
}

/** Forgot the passcode. On success the lock opens and a new one is asked for. */
async function rescueUnlock(deps: AccountIpcDeps, code: unknown): Promise<AccountResult<AccountStatus>> {
  const rescued = await deps.accounts.rescuePasscode(asString(code))
  if (!rescued.ok) return rescued
  deps.lock.proven()
  return { ok: true, value: landed(deps) }
}

/** The table. Pure in, promise or value out; no Electron types anywhere. */
export function accountHandlers(deps: AccountIpcDeps): Record<AccountChannel, AccountHandler> {
  return {
    'account:status': () => accountStatus(deps),
    // THE IDLE PING, and it is guarded like everything else here. A page the
    // owner merely browsed to, pinging presence on a timer, would hold the
    // lock open forever — the setting would be on and would never fire.
    'account:activity': () => {
      deps.lock.activity()
      return deps.lock.locked
    },
    'account:check': (username: unknown): Promise<UsernameCheck> =>
      deps.accounts.checkUsername(asString(username)),
    'account:claim': (input: unknown) => claim(deps, input),
    'account:migrate': (input: unknown) => migrate(deps, input),
    'account:lock': () => settled(deps, here('This Mac could not be locked'), () => deps.lock.lock()),
    'account:unlock': (password: unknown) => unlock(deps, asString(password)),
    'account:resume': (password: unknown) => resume(deps, asString(password)),
    'account:signIn': (input: unknown) => signIn(deps, input),
    'account:join': (input: unknown) => join(deps, input),
    // The minting side (D12). The password rides the call because the
    // registry asks for it again on this route; it is spent at once and
    // nothing here keeps it.
    'account:joinCode': (current: unknown) => mintUnderProof(deps, asString(current)),
    'account:resumeCode': (input: unknown) => resumeCode(deps, input),
    'account:resumeAsk': (pending: unknown): Promise<AccountResult<ApprovalAsked>> =>
      deps.accounts.resumeAsk(asString(pending)),
    'account:resumeWait': (pending: unknown) => resumeWait(deps, asString(pending)),
    'account:profile': async (): Promise<AccountResult<AccountProfile>> => {
      const result = await deps.accounts.profile()
      // Every successful read refreshes what the phone will be shown. This is
      // the only place the face is learned, so it is the only place it is
      // remembered.
      if (result.ok) {
        deps.rememberFace?.({ displayName: result.value.displayName, avatar: result.value.avatar })
      }
      return result
    },
    'account:devices': (): Promise<AccountResult<readonly AccountDevice[]>> =>
      deps.accounts.devices(),
    'account:revoke': (input: unknown): Promise<AccountResult<void>> => revoke(deps, input),
    'account:delete': (input: unknown): Promise<AccountResult<AccountStatus>> => deleteAccount(deps, input),
    'account:signOut': (password: unknown): Promise<AccountResult<AccountStatus>> =>
      signOut(deps, asString(password)),
    'account:recoveryCodes': (): Promise<AccountResult<readonly string[]>> =>
      attempt('New recovery codes could not be made', () =>
        withAddProof(deps, (proof) => deps.accounts.recoveryCodes(proof)),
      ),
    /**
     * SAVE AS FILE. The codes are read from main's own memory, never from the
     * call — the renderer already has them on screen, and a channel that took
     * text plus a path would write whatever it was handed.
     */
    'account:saveRecoveryCodes': async (): Promise<{
      ok: boolean
      reason?: string
      message?: string
    }> => {
      try {
        const codes = deps.accounts.pendingRecoveryCodes()
        if (!codes) return { ok: false, reason: 'nothing_to_save' }
        const saved = await deps.saveCodes(codes)
        if (saved.ok) deps.accounts.markRecoveryCodesSaved()
        return saved
      } catch (error) {
        // A save dialog that raised, or a file that could not be written: the
        // sentence says which, because "try again" on a read-only disk is a
        // suggestion to repeat the same failure.
        return {
          ok: false,
          reason: 'unknown',
          message: `Those codes could not be written: ${detailOf(error)}`,
        }
      }
    },
    /** I SAVED THEM — recorded, so the RESCUE row stops saying NOT SAVED. */
    'account:codesSaved': () =>
      settled(deps, here('That could not be recorded on this Mac'), () =>
        deps.accounts.markRecoveryCodesSaved(),
      ),
    // ZERO IS A SETTING, not a missing argument: it is the OFF choice in the
    // delay picker, and it has to survive the coercion that guards this bridge.
    'account:setLock': (ms: unknown) => {
      // Turning the lock off opens it, so it cannot be turned off from behind it.
      if (deps.lock.locked) return LOCKED
      return settled(deps, here('The lock setting could not be saved on this Mac'), () => {
        const value = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : 0
        deps.accounts.setLockAfterMs(value)
        deps.lock.setLockAfterMs(value)
      })
    },
    'account:setProfile': async (patch: unknown): Promise<AccountResult<AccountProfile>> => {
      const record = (typeof patch === 'object' && patch !== null ? patch : {}) as Record<
        string,
        unknown
      >
      const result = await deps.accounts.setProfile({
        ...(typeof record.displayName === 'string' ? { displayName: record.displayName } : {}),
        ...(typeof record.avatar === 'string' || record.avatar === null
          ? { avatar: record.avatar as string | null }
          : {}),
      })
      if (result.ok) {
        deps.rememberFace?.({ displayName: result.value.displayName, avatar: result.value.avatar })
      }
      return result
    },
    // ── phase 4 ──
    //
    // The list is the POLL'S list, not a fresh call: the queue is refreshed on
    // a timer and on window focus, so a sheet that opened a socket of its own
    // would just be a third clock disagreeing with the other two.
    /**
     * THE DEVICES WAITING TO JOIN, in the shape the lock screen reads (D13).
     * The queue's own channel, with what is over beside it, is next door.
     */
    'account:approvals': (): readonly ApprovalRequest[] => deps.requests.joinRequests(),
    /**
     * THE ONE QUEUE (D11): what is waiting and what is over. Both halves in
     * one answer, because the card draws them as one list and two channels
     * would be two clocks disagreeing about which rows exist.
     *
     * The list is the POLL'S list, not a fresh call: the queue is refreshed on
     * a timer and on window focus.
     */
    'account:requests': (): { pending: readonly QueueRow[]; answered: readonly AnsweredRow[] } => ({
      pending: deps.requests.list(),
      answered: deps.requests.history(),
    }),
    /**
     * ANSWER ONE ROW. The verb is the BUTTON's own id, so the card and main
     * cannot disagree about what a press meant.
     *
     * IT ANSWERS WITH THE STATUS, so the badge is right the instant the button
     * is released — the alternative is a row that vanishes while the avatar
     * still wears a 1 until the next poll. A wrong number is the one refusal
     * that carries a count, and it is passed through rather than flattened:
     * "wrong" with no idea how much rope is left is the sentence people retype
     * into until there is none.
     */
    'account:decideRequest': async (input: unknown): Promise<RequestDecided> => {
      const record = asRecord(input)
      const action = record.action
      if (!isRowAction(action)) return { ok: false, reason: 'unknown' }
      // The alarm's proof is a provider trip here, and a provider answers for
      // whoever is at the browser. Behind the lock that is nobody we know.
      if (action === 'not-me' && deps.accounts.isPasswordless() && deps.lock.locked) return LOCKED
      const match = typeof record.match === 'string' ? record.match : undefined
      const result = await deps.requests.decide(asString(record.id), action, match)
      if (!result.ok) return result
      return { ok: true, value: accountStatus(deps) }
    },
    // The password change the registry demands after "not me" (D6). It is the
    // same call phase 1 built; this is the channel the form needed.
    'account:setPassword': async (input: unknown): Promise<AccountResult<void>> => {
      const record = asRecord(input)
      // A FIRST password for a provider-only account (owner's ruling 3): the
      // provider proves it is you, the account gets the password, and this
      // machine's passcode is folded into it.
      if (deps.accounts.isPasswordless()) {
        // Within five minutes of a verification no trip is needed; only when
        // cookrew.dev asks for one does the provider prove it is you.
        const plain = await deps.accounts.setFirstPassword(asString(record.next), null)
        if (plain.ok || plain.reason !== 'step_up') return plain
        const proof = await providerProof(deps, 'change-password')
        if (proof !== null && !proof.ok) return proof
        return deps.accounts.setFirstPassword(asString(record.next), proof === null ? null : proof.value)
      }
      return deps.accounts.setPassword({
        current: asString(record.current),
        next: asString(record.next),
      })
    },
    'account:factors': (): Promise<AccountResult<FactorsView>> => deps.factors.view(),
    // THE SECRET CROSSES THE BRIDGE ONCE, to be drawn. It is never logged on
    // either side, and the sheet holds it only while it is on screen.
    'account:totpEnrol': (): Promise<AccountResult<TotpEnrolment>> =>
      withAddProof(deps, (proof) => deps.factors.enrolTotp(proof)),
    'account:totpConfirm': (code: unknown): Promise<AccountResult<void>> =>
      deps.factors.confirmTotp(asString(code)),
    // BOTH REMOVALS CARRY THE PASSWORD. The registry gates them on it, and a
    // channel that could not pass one would be a REMOVE button that always
    // fails with a sentence about a field the card never showed.
    'account:totpRemove': async (current: unknown): Promise<AccountResult<void>> => {
      const proof = await removalProof(deps, current)
      return proof.ok ? deps.factors.removeTotp(proof.value) : proof
    },
    'account:passkeys': (): Promise<AccountResult<readonly PasskeySummary[]>> =>
      deps.factors.passkeys(),
    'account:passkeyOptions': (): Promise<AccountResult<Record<string, unknown>>> =>
      withAddProof(deps, (proof) => deps.factors.passkeyOptions(proof)),
    'account:passkeyAdd': (input: unknown): Promise<AccountResult<PasskeySummary>> => {
      const record = asRecord(input)
      return deps.factors.addPasskey({
        name: asString(record.name),
        credential: asRecord(record.credential),
      })
    },
    /**
     * ADD A PASSKEY IN A BROWSER: this Electron has no platform authenticator,
     * so the passkey is made on auth.cookrew.dev, which also runs an account's
     * provider step-up. 'unsupported' means a registry without the page, and the
     * card goes the old way.
     */
    'account:passkeyBrowser': (): Promise<AccountResult<PasskeySummary>> => {
      if (deps.lock.locked) return Promise.resolve(LOCKED)
      return deps.accounts.providerAct(() => deps.accounts.browserAddPasskey())
    },
    'account:passkeyRemove': async (id: unknown, current: unknown): Promise<AccountResult<void>> => {
      const proof = await removalProof(deps, current)
      return proof.ok ? deps.factors.removePasskey(asString(id), proof.value) : proof
    },
    'account:seats': () => seats(deps),
    'account:teamSeats': (slug: unknown) => teamSeats(deps, slug),
    'account:grantSeat': (input: unknown) => grantSeat(deps, input),
    'account:endSeat': (input: unknown) => endSeat(deps, input),
    'account:oauthProviders': (): Promise<readonly ProviderOffer[]> => deps.accounts.providers(),
    'account:oauthStart': (provider: unknown) => oauthStart(deps, provider),
    'account:oauthCancel': (): boolean => deps.accounts.providerCancel(),
    'account:oauthClaim': (username: unknown) => oauthClaim(deps, username),
    'account:oauthLink': (input: unknown) => oauthLink(deps, input),
    'account:oauthUnlink': (input: unknown) => oauthUnlink(deps, input),
    'account:browserSignIn': (intent: unknown, username: unknown) => browserSignIn(deps, intent, username),
    'account:browserResume': () => browserResume(deps),
    'account:browserLink': (input: unknown) => browserLink(deps, input),
    'account:setPasscode': (input: unknown) => setPasscode(deps, input),
    'account:adoptPassword': (password: unknown) => adoptPassword(deps, password),
    'account:setTouchId': (on: unknown) => setTouchId(deps, on),
    'account:unlockTouchId': () => unlockTouchId(deps),
    'account:rescueUnlock': (code: unknown) => rescueUnlock(deps, code),
    'account:workspacesReachable': (on: unknown) => {
      deps.accounts.setWorkspacesReachable(on === true)
      // Re-file the desktop so the change reaches cookrew.dev now rather than
      // at the next boot — the toggle's promise is about what the phone sees.
      // With reach wired, the publisher does the filing so the addresses go up
      // with the workspaces; without it, the plain register still happens.
      if (deps.publishReach) deps.publishReach('reachable toggled')
      else void deps.accounts.registerDesktop(deps.workspaces()).catch(() => undefined)
      return accountStatus(deps)
    },
    /**
     * The popout's URL — the same string `cookrew mobile` prints.
     *
     * Null when main wired no handout, or when the server has no pairing
     * token yet: the sheet then says it has nothing to show rather than
     * drawing a QR of an address that will not answer.
     */
    'account:pairingUrl': (): PairingHandout | null => deps.pairingHandout?.() ?? null,
    'account:admittedDevices': (): readonly AdmittedDevice[] => deps.admitted?.list() ?? [],
    /**
     * FORGET is local and says so. It drops the admission on this Mac; it does
     * not revoke the phone at cookrew.dev, which is a heavier act with its own
     * button. The phone stays attached to the account and has to be admitted
     * here again.
     */
    'account:forgetAdmitted': (deviceId: unknown): boolean =>
      typeof deviceId === 'string' ? (deps.admitted?.forget(deviceId) ?? false) : false,
  }
}

/**
 * THE SAME ACCOUNT, FOR `cookrew login` (login-cli.ts).
 *
 * The functions the sheet's channels call, not a second copy of them: a
 * terminal is one more surface on one sign-in path, so a machine signed in
 * from a shell ends in the same `signedIn()` as one signed in from the avatar,
 * and its desktop is filed the same way.
 */
export function accountDoor(deps: AccountIpcDeps, platform: string = process.platform): AccountDoor {
  /**
   * A MACHINE FIRST SIGNED IN THROUGH THIS DOOR is `cookrew login`'s: nobody
   * is at its screen (account-v2.ts · fromTerminal), whichever rung it landed
   * on. Only a NEW sign-in is marked: renewing the session of a machine a
   * person signed in at must not switch its working lock off. Marked before
   * the renderer can ask: `account:changed` makes it read the status in a
   * round trip, which this microtask is always ahead of.
   */
  const terminal = <T extends { ok: boolean }>(land: () => Promise<T>): Promise<T> => {
    const fresh = deps.accounts.account() === null
    return land().then((result) => {
      if (result.ok && fresh) deps.accounts.markFromTerminal()
      return result
    })
  }
  return {
    platform,
    who: () => {
      const account = deps.accounts.account()
      return {
        username: account?.username ?? null,
        passwordless: deps.accounts.isPasswordless(),
        lockWaits: deps.accounts.lockWaits(),
        deviceId: account?.deviceId ?? '',
        deviceName: account?.name ?? '',
        sessionLive: deps.accounts.sessionLive(),
        registry: account?.registry ?? null,
        mismatch: account === null ? null : deps.accounts.registryMismatch(),
        signInAgainBecause: account === null ? null : deps.accounts.signInAgainBecause(),
      }
    },
    signIn: (input) => terminal(() => signIn(deps, input)),
    join: (input) => terminal(() => join(deps, input)),
    resume: (password) => terminal(() => resume(deps, password)),
    climbCode: (pending, factor, code) => terminal(() => resumeCode(deps, { pending, factor, code })),
    askApproval: (pending) => deps.accounts.resumeAsk(pending),
    waitApproval: (pending, signal) => terminal(() => resumeWait(deps, pending, signal)),
    abandon: (pending) => deps.accounts.abandonSignIn(pending),
    signOut: (password) => signOut(deps, password),
    devices: () => deps.accounts.devices(),
    providerDevice: (onCode, signal) => terminal(() => deviceSignIn(deps, onCode, signal)),
    browserDevice: (onCode, signal, username) => terminal(() => browserTerminal(deps, onCode, signal, username)),
    providerClaim: (username) => terminal(() => oauthClaim(deps, username)),
    abandonClaim: () => deps.accounts.providerForget(),
  }
}

/**
 * Register every channel through `register`.
 *
 * Main passes a `register` that wraps each handler in `ownerOnly`, so the
 * guard is applied by construction to every channel rather than remembered
 * once per channel. The seat channels grant and end other people's access to
 * this Mac's doors, so they need it at least as much as the rest.
 *
 * Answers the same account for the terminal, built on the same deps.
 */
export function registerAccountIpc(
  register: (channel: AccountChannel, handler: AccountHandler) => void,
  deps: AccountIpcDeps,
): AccountDoor {
  const handlers = accountHandlers(deps)
  for (const channel of ACCOUNT_CHANNELS) register(channel, handlers[channel])
  return accountDoor(deps)
}
