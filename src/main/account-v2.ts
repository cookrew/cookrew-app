import { DEFAULT_REGISTRY, REGISTRY_WAS } from '../shared/launch-settings'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { registryOrigin, siteOriginOf } from './registry-origin'
import { joinLink } from '../shared/join-code'
import { RELAY_SESSION_HEADER, machineRelayPath } from '../shared/machine-relay'
import { CALLER_PASS_PATH } from './relay-caller-pass'
import { accountCallerRoute, type AccountCallerRoute } from './relay-caller-route'
import {
  DEFAULT_LOCK_AFTER_MS,
  MIN_PASSCODE,
  MIN_PASSWORD,
  RESERVED_PREFIXES,
  normaliseUsername,
  type SignInAgainReason,
  usernameProblem,
  type AccountDevice,
  type AccountDeviceInput,
  type AccountProfile,
  type AccountRefusal,
  type AccountResult,
  type ApprovalAsked,
  type ProviderSignInAnswer,
  type SignInAnswer,
  type UsernameCheck,
} from '../shared/account-v2'
import type { ProviderId, ProviderOffer } from '../shared/oauth'
import { proofBody, type StepUpAct, type StepUpProof } from '../shared/step-up'
import {
  LadderPasswords,
  NO_PASSWORD,
  askForApproval,
  climbTyped,
  stepFrom,
  waitForApproval,
  type LadderPort,
  type TypedFactor,
} from './account-ladder'
import { bodyOf, classify, plainRefusal, wireError } from './account-wire'
import { machineCopy } from '../shared/machine-words'
import { ProviderAccess, type DeviceCode, type MintedDevice, type TripProof } from './account-oauth'
import { Trips } from './account-trip'
import {
  BrowserAuth,
  type BrowserCode,
  type BrowserIntent,
  type BrowserSignInAnswer,
  type OfferedDevice,
} from './account-browser-auth'
import { legacyKey, migrateAtRegistry } from './legacy-identity'
import { renewDue, renewMessage } from '../shared/session-renew'
import type { RegistryAccount } from './registry-account'
import type { MachineProfile } from '../shared/fleet'
import type { PasskeySummary } from '../shared/account-approvals'
import { GRANT_PATHS } from '../shared/account-pair'
import { parseRoomView, parseRoomViews, type RoomView } from '../shared/rooms'
import { leftOf, roomsWireOf, type RoomsWire } from '../shared/rooms-answer'
import { parseRoomInvite, parseRoomInvitePreview, type RoomInvite, type RoomInvitePreview } from '../shared/room-invites'

export { DEFAULT_LOCK_AFTER_MS }

/**
 * THE ONE ACCOUNT FILE, and the calls that fill it.
 *
 * ~/.cookrew/account.json, 0600, written temp-and-rename. One file because
 * there is one account (architecture P2: a person is an account) and because
 * a second file is a second answer to "who is this Mac" that can disagree
 * with the first — which is the failure the v1 work actually shipped.
 *
 * WHAT IS IN IT AND WHAT IS NOT. The device's key pair, the session token the
 * registry minted, and a LOCAL unlock verifier. Not the password: the password
 * goes to cookrew.dev and nowhere else (architecture, security model line 1).
 * The verifier is scrypt over the password with a per-install salt, and it can
 * do exactly one thing — say yes or no to the same password, offline, so the
 * app can be locked and unlocked on a plane (D5).
 *
 * NOTHING HERE BLOCKS A LOCAL-ONLY DESKTOP. No file means no account, and P4
 * says that is a complete, supported state — every function below answers
 * `no_account` rather than throwing, so a caller that never claims never sees
 * an error path.
 */

/**
 * The reserved-prefix refusal, in the owner's voice.
 *
 * Exported so the renderer's copy table can carry the same words rather than a
 * second wording of the same rule.
 */
export const RESERVED_SENTENCE = (username: string): string =>
  `${RESERVED_PREFIXES.find((prefix) => username.startsWith(prefix)) ?? 'That prefix'} is reserved — pick another name.`

/** Where the account lives. `base` exists so tests never touch a real home. */
export function accountFilePath(base?: string): string {
  return path.join(base ?? cookrewHome(), 'account.json')
}

/**
 * The registry this app talks to. Overridable for a test deployment.
 *
 * Re-exported rather than read here: one setting, one reading (see
 * registry-origin.ts for what a second copy of it cost). The name stays
 * exported from this module because half the app already asks it here.
 */
export { registryOrigin }

/** A session token and the moment it stops being one, in epoch ms. */
export interface AccountSession {
  token: string
  exp: number
  /**
   * When cookrew.dev REFUSED this token, or absent while it still works.
   *
   * A session does not only die of old age. Changing the password on the web
   * ends every other session by design — including this Mac's — and the token
   * in this file keeps a perfectly good `exp` long afterwards. Judging life by
   * `exp` alone is why the surface said "your session ended" and then offered
   * nowhere to type the password: the status was derived from a clock that had
   * not run out. The refusal is recorded here so it survives a restart and so
   * `sessionLive()` can answer with what the registry actually said.
   */
  endedAt?: number
  /** Why it ended, when the reason is one the person should be told (shared/account-v2.ts · SignInAgainReason). */
  endedWhy?: SignInAgainReason
}

/** Offline unlock: scrypt over the password, salt and hash both base64url. */
export interface UnlockVerifier {
  salt: string
  hash: string
}

/** A phone that joined with a code this Mac showed, waiting for this Mac's Keep. */
export interface PendingPhone {
  readonly deviceId: string
  readonly name: string
  /** The phone's key in six digits, which the phone shows too. */
  readonly match: string
  readonly at: number
  /** When no answer becomes a Remove. */
  readonly until: number
}

const isPendingPhone = (value: unknown): value is PendingPhone => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.deviceId === 'string' && typeof v.name === 'string' && typeof v.match === 'string' && typeof v.at === 'number' && typeof v.until === 'number'
}

export interface AccountFile {
  username: string
  deviceId: string
  kind: 'desktop'
  /** This Mac's name, as the Devices tab lists it. */
  name: string
  privateKeyJwk: Record<string, unknown>
  publicKeyJwk: Record<string, unknown>
  /** The origin the account was claimed at; a key must not follow the owner. */
  registry: string
  session: AccountSession | null
  /**
   * NULL ON A MAC THAT JOINED BY A CODE and has not yet seen the password
   * (v3, D8). The first idle lock asks it once, `resume` proves it at
   * cookrew.dev, and `landSession` writes the verifier. Until then the local
   * lock has nothing to check against and says so (`passwordPending`).
   */
  unlock: UnlockVerifier | null
  /**
   * WHAT `unlock` IS A VERIFIER OF. Absent means the password, as every file
   * written before this field means it. 'passcode' is a secret that exists on
   * this Mac alone: it is never sent to cookrew.dev, and `unlock: null` here
   * means "not chosen yet" rather than "ask the registry".
   */
  unlockBy?: 'passcode'
  /** The account has no password at all: every step-up goes to the provider. */
  passwordless?: boolean
  /** Touch ID stands in for typing the lock's secret. */
  touchId?: boolean
  /**
   * SIGNED IN FROM A TERMINAL (`cookrew login`): a device code, nobody at this
   * machine's screen — a headless box the owner may only watch. Nothing is put
   * on its screen, and its lock stays off until the account password is typed
   * on it once (owner, 2026-11-09). Cleared when that happens.
   */
  fromTerminal?: boolean
  lockAfterMs: number
  claimedAt: number
  /** May cookrew.dev offer this Mac's workspaces to the account's phones? */
  workspacesReachable: boolean
  /**
   * When the owner said they had saved their recovery codes, or null.
   *
   * LOCAL by necessity: cookrew.dev cannot know whether eight codes were
   * written down. Kept in this file rather than in a setting so it travels
   * with the account it is about — a reset account has not saved anything.
   */
  recoveryCodesSavedAt: number | null
}

/** scrypt cost. Node's default N=16384; stated so a re-derive cannot drift. */
const SCRYPT = { N: 16_384, r: 8, p: 1, keylen: 32 } as const
/** Treat a session this close to expiry as already gone, so the ask is early. */
const SESSION_SKEW_MS = 60_000

function deriveUnlock(password: string, salt: string): string {
  return scryptSync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  }).toString('base64url')
}

/** A fresh verifier for a password. The password itself is never kept. */
export function unlockVerifierFor(password: string): UnlockVerifier {
  const salt = randomBytes(16).toString('base64url')
  return { salt, hash: deriveUnlock(password, salt) }
}

/** Constant-time check of a password against a stored verifier. */
export function matchesUnlock(verifier: UnlockVerifier, password: string): boolean {
  const candidate = Buffer.from(deriveUnlock(password, verifier.salt))
  const stored = Buffer.from(verifier.hash)
  if (candidate.length !== stored.length) return false
  return timingSafeEqual(candidate, stored)
}

/**
 * The device id, as a PURE FUNCTION OF THE KEY.
 *
 * Derived, not minted, so the id cannot drift from the key it names: a
 * half-written file, a restore from backup, or a second process racing the
 * first all recompute the same id from the same public key instead of
 * inventing a second identity for one device.
 *
 * The input is the RFC 7638 JWK thumbprint — the canonical member subset in
 * lexicographic order, exactly as every other implementation computes it — so
 * the registry can check the id belongs to the key it was sent with. UUID
 * SHAPE because the wire says uuid and because everything downstream (logs,
 * the Devices tab, a URL) already knows how to carry one; version 8 is the
 * RFC 9562 slot for exactly this, a UUID whose bits come from somewhere else.
 */
export function deviceIdFor(publicKeyJwk: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    crv: publicKeyJwk.crv,
    kty: publicKeyJwk.kty,
    x: publicKeyJwk.x,
  })
  const thumbprint = createHash('sha256').update(canonical).digest()
  const bytes = Buffer.from(createHash('sha256').update(thumbprint).digest().subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x80 // version 8: custom
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // variant 10: RFC 9562
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
}

/** A new Ed25519 device key, as the pair of JWKs the file stores. */
export function mintDeviceKey(): {
  privateKeyJwk: Record<string, unknown>
  publicKeyJwk: Record<string, unknown>
} {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privateKeyJwk: privateKey.export({ format: 'jwk' }) as Record<string, unknown>,
    publicKeyJwk: publicKey.export({ format: 'jwk' }) as Record<string, unknown>,
  }
}

/**
 * Sign a string with this device's key.
 *
 * The account file's own authority on the wire is a bearer session token, and
 * that is right for talking to cookrew.dev: the registry issued it and the
 * registry can revoke it. But two things this Mac says are read by parties
 * that hold no session of ours — a phone deciding whether the box answering on
 * 192.168.1.24 is really this Mac, and the registry storing a reach card it
 * will hand to other devices later. Those have to be signatures, verifiable
 * offline against the public JWK the account was claimed with.
 *
 * Ed25519, so the algorithm argument is null and the message is signed whole
 * rather than pre-hashed. Base64url out, because every one of these travels in
 * a URL or a JSON field.
 */
export function signWithDevice(account: AccountFile, message: string): string {
  const key = createPrivateKey({ key: account.privateKeyJwk as never, format: 'jwk' })
  return sign(null, Buffer.from(message, 'utf8'), key).toString('base64url')
}

/** The other half, for tests and for anyone verifying one of ours locally. */
export function verifyWithDevice(
  publicKeyJwk: Record<string, unknown>,
  message: string,
  signature: string,
): boolean {
  try {
    const key = createPublicKey({ key: publicKeyJwk as never, format: 'jwk' })
    return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

function looksLikeAccount(value: unknown): value is AccountFile {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.username === 'string' &&
    typeof record.deviceId === 'string' &&
    typeof record.privateKeyJwk === 'object' &&
    record.privateKeyJwk !== null &&
    // `unlock` may be null: a code-joined Mac has no verifier until its
    // first lock. Absent altogether is still not an account file.
    'unlock' in record &&
    (record.unlock === null || typeof record.unlock === 'object')
  )
}

/**
 * Read the account, or null.
 *
 * A file that cannot be parsed reads as NO ACCOUNT, not as an error: the app
 * is fully usable without one (P4), so the worst a corrupt file may do is put
 * the owner back in front of the claim sheet — never refuse to boot.
 */
export function loadAccount(base?: string): AccountFile | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(accountFilePath(base), 'utf8'))
    if (!looksLikeAccount(parsed)) return null
    return withoutPendingPasscode({
      ...parsed,
      workspacesReachable: parsed.workspacesReachable !== false,
      recoveryCodesSavedAt: parsed.recoveryCodesSavedAt ?? null,
    })
  } catch {
    return null
  }
}

/**
 * THERE IS NO SEPARATE PASSCODE ANY MORE (owner, 2026-11-09): the lock is the
 * account password. A file that was waiting for a passcode nobody chose holds
 * no secret at all, so it is read as exactly that — and as signed in from a
 * terminal, because nothing now says whether a person sits at this machine and
 * a modal on a headless box's screen is the thing that must not happen. A
 * passcode already CHOSEN keeps working until the password is typed here.
 */
function withoutPendingPasscode(account: AccountFile): AccountFile {
  if (account.unlockBy !== 'passcode' || account.unlock !== null) return account
  const { unlockBy: _none, ...rest } = account
  return { ...rest, fromTerminal: true }
}

/**
 * Publish the account file: 0600, temp-and-rename.
 *
 * Atomic because the file holds the device's PRIVATE KEY beside the id derived
 * from it. A torn write is not a lost setting; it is a Mac that can no longer
 * prove it is the device the registry knows.
 */
export function writeAccount(account: AccountFile, base?: string): void {
  const file = accountFilePath(base)
  const temp = `${file}.tmp`
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(temp, `${JSON.stringify(account, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  chmodSync(temp, 0o600)
  try {
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  chmodSync(file, 0o600)
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface AccountsDeps {
  /** Directory holding account.json. Defaults to ~/.cookrew. */
  base?: string
  /** Injected so tests never open a socket. */
  fetch?: FetchLike
  now?: () => number
  origin?: string
  /** Where the site's pages are (the /join link a code is shown with). Default: registry-origin.ts · siteOriginOf. */
  site?: string
  /** This Mac's name, for the Devices tab. */
  deviceName?: string
  /** `process.platform`, for the sentences that name this machine. */
  platform?: string
  /**
   * The key this Mac held at that registry before passwords (phase 6).
   *
   * A function rather than a value because it is read lazily and because a
   * test has to be able to answer it without a home directory. It NEVER
   * creates a key: asking whether this Mac was already somebody must not be
   * the act that makes it somebody.
   */
  legacy?: () => RegistryAccount | null
  /**
   * The account file changed.
   *
   * Main pushes the new status to the owner window on this. It matters most
   * for the one change nobody asked for: a session ended by a password change
   * made somewhere else, which no click on this Mac would otherwise reveal.
   */
  onChange?: () => void
  /**
   * What kind of machine this is and which app it runs, filed with
   * the desktop record so cookrew.dev can draw it (machine-profile.ts). Never
   * a serial, a hardware UUID, a MAC address or a host name. Absent = the
   * record carries neither field, exactly as before.
   */
  machine?: () => Promise<{ profile: MachineProfile; appVersion: string | null } | null>
  /**
   * The system browser, for a provider's login page. Injected because this
   * layer holds no Electron; absent means a provider sign-in cannot start.
   */
  openBrowser?: (url: string) => Promise<void> | void
  /** Will the OS bring `cookrew://` back to this process? Absent means yes. */
  schemeHandled?: () => boolean
}

/** The session a 201 carries — `{token, exp}` at the top of the body — or null when it does not. */
function sessionFrom(body: Record<string, unknown>): AccountSession | null {
  if (typeof body.token !== 'string' || typeof body.exp !== 'number') return null
  return { token: body.token, exp: body.exp }
}

/** Two origins, compared as origins: case and a trailing slash are not differences. */
const plainOrigin = (origin: string): string => origin.toLowerCase().replace(/\/+$/, '')
const sameRegistry = (a: string, b: string): boolean => plainOrigin(a) === plainOrigin(b)

/**
 * 0.6.0 MOVED THE HOME REGISTRY'S API to a host of its own, and keeps no
 * compatibility (owner, 2026-11-11): a machine that signed in before it signs
 * in again. These two names are how that one move is recognised, so the
 * machine can be TOLD ("the registry moved, sign in again") instead of being
 * left looking signed in at a registry that is "somewhere else". They are not
 * an alias: nothing signed in at the old name is treated as signed in at the
 * new one.
 */
const HOME_REGISTRY = DEFAULT_REGISTRY
const HOME_REGISTRY_WAS = REGISTRY_WAS

/**
 * An account file from before the move, opened by an app pointed at the new
 * home: the same account, at its new address, with no session. The old token
 * is not kept (nothing may use it, and nothing may find it "still honoured"
 * and quietly lift the ending). Any other file is returned as it is.
 */
function signedOutByTheMove(account: AccountFile | null, origin: string, now: number): AccountFile | null {
  if (account === null || typeof account.registry !== 'string') return account
  if (plainOrigin(account.registry) !== HOME_REGISTRY_WAS || plainOrigin(origin) !== HOME_REGISTRY) return account
  return { ...account, registry: HOME_REGISTRY, session: { token: '', exp: 0, endedAt: now, endedWhy: 'registry-moved' } }
}

/**
 * The account, as the rest of main uses it.
 *
 * Every method answers an `AccountResult` and none of them throw: a registry
 * that is down must leave a local desktop working, so "cookrew.dev did not
 * answer" is a value, never an exception that unwinds into a boot path.
 */
export class Accounts {
  private readonly base: string | undefined
  private readonly http: FetchLike
  private readonly now: () => number
  private readonly origin: string
  private readonly site: string
  private readonly deviceName: string
  private readonly platform: string
  private cached: AccountFile | null
  /**
   * A sign-in that stopped at the ladder: the name and the key minted for
   * it, waiting for the rung that lands. Held here, never on the bridge, and
   * only ever one — see `signIn`.
   */
  private signingIn: {
    /** The ladder this key is waiting on, once the registry has opened one. */
    pending?: string
    username: string
    deviceId: string
    name: string
    keys: { privateKeyJwk: Record<string, unknown>; publicKeyJwk: Record<string, unknown> }
  } | null = null
  /** The last minted batch, in memory only — never written, never logged. */
  private freshCodes: readonly string[] | null = null
  /** The last renewal failure, so the daily timer says each reason once. */
  private renewProblem: string | null = null
  /** Said once per run: a poll refused every tick must not be a log flood. */
  private saidMismatch = false
  private readonly legacy: () => RegistryAccount | null
  private readonly changed: (() => void) | undefined
  /**
   * The passwords of the sign-ins half done right now (account-ladder.ts).
   *
   * In memory, keyed by the registry's pending id, ten minutes at most. It
   * exists because the LAST act of a sign-in — re-deriving the offline unlock
   * verifier — needs the password, and every rung between the password and
   * that moment is addressed to the pending and carries none.
   */
  private readonly ladder: LadderPasswords
  private readonly machine: AccountsDeps['machine']
  private readonly provider: ProviderAccess
  /** The one sign-in page. Shares the provider's trip slot, so one Cancel ends either. */
  private readonly browser: BrowserAuth

  constructor(deps: AccountsDeps = {}) {
    this.base = deps.base
    this.http = deps.fetch ?? ((input, init) => fetch(input, init))
    this.now = deps.now ?? (() => Date.now())
    this.origin = deps.origin ?? registryOrigin()
    this.site = deps.site ?? siteOriginOf(this.origin)
    this.platform = deps.platform ?? process.platform
    this.deviceName = deps.deviceName ?? machineCopy('This Mac', this.platform)
    // NOTHING IS WRITTEN HERE. Building this must never be able to stop a boot (a folder that
    // cannot be written to), and a second process that opens the file on its way to quitting must
    // not rewrite what the running one holds. The same file and the same address give the same
    // answer every time, so a restart says it again; the next sign-in writes the new form.
    this.cached = signedOutByTheMove(loadAccount(deps.base), this.origin, this.now())
    this.legacy = deps.legacy ?? ((): RegistryAccount | null => legacyKey(this.origin, this.base))
    this.changed = deps.onChange
    this.ladder = new LadderPasswords(this.now)
    this.machine = deps.machine
    const openBrowser = deps.openBrowser ?? ((): Promise<void> => Promise.reject(new Error('no browser here')))
    const trips = new Trips({ openBrowser, schemeHandled: deps.schemeHandled ?? (() => true) })
    this.provider = new ProviderAccess(
      {
        http: this.http,
        origin: this.origin,
        now: this.now,
        openBrowser,
        schemeHandled: deps.schemeHandled ?? (() => true),
        device: () => this.providerDevice(),
        hasAccount: () => this.cached !== null,
        rememberPending: (pending, minted) => this.ladder.remember(pending, NO_PASSWORD, minted),
        land: (body, minted) => this.landSession(NO_PASSWORD, body, minted),
        authed: (pathname, body) => this.authedPost(pathname, body),
        firstLink: () => this.firstLink(),
      },
      trips,
    )
    this.browser = new BrowserAuth(
      {
        http: this.http,
        origin: this.origin,
        now: this.now,
        openBrowser,
        device: () => this.browserDevice(),
        username: () => this.cached?.username ?? null,
        // No password was in hand: the page took it, if there was one at all.
        land: (body, minted) => this.landSession(NO_PASSWORD, body, minted),
        authed: (pathname, body) => this.authedPost(pathname, body),
      },
      trips,
    )
  }

  // ── the one sign-in page (account-browser-auth.ts holds the flow) ─────────
  //
  // Each answers 'unsupported' on a registry that predates the page, having
  // proved nothing and opened nothing, and the caller goes the old way.

  /** Sign in or create on the page, or start at a provider's button there. */
  browserSignIn(intent: BrowserIntent, options: { username?: string } = {}): Promise<BrowserSignInAnswer> {
    return this.browser.signIn(intent, options)
  }

  /** The session ended: the page, for this account's name and this Mac's device. */
  browserResume(): Promise<BrowserSignInAnswer> {
    return this.browser.resume()
  }

  /** Add a provider on the page, under a fresh proof. */
  browserLink(id: ProviderId, proof: TripProof): Promise<AccountResult<void>> {
    return this.browser.link(id, proof)
  }

  /** Add a passkey on the page, where a browser can make one; the account's step-up runs there. */
  browserAddPasskey(): Promise<AccountResult<PasskeySummary>> {
    return this.browser.addPasskey()
  }

  /** The seam `cookrew login` calls: a code to type at the page, and a poll. */
  browserTerminalSignIn(options: {
    onCode: (code: BrowserCode) => void
    signal?: AbortSignal
    everyMs?: number
    username?: string
  }): Promise<BrowserSignInAnswer> {
    return this.browser.terminalSignIn(options)
  }

  /** The device a page request names, with the key that proves it, read together. */
  private browserDevice(): OfferedDevice {
    const held = this.cached
    const offered = this.providerDevice()
    const privateKeyJwk = offered.minted?.keys.privateKeyJwk ?? held?.privateKeyJwk ?? {}
    return { ...offered, privateKeyJwk }
  }

  // ── third-party sign-in (account-oauth.ts holds the flow) ─────────────────

  providers(): Promise<readonly ProviderOffer[]> {
    return this.provider.list()
  }

  providerSignIn(id: ProviderId): Promise<ProviderSignInAnswer<AccountSession>> {
    return this.provider.signIn(id)
  }

  providerClaim(username: string): Promise<SignInAnswer<AccountSession>> {
    return this.provider.claim(username)
  }

  providerLink(id: ProviderId, proof: TripProof): Promise<AccountResult<void>> {
    return this.provider.link(id, proof)
  }

  providerProve(act: StepUpAct): Promise<AccountResult<string>> {
    return this.provider.prove(act)
  }

  providerCancel(): boolean {
    return this.provider.cancel()
  }

  /** Run steps as one act, so a cancel between them ends all of it. */
  providerAct<T>(run: () => Promise<T>): Promise<T> {
    return this.provider.during(run)
  }

  providerTripping(): boolean {
    return this.provider.tripping()
  }

  /** The terminal left a proven identity unnamed: its ticket goes, and nothing else. */
  providerForget(): void {
    this.provider.forgetDeviceClaim()
  }

  /** Did a provider open this ladder? Its landing proves nobody is at this keyboard. */
  providerLadder(pending: string): boolean {
    return this.ladder.for(pending) === NO_PASSWORD
  }

  /** The seam `cookrew login --github` calls. */
  providerDeviceSignIn(
    id: ProviderId,
    options: { onCode: (code: DeviceCode) => void; everyMs?: number; signal?: AbortSignal },
  ): Promise<ProviderSignInAnswer<AccountSession>> {
    return this.provider.deviceSignIn(id, options)
  }

  /** A `cookrew://oauth#…` link. True when it belonged to the trip in flight. */
  oauthReturn(raw: string): boolean {
    return this.provider.arrive(raw)
  }

  providerUnlink(id: ProviderId, proof: TripProof): Promise<AccountResult<void>> {
    return this.authed<void>(`/v2/me/links/${id}`, {
      method: 'DELETE',
      body: JSON.stringify(proof),
      parse: false,
    })
  }

  /**
   * The device a sign-in offers: this Mac's, or a key minted for the attempt.
   *
   * The key travels with the attempt rather than through `signingIn`: a trip
   * lasts minutes, and anything that replaced shared state meanwhile would pair
   * this device's id with another attempt's keys.
   */
  private providerDevice(): { device: AccountDeviceInput; minted: MintedDevice | null } {
    const held = this.cached
    if (held !== null) {
      return {
        device: { id: held.deviceId, kind: 'desktop', name: held.name, jwk: held.publicKeyJwk },
        minted: null,
      }
    }
    const keys = mintDeviceKey()
    const deviceId = deviceIdFor(keys.publicKeyJwk)
    return {
      device: { id: deviceId, kind: 'desktop', name: this.deviceName, jwk: keys.publicKeyJwk },
      minted: { deviceId, name: this.deviceName, keys },
    }
  }

  /** A provider is lost: a rescue code proves linking a new one. */
  providerRescueProof(id: ProviderId, code: string): Promise<AccountResult<string>> {
    return this.provider.rescueProof(id, code)
  }

  private async authedPost(
    pathname: string,
    body: unknown,
  ): Promise<AccountResult<{ status: number; body: Record<string, unknown> }>> {
    const sent = await this.authedResponse(pathname, { method: 'POST', body: JSON.stringify(body) })
    if (!sent.ok) return sent
    const read = await bodyOf(sent.response)
    if (classify(sent.response.status, read).reason === 'session-expired' && !sent.response.ok) {
      this.endSession(sent.token)
    }
    return { ok: true, value: { status: sent.response.status, body: read } }
  }

  /**
   * Which provider this account proves itself with: the newest working link,
   * since an older one may be the provider a rescue code was spent to replace.
   * A paused link still answers, because the pause is about signing in.
   */
  private async firstLink(): Promise<AccountResult<ProviderId>> {
    const profile = await this.profile()
    if (!profile.ok) return profile
    const links = [...(profile.value.links ?? [])].reverse()
    const link = links.find((held) => !held.paused) ?? links[0]
    return link === undefined ? { ok: false, reason: 'provider_required' } : { ok: true, value: link.provider }
  }

  // ── the passcode: what unlocks a Mac where no password was typed ───────────

  /** The account has no password, so a provider proves what a password would. */
  isPasswordless(): boolean {
    return this.cached?.passwordless === true
  }

  /** What the lock checks: the account password, or a passcode chosen before there was none. */
  unlockMethod(): 'password' | 'passcode' {
    return this.cached?.unlockBy === 'passcode' ? 'passcode' : 'password'
  }

  /**
   * WHY THE LOCK IS OFF, when it is (owner, 2026-11-09):
   *   'set-password'   the account has no password yet, and this machine no
   *                    verifier — nothing could open the lock;
   *   'type-password'  the account has one, but this machine was signed in
   *                    from a terminal and has not seen it — the lock waits
   *                    until it is typed here once;
   *   null             the lock can close: a verifier is here, or (signed in
   *                    at this screen) the first unlock asks cookrew.dev.
   */
  lockWaits(): 'set-password' | 'type-password' | null {
    const account = this.cached
    if (account === null || account.unlock !== null) return null
    if (account.passwordless === true) return 'set-password'
    return account.fromTerminal === true ? 'type-password' : null
  }

  /**
   * Is there anything that could open the lock? Only then may it close.
   *
   * WITH NO VERIFIER YET, ONLY WHILE THE SESSION LIVES: the first unlock asks
   * cookrew.dev through it, and a fresh sign-in from a lock screen cannot
   * climb the second step (auth UX 2026-11-09). A lock closed with neither
   * would shut the owner out of their own canvas.
   */
  lockable(): boolean {
    const account = this.cached
    if (account === null || this.lockWaits() !== null) return false
    return account.unlock !== null || this.sessionLive()
  }

  /** Signed in from a terminal (`cookrew login`): nothing goes on this screen. */
  isFromTerminal(): boolean {
    return this.cached?.fromTerminal === true
  }

  /** `cookrew login` landed: nobody is at this screen. */
  markFromTerminal(): void {
    const account = this.cached
    if (account !== null && account.fromTerminal !== true) this.save({ ...account, fromTerminal: true })
  }

  /** The caller has already checked the current one (account-ipc.ts). */
  setPasscode(next: string): AccountResult<void> {
    const account = this.cached
    if (account === null) return { ok: false, reason: 'no_account' }
    if (account.unlockBy !== 'passcode') return { ok: false, reason: 'not_offered' }
    if (next.length < MIN_PASSCODE) return { ok: false, reason: 'weak_passcode' }
    this.save({ ...account, unlock: unlockVerifierFor(next) })
    return { ok: true, value: undefined }
  }

  /**
   * TOUCH ID REPLACES TYPING, whichever secret the lock holds (owner's ruling,
   * 2026-11-09): the account password or, until it is folded in, a passcode.
   */
  touchIdOn(): boolean {
    return this.cached !== null && this.cached.touchId === true && this.lockable()
  }

  setTouchId(on: boolean): void {
    const account = this.cached
    if (account) this.save({ ...account, touchId: on })
  }

  /** Does the ACCOUNT have a password now, as this machine last heard? */
  hasAccountPassword(): boolean {
    return this.cached !== null && this.cached.passwordless !== true
  }

  /**
   * A FIRST ACCOUNT PASSWORD, set from this machine (owner's ruling 3): the
   * account gets it at cookrew.dev, and this machine's lock takes it at once —
   * the passcode, if there was one, is folded into it and is gone.
   */
  async setFirstPassword(next: string, stepUp: string | null): Promise<AccountResult<void>> {
    if (next.length < MIN_PASSWORD) return { ok: false, reason: 'weak_password' }
    const result = await this.authed<void>('/v2/me/password', {
      method: 'POST',
      body: JSON.stringify({ next, ...(stepUp === null ? {} : { stepUp }) }),
      parse: false,
    })
    if (!result.ok) return result
    this.foldPasscode(next)
    return { ok: true, value: undefined }
  }

  /**
   * THE PASSCODE FOLDS INTO THE ACCOUNT PASSWORD (owner's ruling, 2026-11-09):
   * once the account password has been proved here, it is what unlocks this
   * machine, and the passcode concept goes from it.
   */
  foldPasscode(password: string): void {
    const account = this.cached
    if (account === null) return
    const { unlockBy: _gone, fromTerminal: _seen, ...rest } = account
    this.save({ ...rest, passwordless: false, unlock: unlockVerifierFor(password) })
  }

  /**
   * IS THIS THE ACCOUNT PASSWORD? Asked of cookrew.dev with this machine's live
   * session, through the device-grant route (which checks it, counts wrong
   * tries, and answers a pass this machine simply drops). No new session, so
   * no sign-in ladder: the machine is already signed in.
   */
  async isAccountPassword(password: string): Promise<boolean> {
    return (await this.checkAccountPassword(password)).ok
  }

  /** The same question, with why when the answer is not yes. */
  async checkAccountPassword(password: string): Promise<AccountResult<void>> {
    const sent = await this.authedResponse(GRANT_PATHS.grant, { method: 'POST', body: JSON.stringify({ password }) })
    if (!sent.ok) return sent
    if (sent.response.status === 201) return { ok: true, value: undefined }
    const body = await bodyOf(sent.response)
    if (sent.response.status === 401 && body.error === 'wrong') return { ok: false, reason: 'bad_credentials' }
    const refused = classify(sent.response.status, body)
    // A finished token is recorded here as on every authenticated call, so the
    // surface offers to sign in again rather than refusing this forever.
    if (refused.reason === 'session-expired') this.endSession(sent.token)
    return plainRefusal(refused)
  }

  /** What /v2/me says about the account, learned whenever it is read. */
  private learnFromProfile(profile: { hasPassword?: unknown }): void {
    const account = this.cached
    if (account !== null && account.passwordless === true && profile.hasPassword === true) {
      this.save({ ...account, passwordless: false })
    }
  }

  /**
   * FORGOT THE PASSCODE: a rescue code, and not the provider.
   *
   * A browser already signed in to the provider answers without a person, so a
   * provider proof would let anyone at an unattended Mac through the lock. A
   * rescue code is something they do not have. It clears the passcode and the
   * next one is chosen at once.
   */
  async rescuePasscode(code: string): Promise<AccountResult<void>> {
    const account = this.cached
    if (account === null) return { ok: false, reason: 'no_account' }
    if (account.unlockBy !== 'passcode') return { ok: false, reason: 'not_offered' }
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/recovery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: account.username,
          code,
          device: { id: account.deviceId, kind: 'desktop', name: account.name, jwk: account.publicKeyJwk },
        }),
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    const body = await bodyOf(response)
    if (response.status !== 201) return plainRefusal(classify(response.status, body))
    const session = sessionFrom(body)
    if (session === null) return { ok: false, reason: 'unknown' }
    // The chosen passcode is spent: from here the account password is the lock
    // (owner, 2026-11-09), never a new passcode.
    const { unlockBy: _spent, ...rest } = account
    this.save({ ...rest, session, unlock: null, touchId: false })
    return { ok: true, value: undefined }
  }

  /** SIGN OUT with a provider proof, for an account with no password to type. */
  signOutWithProvider(): Promise<AccountResult<void>> {
    return this.provider.during(async () => {
      const account = this.cached
      if (!account) return { ok: false, reason: 'no_account' }
      // Before the browser: there is no point proving anything for a refusal.
      const devices = await this.devices()
      if (devices.ok && devices.value.length <= 1) return { ok: false, reason: 'last_device' }
      const proven = await this.provider.prove('revoke-device')
      if (!proven.ok) return proven
      const removed = await this.revokeDevice(account.deviceId, { stepUp: proven.value })
      if (!removed.ok) return removed
      this.forget()
      return { ok: true, value: undefined }
    })
  }

  /**
   * The handle the key on this Mac holds at that registry, or null.
   *
   * Reported whether or not there is an account, because the two can
   * disagree and the disagreement is the interesting case: it is the key,
   * not the account, that a v1 door registration is signed with. Whether the
   * claim sheet should OFFER a crossing is a different question, answered by
   * `legacyIdentity`.
   */
  legacyHandle(): string | null {
    return this.legacy()?.handle ?? null
  }

  /** The account file as it stands, or null for a local-only desktop. */
  account(): AccountFile | null {
    return this.cached
  }

  private save(next: AccountFile): AccountFile {
    writeAccount(next, this.base)
    this.cached = next
    // Told after the write, never before: a surface that redrew from a change
    // that then failed to persist would be describing a file that does not
    // exist. Never allowed to throw into a caller — a listener that breaks
    // must not undo the write it is being told about.
    try {
      this.changed?.()
    } catch (error) {
      console.error('account change listener failed:', error)
    }
    return next
  }

  /** Why this machine must sign in again, when it is more than an ordinary ended session. */
  signInAgainBecause(): SignInAgainReason | null {
    const session = this.cached?.session
    return session?.endedAt !== undefined && session.endedWhy !== undefined ? session.endedWhy : null
  }

  /**
   * WHERE THE ACCOUNT LIVES vs WHERE THE APP IS POINTED, when they differ.
   *
   * `account.registry` is written at claim time and is the only registry that
   * can say anything about this session. Null when they agree, and null when
   * the file is old enough not to name one — there is nothing to disagree with
   * then, so everything behaves exactly as it did.
   */
  registryMismatch(): { signedInAt: string; pointedAt: string } | null {
    const pinned = this.cached?.registry
    if (typeof pinned !== 'string' || pinned.length === 0) return null
    if (sameRegistry(pinned, this.origin)) return null
    return { signedInAt: pinned, pointedAt: this.origin }
  }

  /**
   * cookrew.dev refused this token. Record it, atomically.
   *
   * The write is what makes the fix hold: `sessionLive()` then answers false,
   * `status.sessionExpired` turns true, the surface opens its password prompt,
   * and — because it is in the file — a restart does not go back to believing
   * a token the registry has already thrown away. Everything that polls
   * (approvals, the factor rows) short-circuits on the same flag rather than
   * spending a request per tick learning the same 401.
   *
   * BUT ONLY THE ACCOUNT'S OWN REGISTRY MAY END IT. The owner relaunched the
   * app with a different COOKREW_REGISTRY; that deployment knows nothing of
   * this token and answers 401 unauthenticated, and this method wrote the
   * session off — permanently, since the refusal is persisted — while it was
   * still live at the registry the account actually lives at. A 401 from
   * somewhere else is a different building saying it does not know you.
   */
  private endSession(refusedToken?: string): void {
    /**
     * THE FILE FIRST, NOT THIS PROCESS'S COPY OF IT (owner's Mac, 2026-12-08 23:44): the
     * device-key renewal filed a fresh session, and a copy of the app that still held the
     * OLD token in memory had a call refused and wrote its stale account back, ended —
     * the fresh token was gone, and the Mac sat signed out with a session the registry
     * still honoured. A refusal of a token the file no longer holds is not news.
     */
    const onDisk = loadAccount(this.base)
    if (onDisk?.session && refusedToken !== undefined && onDisk.session.token !== refusedToken && onDisk.username === this.cached?.username) {
      this.cached = onDisk
      return
    }
    const account = this.cached
    if (!account?.session || account.session.endedAt !== undefined) return
    /**
     * AND ONLY THE TOKEN THAT WAS REFUSED. 2026-09-29 23:37 UTC, the owner's
     * Mac: the device-key renewal filed a fresh session at .571, and at .881 a
     * call that had left with the OLD token came back 401 unauthenticated —
     * and this method wrote the FRESH session off. The registry honoured it
     * for its full month while the Mac refused every authed call locally for
     * five days, reach publish included, so its names fell out of DNS. A
     * refusal is about the bearer that was sent; a bearer that has since
     * been replaced is not news about the one in hand.
     */
    if (refusedToken !== undefined && account.session.token !== refusedToken) return
    const elsewhere = this.registryMismatch()
    if (elsewhere !== null) {
      if (!this.saidMismatch) {
        this.saidMismatch = true
        console.error(
          `[cookrew] ignoring a 401 from ${elsewhere.pointedAt}: this Mac is signed in at ${elsewhere.signedInAt}, so its session there stands`,
        )
      }
      return
    }
    this.save({ ...account, session: { ...account.session, endedAt: this.now() } })
  }

  /**
   * Is this name free? NEVER OPTIMISTICALLY.
   *
   * A check that guesses "free" when the registry is silent produces a claim
   * sheet whose primary is enabled and whose submission is refused — the one
   * outcome the sheet exists to prevent. Silence is `unknown` and the sheet
   * says so in the registry-down sentence.
   */
  async checkUsername(raw: string): Promise<UsernameCheck> {
    const username = normaliseUsername(raw)
    const problem = usernameProblem(username)
    if (problem === 'shape') return 'invalid'
    // Refused HERE, and named. The registry answers `bad_username` for a
    // reserved prefix, which the sheet would otherwise render as the
    // lowercase-and-dashes sentence about a name that is already lowercase.
    if (problem === 'reserved') return 'reserved'
    try {
      const response = await this.http(
        `${this.origin}/v2/accounts/${encodeURIComponent(username)}`,
        { method: 'HEAD' },
      )
      if (response.status === 200) return 'taken'
      if (response.status === 404) return 'free'
      if (response.status === 410) return 'retired'
      return 'unknown'
    } catch {
      return 'unknown'
    }
  }

  /**
   * Claim the name, and become the account's first device.
   *
   * THE FILE IS WRITTEN ONLY ON 201. Anything else — taken, weak, throttled,
   * a socket that never answered — leaves the desktop exactly as local as it
   * was. A file written ahead of the registry's answer is an app that believes
   * it owns a name somebody else holds.
   */
  async claim(input: {
    username: string
    password: string
    name?: string
  }): Promise<AccountResult<AccountFile>> {
    const username = normaliseUsername(input.username)
    const problem = usernameProblem(username)
    if (problem === 'reserved') {
      // The message is carried so the surface says the REAL reason; the reason
      // stays `bad_username` because that is what the registry would answer.
      return { ok: false, reason: 'bad_username', message: RESERVED_SENTENCE(username) }
    }
    if (problem === 'shape') return { ok: false, reason: 'bad_username' }
    if (input.password.length < MIN_PASSWORD) return { ok: false, reason: 'weak_password' }

    this.provider.reset()
    const { privateKeyJwk, publicKeyJwk } = mintDeviceKey()
    const deviceId = deviceIdFor(publicKeyJwk)
    const name = input.name?.trim() || this.deviceName
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/accounts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username,
          password: input.password,
          device: { id: deviceId, kind: 'desktop', name, jwk: publicKeyJwk },
        }),
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (response.status !== 201) {
      const refused = await wireError(response)
      // The surface keeps its password prompt open on 'session-expired'; a
      // wrong password on a resume is that same prompt again, with the sentence.
      return refused.reason === 'bad_credentials'
        ? {
            ok: false,
            reason: 'session-expired',
            ...(refused.message ? { message: refused.message } : {}),
          }
        : { ok: false, ...refused }
    }

    let body: { username?: string; deviceId?: string; session?: AccountSession }
    try {
      body = (await response.json()) as typeof body
    } catch {
      return { ok: false, reason: 'unknown' }
    }
    return {
      ok: true,
      value: this.saveClaimed({
        username: body.username ?? username,
        // The registry names the device it filed; ours is derived from the key
        // it was sent, so the two agree — but its answer is the record.
        deviceId: body.deviceId ?? deviceId,
        name,
        password: input.password,
        keys: { privateKeyJwk, publicKeyJwk },
        session: body.session ?? null,
      }),
    }
  }

  /**
   * SIGN IN ON A MAC THAT HAS NO ACCOUNT YET — the second Mac (v3, D9 · D10).
   *
   * The universal path: username and password, a device key minted here and
   * offered as a NEW device. It is `resume` with the name as an argument and
   * a fresh key instead of the one on disk; and it is `claim` in what it
   * writes — 201 lands through `saveClaimed`, so the file this Mac gets is
   * the same file a claim writes, verifier and all, because the password is
   * in hand.
   *
   * REFUSED LOCALLY ONLY FOR SHAPE. An empty or malformed name never reaches
   * the wire; a short password does — this is an existing account, and the
   * twelve-character floor is a rule for NEW passwords, not for the one the
   * owner set years ago. The registry is the judge of whether it is right.
   *
   * A device the account has not seen answers 401 second_factor, and the
   * ladder that follows is the resume ladder unchanged: the password is put
   * away under the pending id, and the rung that lands (resumeWithCode /
   * resumeWait) writes the file through `landSession`, which knows a sign-in
   * is in flight and has the minted key to file it with.
   */
  async signIn(input: {
    username: string
    password: string
    name?: string
  }): Promise<SignInAnswer<AccountFile>> {
    const held = this.cached
    if (held !== null) {
      return { ok: false, reason: 'taken', message: machineCopy(`This Mac is already @${held.username}.`, this.platform) }
    }
    const username = normaliseUsername(input.username)
    if (username === '' || usernameProblem(username) !== 'ok') {
      return { ok: false, reason: 'bad_username' }
    }

    const { privateKeyJwk, publicKeyJwk } = mintDeviceKey()
    const deviceId = deviceIdFor(publicKeyJwk)
    const name = input.name?.trim() || this.deviceName
    const minted = { username, deviceId, name, keys: { privateKeyJwk, publicKeyJwk } }
    // A sign-in that begins forgets the one before it: two ladders on one
    // Mac would be two keys, and only one of them could ever be the file.
    this.signingIn = null
    this.provider.reset()
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username,
          password: input.password,
          device: { id: deviceId, kind: 'desktop', name, jwk: publicKeyJwk },
        }),
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (response.status === 429) return { ok: false, reason: 'rate_limited' }
    const body = await bodyOf(response)
    if (response.status !== 201) {
      if (response.status === 401 && body.error === 'second_factor') {
        const step = stepFrom(body)
        if (step !== null) {
          // Exactly as resume does: the password is put away here, keyed by
          // the pending, and the minted key waits with it for the rung that
          // lands. Neither crosses the bridge again.
          this.ladder.remember(step.pending, input.password)
          this.signingIn = { ...minted, pending: step.pending }
          return {
            ok: false,
            reason: 'second_factor',
            step,
            ...(typeof body.message === 'string' ? { message: body.message } : {}),
          }
        }
      }
      const refused = classify(response.status, body)
      // The surface keeps its password prompt open on 'session-expired'; a
      // wrong password here is that same prompt again, with the sentence.
      return refused.reason === 'bad_credentials'
        ? {
            ok: false,
            reason: 'session-expired',
            ...(refused.message ? { message: refused.message } : {}),
          }
        : plainRefusal(refused)
    }
    const session = sessionFrom(body)
    if (session === null) return { ok: false, reason: 'unknown' }
    return {
      ok: true,
      value: this.saveClaimed({
        // The registry names what it filed; ours is derived from the key it
        // was sent, so the two agree — but its answer is the record.
        username: typeof body.username === 'string' ? body.username : username,
        deviceId: typeof body.deviceId === 'string' ? body.deviceId : deviceId,
        name,
        password: input.password,
        keys: minted.keys,
        session,
      }),
    }
  }

  /**
   * JOIN BY A CODE — the second Mac, with nothing typed on it but the code
   * (v3, D8 · the security model's third line).
   *
   * A password alone never attaches a device. The authority is on the side
   * that is already trusted: a signed-in device minted this code under
   * step-up, and this Mac spends it — POST /v2/join {code, device} — with a
   * device key minted here and offered as a NEW device. 201 lands through
   * `saveClaimed` exactly as a sign-in does, with ONE difference: no unlock
   * verifier, because no password was typed here and none may be derived.
   * The first idle lock asks it once (account-ipc.ts · unlock) and `resume`
   * writes the verifier through `landSession`.
   *
   * THE CODE IS DEAD WHATEVER HAPPENS NEXT. The registry spends it before it
   * looks at the device, so a refusal here is never "try again with the same
   * code" — the surface says so (JOIN_CODE_SPENT) and offers ADD A MAC on the
   * other device. The file is written only on 201.
   */
  async join(input: { code: string; name?: string }): Promise<AccountResult<AccountFile>> {
    const held = this.cached
    if (held !== null) {
      return { ok: false, reason: 'taken', message: machineCopy(`This Mac is already @${held.username}.`, this.platform) }
    }
    const code = input.code.trim()
    if (code.length === 0) return { ok: false, reason: 'bad_credentials' }

    this.provider.reset()
    const { privateKeyJwk, publicKeyJwk } = mintDeviceKey()
    const deviceId = deviceIdFor(publicKeyJwk)
    const name = input.name?.trim() || this.deviceName
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code,
          device: { id: deviceId, kind: 'desktop', name, jwk: publicKeyJwk },
        }),
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (response.status === 429) return { ok: false, reason: 'rate_limited' }
    const body = await bodyOf(response)
    if (response.status !== 201) return plainRefusal(classify(response.status, body))
    const session = sessionFrom(body)
    if (session === null) return { ok: false, reason: 'unknown' }
    return {
      ok: true,
      value: this.saveClaimed({
        // The code named the account; the registry says which. Ours would
        // be a guess, and there is nothing here to guess from.
        username: typeof body.username === 'string' ? body.username : '',
        deviceId: typeof body.deviceId === 'string' ? body.deviceId : deviceId,
        name,
        password: null,
        // A passwordless account has no password to ask for at the first lock.
        ...(body.hasPassword === false ? { passwordless: true } : {}),
        keys: { privateKeyJwk, publicKeyJwk },
        session,
      }),
    }
  }

  /**
   * MINT A JOIN CODE for another Mac (v3, D12 · ADD A MAC), under step-up.
   *
   * The password rides in the body because the registry asks for it again on
   * this route — a session alone must not widen what the account opens from.
   * The answer is the code, when it dies, and the link it is shown with: the
   * site's /join page, which says the code is typed into the app (join-code.ts
   * · joinLink). Never the registry's address: that is the API host.
   */
  async mintJoinCode(
    proof: StepUpProof,
    purpose?: 'watch' | 'phone',
  ): Promise<AccountResult<{ code: string; expiresAt: number; url: string }>> {
    const result = await this.authed<{ code?: unknown; expiresAt?: unknown }>('/v2/me/join-codes', {
      method: 'POST',
      body: JSON.stringify({ ...proofBody(proof), ...(purpose ? { purpose } : {}) }),
    })
    if (!result.ok) return result
    const { code, expiresAt } = result.value
    if (typeof code !== 'string' || typeof expiresAt !== 'number') {
      return { ok: false, reason: 'unknown' }
    }
    return { ok: true, value: { code, expiresAt, url: joinLink(this.site, code) } }
  }

  /**
   * A JOIN CODE FOR A SANDBOX DEVICE this machine is about to start (2026-11-29,
   * main/sandbox-host). No step-up: nobody is at a keyboard for it, and the
   * registry gives one only to a proved machine (403 `not_sandbox_host` to
   * anything else). The code goes into the sandbox and nowhere else; the device
   * that redeems it is marked a sandbox and can never become a machine.
   */
  async mintSandboxJoinCode(): Promise<AccountResult<{ code: string; expiresAt: number }>> {
    const result = await this.authed<{ code?: unknown; expiresAt?: unknown }>('/v2/me/join-codes', {
      method: 'POST',
      body: JSON.stringify({ purpose: 'sandbox' }),
    })
    if (!result.ok) return result
    const { code, expiresAt } = result.value
    if (typeof code !== 'string' || code === '' || typeof expiresAt !== 'number') {
      return { ok: false, reason: 'unknown' }
    }
    return { ok: true, value: { code, expiresAt } }
  }

  /**
   * ROOMS (shared/rooms.ts): every room this account owns or is a member of,
   * and the owner's three changes to one, each answered as a RoomsWire
   * (shared/rooms-answer.ts) so a refusal keeps the registry's own code.
   */
  rooms(): Promise<RoomsWire<RoomView[]>> {
    return this.roomCall('/v2/me/rooms', { method: 'GET' }, parseRoomViews)
  }

  /** The room's whole member list, as its owner wants it (PUT replaces it). */
  shareRoom(roomId: string, usernames: readonly string[]): Promise<RoomsWire<RoomView>> {
    return this.roomCall(`/v2/rooms/${encodeURIComponent(roomId)}/members`, { method: 'PUT', body: JSON.stringify({ usernames }) }, parseRoomView)
  }

  /** Hand the room to one of its members: they manage it from now on. */
  transferRoom(roomId: string, username: string): Promise<RoomsWire<RoomView>> {
    return this.roomCall(`/v2/rooms/${encodeURIComponent(roomId)}/owner`, { method: 'PUT', body: JSON.stringify({ username }) }, parseRoomView)
  }

  /** This account leaves a room it is a member of (an owner is refused: owner_must_transfer). */
  leaveRoom(roomId: string): Promise<RoomsWire<true>> {
    return this.roomCall(`/v2/rooms/${encodeURIComponent(roomId)}/members/me`, { method: 'DELETE' }, leftOf)
  }

  /**
   * ROOM INVITE LINKS (shared/room-invites.ts). The owner makes a link (its token
   * is said once, in the answer) and takes one back; anyone signed in looks a
   * link up and accepts it with their own account. A token is a secret: it is
   * only ever a path segment of the call, and never written anywhere.
   */
  roomInvitesNew(roomId: string): Promise<RoomsWire<RoomInvite>> {
    return this.roomCall(`/v2/rooms/${encodeURIComponent(roomId)}/invites`, { method: 'POST', body: '{}' }, parseRoomInvite)
  }

  /** Take a link back: 204 even for one already gone. Nobody it let in leaves. */
  roomInvitesRevoke(roomId: string, token: string): Promise<RoomsWire<true>> {
    return this.roomCall(`/v2/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(token)}`, { method: 'DELETE' }, leftOf)
  }

  /** Which room a link opens, before anyone confirms: 404 not_found, 410 invite_expired, 409 room_ended. */
  roomInviteLookup(token: string): Promise<RoomsWire<RoomInvitePreview>> {
    return this.roomCall(`/v2/room-invites/${encodeURIComponent(token)}`, { method: 'GET' }, parseRoomInvitePreview)
  }

  /** This account joins the room the link opens, said in so many words (`accept: true`). */
  roomInviteAccept(token: string): Promise<RoomsWire<RoomView>> {
    return this.roomCall(`/v2/room-invites/${encodeURIComponent(token)}`, { method: 'POST', body: JSON.stringify({ accept: true }) }, parseRoomView)
  }

  private async roomCall<T>(pathname: string, init: RequestInit, parse: (body: unknown) => T | null): Promise<RoomsWire<T>> {
    const sent = await this.authedResponse(pathname, init)
    if (!sent.ok) return { ok: false, error: sent.reason }
    const { response } = sent
    const body = response.status === 204 ? null : await response.json().catch(() => null)
    const answer = roomsWireOf(response.status, body, parse)
    // A 401 the registry called `unauthenticated`, or did not name, is this token being told it is finished (as `authed`).
    const said = (body as { error?: unknown } | null)?.error
    if (response.status === 401 && (said === undefined || said === 'unauthenticated')) this.endSession(sent.token)
    return answer
  }

  /** A ten-minute pass into one room as a guest (S6). The pass stays in main, never reaches a renderer. */
  async guestPass(owner: string, deviceId: string): Promise<AccountResult<{ pass: string; exp: number }>> {
    const result = await this.authed<{ pass?: unknown; exp?: unknown }>('/v2/guest-pass', {
      method: 'POST',
      body: JSON.stringify({ owner, deviceId }),
    })
    if (!result.ok) return result
    const { pass, exp } = result.value
    if (typeof pass !== 'string' || pass === '' || typeof exp !== 'number') return { ok: false, reason: 'unknown' }
    return { ok: true, value: { pass, exp } }
  }

  /** Take a sandbox device this account's machines made off the account, once its microVM is gone. */
  removeSandboxDevice(deviceId: string): Promise<AccountResult<void>> {
    return this.authed<void>(`/v2/me/sandboxes/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
      parse: false,
    })
  }

  /**
   * PHONES WAITING ON THIS MAC (owner 2026-11-17): joined with a phone's code
   * this Mac showed, not kept yet. Only this Mac is asked, and only it may
   * answer (registry v2-routes.ts · phones).
   */
  async pendingPhones(): Promise<AccountResult<readonly PendingPhone[]>> {
    const result = await this.authed<unknown>('/v2/me/phones/pending', { method: 'GET' })
    if (!result.ok) return result
    return { ok: true, value: Array.isArray(result.value) ? result.value.filter(isPendingPhone) : [] }
  }

  /** Keep a waiting phone (trusted until revoked), or remove it (revoked everywhere). */
  async answerPhone(deviceId: string, answer: 'keep' | 'remove'): Promise<AccountResult<void>> {
    const result = await this.authed<unknown>(`/v2/me/phones/${encodeURIComponent(deviceId)}/${answer}`, { method: 'POST', body: '{}' })
    return result.ok ? { ok: true, value: undefined } : result
  }

  /**
   * THE FILE A NAME LEAVES BEHIND, written in ONE place.
   *
   * A username reaches this Mac two ways now — claimed fresh, or migrated
   * from the key it already held (phase 6) — and both produce the same
   * account: the same device key, the same offline unlock verifier, the same
   * defaults. Two copies of this block would be two accounts that differ in
   * whichever field the second one forgot.
   */
  private saveClaimed(input: {
    username: string
    deviceId: string
    name: string
    /**
     * The password, when it was in hand — a claim, a sign-in, a migration.
     * NULL for a join by code (v3, D8): nothing was typed on this Mac, so
     * nothing can be derived, and the file says so rather than pretending.
     */
    password: string | null
    /** The account has no password, so this Mac takes a passcode. */
    passwordless?: boolean
    /** A provider signed this Mac in: no password was typed here either. */
    viaProvider?: boolean
    keys: { privateKeyJwk: Record<string, unknown>; publicKeyJwk: Record<string, unknown> }
    session: AccountSession | null
  }): AccountFile {
    // No passcode is ever asked for now (owner, 2026-11-09): with no password
    // typed here the lock waits for the account password (lockWaits).
    return this.save({
      username: input.username,
      deviceId: input.deviceId,
      kind: 'desktop',
      name: input.name,
      privateKeyJwk: input.keys.privateKeyJwk,
      publicKeyJwk: input.keys.publicKeyJwk,
      registry: this.origin,
      session: input.session,
      unlock: input.password === null ? null : unlockVerifierFor(input.password),
      ...(input.passwordless === true ? { passwordless: true } : {}),
      lockAfterMs: DEFAULT_LOCK_AFTER_MS,
      claimedAt: this.now(),
      workspacesReachable: true,
      recoveryCodesSavedAt: null,
    })
  }

  /**
   * SET A PASSWORD ON THE NAME THIS MAC ALREADY HAS (phase 6).
   *
   * The username is not an argument: it is the handle the key on this Mac
   * holds, and offering to type one would offer a choice that does not exist
   * — the registry will only take the name that key can sign for.
   *
   * THE FILE IS WRITTEN ONLY ON 201, exactly as `claim` writes it. Every
   * other outcome — a registry with no /v2 yet, a key that is not the one
   * that holds the name, a socket that never answered — leaves this Mac
   * serving precisely as it was, which is the promise this phase makes.
   */
  async migrate(input: { password: string; name?: string }): Promise<AccountResult<AccountFile>> {
    const held = this.cached
    if (held !== null) {
      return {
        ok: false,
        reason: 'taken',
        message: machineCopy(`This Mac is already @${held.username}.`, this.platform),
      }
    }
    const legacy = this.legacy()
    if (legacy === null) return { ok: false, reason: 'no_account' }
    if (input.password.length < MIN_PASSWORD) return { ok: false, reason: 'weak_password' }

    this.provider.reset()
    const { privateKeyJwk, publicKeyJwk } = mintDeviceKey()
    const deviceId = deviceIdFor(publicKeyJwk)
    const name = input.name?.trim() || this.deviceName
    const out = await migrateAtRegistry({
      origin: this.origin,
      http: this.http,
      legacy,
      password: input.password,
      device: { id: deviceId, kind: 'desktop', name, jwk: publicKeyJwk },
    })
    if (!out.ok) return out
    return {
      ok: true,
      value: this.saveClaimed({
        username: out.value.username,
        deviceId: out.value.deviceId,
        name,
        password: input.password,
        keys: { privateKeyJwk, publicKeyJwk },
        session: out.value.session,
      }),
    }
  }

  /** Does this password unlock the app? Offline, and the only use of it. */
  verifyUnlock(password: string): boolean {
    const account = this.cached
    // No verifier is NOT a match: a code-joined Mac has nothing to check
    // against offline, and "nothing to check" must never read as "correct".
    if (!account || account.unlock === null) return false
    return matchesUnlock(account.unlock, password)
  }

  /**
   * Has this Mac joined by a code and not yet seen the password (v3, D8)?
   * The lock screen says so, and the unlock channel goes to the registry
   * instead of the (absent) local verifier while it is true.
   */
  passwordPending(): boolean {
    const account = this.cached
    return account !== null && account.unlock === null && account.unlockBy !== 'passcode' && this.lockWaits() === null
  }

  /**
   * Is the session usable right now?
   *
   * Two ways to be dead and BOTH are asked about. Old age, judged with a
   * minute of skew — and a refusal the registry already gave us, which no
   * clock can predict: the owner changing their password on the web ends this
   * Mac's session while its `exp` is still hours away.
   */
  sessionLive(): boolean {
    const session = this.cached?.session
    if (session === null || session === undefined) return false
    if (session.endedAt !== undefined) return false
    return session.exp - SESSION_SKEW_MS > this.now()
  }

  /**
   * RENEW ON THE DEVICE KEY — no password, and no weaker for it (v3, V3-17).
   *
   * The key is already the credential that attached this device; a signature
   * from it proves the same thing the password proved once, and the registry
   * refuses it the moment the device is revoked (v2-renew.ts). What this buys
   * is the serving side: before it, every door this Mac publishes went down on
   * the thirtieth day unless a person happened to be at the keyboard.
   *
   * A SESSION THE REGISTRY ALREADY ENDED IS NOT RENEWED. `renewDue` refuses it
   * and this never asks — otherwise "not me", which works by ending sessions,
   * could be undone by the very key it was trying to cut off.
   *
   * Answers whether the session moved. Every failure is false and says why in
   * one line, because this runs on a timer and a timer that logs a paragraph
   * a day is a log nobody reads.
   */
  async renew(): Promise<boolean> {
    const account = this.cached
    if (!account) return false
    if (!renewDue(account.session, this.now())) return false
    return this.renewWithKey(account)
  }

  /** The device key's renewal itself: a nonce, signed, traded for a session. */
  private async renewWithKey(account: AccountFile): Promise<boolean> {
    let nonce: string
    try {
      const asked = await this.http(`${this.origin}/v2/sessions/renew-nonce`, { method: 'GET' })
      if (asked.status !== 200) return this.renewFailed(`the registry would not issue a nonce (${asked.status})`)
      const body = (await asked.json()) as { nonce?: unknown }
      if (typeof body.nonce !== 'string' || body.nonce === '') {
        return this.renewFailed('the registry issued no nonce')
      }
      nonce = body.nonce
    } catch {
      return this.renewFailed('the registry could not be reached')
    }

    try {
      const message = renewMessage(account.username, account.deviceId, nonce)
      const sent = await this.http(`${this.origin}/v2/sessions/renew`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ device: account.deviceId, nonce, sig: signWithDevice(account, message) })
      })
      if (sent.status !== 201) return this.renewFailed(`the registry refused the renewal (${sent.status})`)
      const body = (await sent.json()) as { token?: unknown; exp?: unknown }
      if (typeof body.token !== 'string' || typeof body.exp !== 'number') {
        return this.renewFailed('the registry answered a renewal this app could not read')
      }
      // THE VERIFIER IS NOT TOUCHED. No password was proved here, so the
      // offline unlock stays exactly what it was; a renewal is about the
      // bearer this Mac carries, never about who may open the app.
      this.save({ ...account, session: { token: body.token, exp: body.exp } })
      this.renewProblem = null
      return true
    } catch {
      return this.renewFailed('the registry could not be reached')
    }
  }

  /** Said ONCE per distinct reason: a daily timer must not become a log flood. */
  private renewFailed(why: string): false {
    if (this.renewProblem !== why) {
      this.renewProblem = why
      console.error(`[cookrew] could not renew this Mac's session: ${why}`)
    }
    return false
  }

  /** Is renewal currently failing? What the expiry warning is gated on. */
  renewFailing(): boolean {
    return this.renewProblem !== null
  }

  /**
   * Trade the password for a new session — the first rung, and often the only.
   *
   * There is no refresh token by design: the session is the only bearer this
   * app holds, so a silent renewal would mean a credential that never expires
   * living in a file. When it dies, the person is asked once — which is what
   * `session-expired` sends every surface to do.
   *
   * IT IS A SIGN-IN FROM SCRATCH FOR THE ACCOUNT'S OWN NAME, with the device
   * id and key this Mac already holds. Same device, so it stays attached; and
   * because it is attached, an account with no factors finishes here.
   *
   * WHEN IT DOES NOT, the answer is a `step`, not a sentence. That is the live
   * bug in one line: the card used to print "One more step. Prove it is you."
   * with nowhere to take the step, and the only Mac on the account went dark.
   */
  async resume(password: string): Promise<SignInAnswer<AccountSession>> {
    const account = this.cached
    if (!account) return { ok: false, reason: 'no_account' }
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: account.username,
          password,
          device: {
            id: account.deviceId,
            kind: 'desktop',
            name: account.name,
            jwk: account.publicKeyJwk,
          },
        }),
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (response.status === 429) return { ok: false, reason: 'rate_limited' }
    const body = await bodyOf(response)
    if (response.status !== 201) {
      if (response.status === 401 && body.error === 'second_factor') {
        const step = stepFrom(body)
        if (step !== null) {
          // The password is put away HERE and nowhere else: this is the only
          // moment it is in hand and the only moment a pending id exists to
          // key it by.
          this.ladder.remember(step.pending, password)
          return {
            ok: false,
            reason: 'second_factor',
            step,
            ...(typeof body.message === 'string' ? { message: body.message } : {}),
          }
        }
      }
      const refused = classify(response.status, body)
      // No password can ever answer a deleted account, and this prompt is where a
      // Mac that missed the delete is stuck. Asked only here, on a person's own
      // try: a session that merely ended must not start a round of requests.
      if (response.status === 401 && (await this.forgetIfDeleted())) return { ok: false, reason: 'no_account' }
      // The surface keeps its password prompt open on 'session-expired'; a
      // wrong password on a resume is that same prompt again, with the sentence.
      return refused.reason === 'bad_credentials'
        ? {
            ok: false,
            reason: 'session-expired',
            ...(refused.message ? { message: refused.message } : {}),
          }
        : plainRefusal(refused)
    }
    return this.landSession(password, body)
  }

  /**
   * THE END OF EVERY RUNG — the one place a resumed session is written.
   *
   * Whatever proved it (the password alone, six digits, a rescue code, a nod
   * from the phone), the finish is identical, which is why it is one function:
   * four copies of this block would be four chances to forget the verifier.
   *
   * THE LOCAL VERIFIER IS RE-DERIVED, and this is the half that made the live
   * bug unrecoverable. The owner changed their password ON THE WEB, so the
   * scrypt verifier in this file still holds the OLD one: the new password
   * fails the offline check, the old one fails at the registry, and there is
   * no password that opens both. cookrew.dev has just proved this password IS
   * the account's, so it becomes what unlocks the app too.
   */
  private landSession(
    password: string,
    body: Record<string, unknown>,
    provided: MintedDevice | null = null,
  ): SignInAnswer<AccountSession> {
    const session = sessionFrom(body)
    const account = this.cached
    // A provider opened this: there is no password, and none may be derived.
    const typed = password === NO_PASSWORD ? null : password
    if (!account) {
      // No file yet: this rung ends a SIGN-IN (the second Mac), not a resume.
      // The key minted at the password step is filed now, through the same
      // writer a claim uses, so the account this Mac gets is the same account.
      // A provider's key comes with its answer, so a password ladder open beside
      // it keeps its own.
      const minted = provided === null ? this.signingIn : { ...provided, username: '' }
      if (!minted) return { ok: false, reason: 'no_account' }
      if (session === null) return { ok: false, reason: 'unknown' }
      if (provided === null) this.signingIn = null
      // The registry attached one key; a file holding another is a Mac that can
      // never prove it is the device on the account.
      if (typeof body.deviceId === 'string' && body.deviceId !== minted.deviceId) {
        return { ok: false, reason: 'wrong_identity' }
      }
      this.saveClaimed({
        username: typeof body.username === 'string' ? body.username : minted.username,
        deviceId: typeof body.deviceId === 'string' ? body.deviceId : minted.deviceId,
        name: minted.name,
        password: typed,
        ...(typed === null ? { viaProvider: true } : {}),
        ...(body.hasPassword === false ? { passwordless: true } : {}),
        keys: minted.keys,
        session,
      })
      return { ok: true, value: session }
    }
    if (session === null) return { ok: false, reason: 'unknown' }
    // A SESSION FOR ANOTHER ACCOUNT IS NOT THIS FILE'S. A password names this
    // file's account; a provider names whoever is signed in at the browser, and
    // a device revoked here can be attached elsewhere. Writing that token in
    // would be one account's session under another's name.
    //
    // A sign-in still held here is the same case: it began before this file
    // existed, so its session belongs to a key this file does not hold.
    if (typed === null || this.signingIn !== null) {
      this.signingIn = null
      const named = typeof body.username === 'string' && body.username !== account.username
      if (named || (typeof body.deviceId === 'string' && body.deviceId !== account.deviceId)) {
        return { ok: false, reason: 'wrong_identity' }
      }
    }
    // A PASSCODE IS NOT THE PASSWORD. It stays what the owner chose, whatever
    // proved this session; only a password Mac re-derives from a password.
    const keep = typed === null || account.unlockBy === 'passcode'
    this.save({ ...account, session, unlock: keep ? account.unlock : unlockVerifierFor(typed) })
    return { ok: true, value: session }
  }

  /**
   * WHAT A RUNG IS ALLOWED TO SEE — the port, built once.
   *
   * The three rungs live in account-ladder.ts and are handed this rather than
   * the account: a socket, an origin, a clock, the passwords in flight, and
   * ONE way to write a session. They read no token, list no device and touch
   * no file except through `land`.
   */
  private port(): LadderPort {
    return {
      http: this.http,
      origin: this.origin,
      now: this.now,
      passwords: this.ladder,
      land: (password, body, key) => this.landSession(password, body, key),
    }
  }

  /** The authenticator's six digits, or a rescue code. */
  resumeWithCode(
    pending: string,
    factor: TypedFactor,
    code: string,
  ): Promise<SignInAnswer<AccountSession>> {
    return climbTyped(this.port(), pending, factor, code)
  }

  /** Ask a device the account already trusts to approve this sign-in (D6). */
  resumeAsk(pending: string): Promise<AccountResult<ApprovalAsked>> {
    return askForApproval(this.port(), pending)
  }

  /** And wait for the nod, on the two-second interval the site polls on. */
  resumeWait(
    pending: string,
    options: { everyMs?: number; forMs?: number; signal?: AbortSignal } = {},
  ): Promise<SignInAnswer<AccountSession>> {
    return waitForApproval(this.port(), pending, options)
  }

  /**
   * NOBODY IS CLIMBING THIS LADDER ANY MORE: the terminal that opened it went.
   *
   * The password goes now rather than at its ten minutes, and so does the key
   * minted for it. Only the key of THIS ladder: a sign-in begun since is not
   * this one's to end. The pending stays at the registry until it expires, and
   * it attaches nothing unless a poll collects it (v2-factor-routes).
   */
  abandonSignIn(pending: string): void {
    this.ladder.forget(pending)
    if (this.signingIn?.pending === pending) this.signingIn = null
  }

  /**
   * One authenticated call, with the session checked before the socket.
   *
   * PUBLIC, because seats live at cookrew.dev under the OWNER's session and
   * nowhere else (door-seats.ts). The alternative was a second copy of this
   * seven-line preamble beside the seat routes, and a second place for the
   * session check to be forgotten. The token itself never leaves this class.
   */
  async authed<T>(
    pathname: string,
    init: RequestInit & { parse?: boolean } = {},
  ): Promise<AccountResult<T>> {
    const { parse = true, ...rest } = init
    const sent = await this.authedResponse(pathname, rest)
    if (!sent.ok) return sent
    const response = sent.response
    if (!response.ok) {
      const refused = await wireError(response)
      // THE FIX: a 401 the registry called `unauthenticated` (or did not name)
      // is this token being told it is finished. Recorded here, once, where
      // every authenticated call already passes.
      if (refused.reason === 'session-expired') this.endSession(sent.token)
      return { ok: false, ...refused }
    }
    if (!parse || response.status === 204) return { ok: true, value: undefined as T }
    try {
      return { ok: true, value: (await response.json()) as T }
    } catch {
      return { ok: false, reason: 'unknown' }
    }
  }

  /**
   * THE SAME CALL, ANSWERED AS A RESPONSE — status, headers and all.
   *
   * `authed` above flattens every refusal into a reason, which is right for
   * the surfaces it feeds: a sheet does not care whether "no" was a 409 or a
   * 429. The certificate order (reach v2.1) does. 202 and 200 are different
   * states of the same request, 429 carries a `retry-after` that is the CA's
   * clock rather than ours, and 503 means "this registry certifies no names"
   * — three facts that do not survive being turned into one word.
   *
   * So the preamble stays in one place and there are two ways to read the
   * answer. The token still never leaves this class: what comes back is a
   * Response, not a credential.
   */
  async authedResponse(
    pathname: string,
    init: RequestInit = {},
  ): Promise<
    { ok: true; response: Response; token: string } | { ok: false; reason: AccountRefusal }
  > {
    const account = this.cached
    if (!account) return { ok: false, reason: 'no_account' }
    if (!this.sessionLive()) return { ok: false, reason: 'session-expired' }
    // Read once, and handed back with the response: a 401 that arrives after
    // a renewal has to be matched against the token that actually went out.
    const token = account.session?.token ?? ''
    try {
      const response = await this.http(`${this.origin}${pathname}`, {
        ...init,
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.headers as Record<string, string> | undefined),
          authorization: `Bearer ${token}`,
        },
      })
      return { ok: true, response, token }
    } catch {
      return { ok: false, reason: 'offline' }
    }
  }

  /**
   * ONE CALL TO ANOTHER MACHINE OF THE ACCOUNT, DOWN THE RELAY.
   *
   * The one relay path every client uses (shared/machine-relay.ts): the
   * account is named by this session, sent in the relay's own header, and what
   * the other machine sees is its own key, if one is passed as
   * `Authorization`, and the relay's word for which device asked. The session
   * still never leaves this class, and never reaches the other machine.
   *
   * A SEALED route (`~seal/…`) to a machine that holds a line at a standalone
   * relay node goes there first, on a caller pass (relay-caller-route.ts);
   * whatever keeps the node from carrying it comes back here, to the registry
   * relay, exactly as before. The session never reaches a node.
   */
  async relayed(
    desktopId: string,
    route: string,
    init: RequestInit = {},
  ): Promise<{ ok: true; response: Response } | { ok: false; reason: AccountRefusal }> {
    const account = this.cached
    if (!account) return { ok: false, reason: 'no_account' }
    if (!this.sessionLive()) return { ok: false, reason: 'session-expired' }
    const path = machineRelayPath(desktopId, route)
    if (path === null) return { ok: false, reason: 'unknown' }
    const viaNode = await this.callerRoute().viaNode(desktopId, route, init)
    if (viaNode !== null) return { ok: true, response: viaNode }
    const token = account.session?.token ?? ''
    try {
      const response = await this.http(`${this.origin}${path}`, {
        ...init,
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.headers as Record<string, string> | undefined),
          // LAST: nothing a caller passed may stand in for the session.
          [RELAY_SESSION_HEADER]: token,
        },
      })
      return { ok: true, response }
    } catch {
      return { ok: false, reason: 'offline' }
    }
  }

  /** Built on first use: the caller passes and the node directory, both under this Mac's sign-in. */
  private callerRouteHeld: AccountCallerRoute | null = null

  private callerRoute(): AccountCallerRoute {
    this.callerRouteHeld ??= accountCallerRoute({
      http: this.http,
      now: this.now,
      identity: () => (this.cached ? { username: this.cached.username, deviceId: this.cached.deviceId } : null),
      // The Response only: the token authedResponse hands back stays in this class.
      askPass: async (init) => {
        const sent = await this.authedResponse(CALLER_PASS_PATH, init)
        return sent.ok ? { ok: true, response: sent.response } : sent
      },
      desktops: async () => {
        const answer = await this.authed<unknown>('/v2/me/desktops')
        return answer.ok ? answer.value : null
      },
      log: (line) => console.error(`[cookrew] ${line}`),
    })
    return this.callerRouteHeld
  }

  /**
   * A GET /v2/me/desktops answer fetched elsewhere (index.ts asks it on several
   * clocks): the relay nodes it lists are then known with no ask of the
   * caller route's own. Optional; the route asks for itself when it must.
   */
  learnDesktops(answer: unknown): void {
    this.callerRoute().learnDesktops(answer)
  }

  /**
   * A CALLER PASS FOR A RELAY NODE, for this Mac's own ask of it (rtc-turn.ts:
   * the node's TURN credentials for the direct link). The pass and never the
   * session: the token stays in this class. Null with no account or none to be had.
   */
  async relayCallerPass(node: string): Promise<{ token: string; origin: string; jti: string } | null> {
    if (!this.cached || !this.sessionLive()) return null
    const held = await this.callerRoute().pass(node)
    return held === null ? null : { token: held.token, origin: held.origin, jti: held.jti }
  }

  /** The node refused that pass: the next ask mints afresh. */
  dropRelayCallerPass(node: string, jti: string): void {
    this.callerRoute().drop(node, jti)
  }

  /**
   * CHECK A LOCAL "ENDED" MARK AGAINST THE REGISTRY, WHICH IS THE AUTHORITY.
   *
   * The mark exists so a session the registry really ended is not retried
   * every tick (endSession). But the mark has been wrong — see endSession —
   * and while it is wrong nothing authed leaves this Mac, for as long as a
   * month, and nothing on screen says so beyond a password field in a sheet
   * nobody opens. The registry cannot be wrong about this: a session it still
   * honours answers /v2/me, one it ended answers 401.
   *
   * One request, straight at the registry with the marked token, bypassing
   * the local short-circuit on purpose. 200 lifts the mark; anything else —
   * 401, 5xx, no network — leaves it exactly as it was, because "not sure" is
   * not "alive". Called at boot and on the renewal clock (index.ts).
   */
  async reconcileEndedSession(): Promise<boolean> {
    const account = this.cached
    const session = account?.session
    if (!account || !session || session.endedAt === undefined) return false
    if (session.exp - SESSION_SKEW_MS <= this.now()) return false
    // Only the account's own registry can vouch for its session; asking
    // another deployment would be a 401 that means nothing (see endSession).
    const elsewhere = this.registryMismatch()
    if (elsewhere !== null) {
      if (!this.saidMismatch) {
        this.saidMismatch = true
        console.error(
          `[cookrew] not checking this Mac's ended session at ${elsewhere.pointedAt}: it is signed in at ${elsewhere.signedInAt}`,
        )
      }
      return false
    }
    let response: Response
    try {
      response = await this.http(`${this.origin}/v2/me`, {
        headers: { authorization: `Bearer ${session.token}` },
      })
    } catch {
      return false
    }
    if (!response.ok) {
      /**
       * A TOKEN THE REGISTRY REFUSES, ON A DEVICE IT STILL HOLDS SIGNED IN (12-08): the
       * fresh token of a renewal was lost here, so the one in the file is the old one. The
       * device key asks; the registry renews only a device whose sitting is still live
       * (v2-renew.ts · liveSessionOf), so this never reopens what "Not me", a revoked
       * device or a changed password closed — those leave no live sitting to continue.
       */
      if (response.status !== 401 || this.cached?.session?.token !== session.token) return false
      const renewed = await this.renewWithKey(account)
      if (renewed) console.error("[cookrew] this Mac's session was marked ended with a token a renewal had replaced; the device key renewed it")
      return renewed
    }
    // The file may have moved under the request (a sign-in landed). Only the
    // session that was checked is cleared.
    if (this.cached?.session?.token !== session.token) return false
    const { endedAt: _lifted, endedWhy: _why, ...kept } = session
    this.save({ ...account, session: kept })
    console.error(
      "[cookrew] this Mac's session was marked ended here but the registry still honours it; the mark is lifted",
    )
    return true
  }

  /** The whole profile: who, which devices, which desktops (D4). */
  async profile(signal?: AbortSignal): Promise<AccountResult<AccountProfile>> {
    const result = await this.authed<AccountProfile>('/v2/me', signal ? { signal } : {})
    if (result.ok) this.learnFromProfile(result.value as unknown as { hasPassword?: unknown })
    return result
  }

  /** Just the devices — what the Devices tab redraws after a revoke. */
  async devices(signal?: AbortSignal): Promise<AccountResult<readonly AccountDevice[]>> {
    const result = await this.profile(signal)
    return result.ok ? { ok: true, value: result.value.devices } : result
  }

  setProfile(patch: {
    displayName?: string
    avatar?: string | null
    skin?: string | null
  }): Promise<AccountResult<AccountProfile>> {
    return this.authed<AccountProfile>('/v2/me', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  }

  /** The last device cannot be revoked — the registry answers 409 last_device. */
  /**
   * TAKE A DEVICE OFF THE ACCOUNT — and the password goes WITH the request.
   *
   * It used to be a bare DELETE. This Mac asked for the password first and
   * proved it at cookrew.dev (`stepUp`), then sent a request carrying nothing
   * but the session — so the check lived entirely on this side of the wire,
   * and a caller that simply did not perform it was not refused. The registry
   * asks now (V3-FIX-C1 · H4), and it is the same password the sheet has
   * already collected, so nothing new is asked of the person.
   */
  revokeDevice(id: string, proof: StepUpProof): Promise<AccountResult<void>> {
    return this.authed<void>(`/v2/me/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify(proofBody(proof)),
      parse: false,
    })
  }

  /**
   * STEP UP: prove the password before something irreversible (v3, D12).
   *
   * It is `resume` — the password offered to cookrew.dev under this device's
   * key — and not the local verifier, because the verifier can be stale: a
   * password changed on the web leaves it holding the old one, and a step-up
   * that trusted it would let the OLD password sign this Mac out. The
   * registry is the judge; a fresh session is the receipt, and it is exactly
   * the session the act that follows is made under.
   *
   * A LADDER IS NOT CLIMBED HERE, AND IT IS NOT A REFUSAL EITHER. cookrew.dev
   * opens one only after the password checks out, and it opens one for every
   * sign-in on an account holding a factor, attached device or not. Answering
   * "wrong password" to that left nobody with an authenticator able to sign a
   * machine out or revoke a device. The act that follows carries the same
   * password and the registry's step-up gate takes it as proof
   * (v2-step-up.ts), so it stays the judge of that act; all this has to know
   * is that a live session is here to make it under. With none there is
   * nothing to act with, and the resume card is the way back.
   */
  async stepUp(password: string): Promise<AccountResult<void>> {
    const proven = await this.resume(password)
    if (proven.ok) return { ok: true, value: undefined }
    if (proven.reason === 'second_factor') {
      // Nobody is climbing this one, so the password is not held for it.
      this.ladder.forget(proven.step.pending)
      if (this.sessionLive()) return { ok: true, value: undefined }
      return {
        ok: false,
        reason: 'bad_credentials',
        ...(proven.message ? { message: proven.message } : {}),
      }
    }
    return plainRefusal(proven)
  }

  /**
   * SIGN OUT ON THIS MAC (v3, D12) — this device leaves the account.
   *
   * THE ORDER IS THE SAFETY. The password first, at the registry; then the
   * device is removed THERE (DELETE /v2/me/devices/<this device>); only once
   * cookrew.dev has said 204 is the file removed HERE. A file deleted ahead
   * of the registry would be a Mac that has forgotten an account which still
   * counts it as a device — the account's own list would name a machine that
   * can no longer prove it is that machine.
   *
   * THE LAST DEVICE MAY NOT LEAVE. The registry refuses it (409 last_device)
   * and so does this, in the surface's own sentence: an account with no
   * device is an account nobody can prove, and the fix is to add one first.
   * Nothing local changes on that refusal.
   *
   * THE CANVAS IS NOT TOUCHED. Everything here is about the account file;
   * the doors this Mac serves are withdrawn by the caller (account-ipc.ts ·
   * `signedOut`), which owns the serving state this class knows nothing of.
   */
  async signOutThisMac(password: string): Promise<AccountResult<void>> {
    const account = this.cached
    if (!account) return { ok: false, reason: 'no_account' }
    const proven = await this.stepUp(password)
    if (!proven.ok) return proven
    // The same password goes with the act — signing this Mac out is a revoke,
    // and the registry asks for it now (V3-FIX-C1 · H4).
    const removed = await this.revokeDevice(account.deviceId, password)
    if (!removed.ok) return removed
    this.forget()
    return { ok: true, value: undefined }
  }

  /**
   * THE ACCOUNT WAS DELETED ELSEWHERE. A Mac that was asleep for it, or lost the
   * answer, holds a file that no password can ever use again and no sign-out can
   * finish. Only a 410 counts: a refused password or a dead socket says nothing
   * about the account, and forgetting on one of those would sign out a real one.
   */
  async forgetIfDeleted(): Promise<boolean> {
    const account = this.cached
    // A 410 from another registry says nothing about the account in this file.
    if (account === null || !sameRegistry(account.registry ?? '', this.origin)) return false
    try {
      const asked = await this.http(`${this.origin}/v2/accounts/${encodeURIComponent(account.username)}`)
      if (asked.status !== 410) return false
    } catch {
      return false
    }
    this.forget()
    return true
  }

  /**
   * DELETE THE ACCOUNT, EVERYWHERE. The same order as signing out: cookrew.dev
   * answers 204, and only then does the file go here, so a refusal or a dead
   * socket leaves this Mac knowing an account that still exists.
   */
  async deleteAccount(proof: StepUpProof, confirm: string): Promise<AccountResult<void>> {
    const removed = await this.authed<void>('/v2/me', {
      method: 'DELETE',
      body: JSON.stringify({ confirm, ...proofBody(proof) }),
      parse: false,
    })
    if (!removed.ok) return removed
    this.forget()
    return { ok: true, value: undefined }
  }

  /**
   * The account is gone from this Mac. The file, the cache, and every
   * secret this class holds in memory — a half-climbed ladder, fresh codes —
   * go with it; a listener is told once, after the file is really gone.
   */
  private forget(): void {
    try {
      rmSync(accountFilePath(this.base), { force: true })
    } catch (error) {
      console.error('account file could not be removed:', error)
    }
    this.cached = null
    this.signingIn = null
    this.freshCodes = null
    this.provider.reset()
    try {
      this.changed?.()
    } catch (error) {
      console.error('account change listener failed:', error)
    }
  }

  /**
   * Eight codes, shown once (D3). Never logged, here or anywhere.
   *
   * The batch is held IN MEMORY so SAVE AS FILE can write it without the
   * renderer handing the codes back over the bridge — a channel that took
   * arbitrary text and a path is a channel that writes chosen bytes wherever
   * the owner clicks. It reaches disk only through that save, and it dies with
   * the process.
   */
  async recoveryCodes(proof?: { stepUp: string }): Promise<AccountResult<readonly string[]>> {
    const result = await this.authed<{ codes?: readonly string[] }>('/v2/me/recovery-codes', {
      method: 'POST',
      ...(proof === undefined ? {} : { body: JSON.stringify(proof) }),
    })
    if (!result.ok) return result
    const codes = result.value.codes
    if (!Array.isArray(codes)) return { ok: false, reason: 'unknown' }
    this.freshCodes = codes
    return { ok: true, value: codes }
  }

  /** The batch just minted, for the save dialog. Null once it is put away. */
  pendingRecoveryCodes(): readonly string[] | null {
    return this.freshCodes
  }

  /**
   * The owner says the codes are safe.
   *
   * Recorded locally and the in-memory batch dropped, so the RESCUE row stops
   * saying NOT SAVED about something that was saved — the one fact this card
   * exists to track, and the one it was getting wrong.
   */
  markRecoveryCodesSaved(at?: number): number | null {
    const account = this.cached
    this.freshCodes = null
    if (!account) return null
    const saved = at ?? this.now()
    this.save({ ...account, recoveryCodesSavedAt: saved })
    return saved
  }

  /**
   * Change the password at cookrew.dev, then re-derive the local verifier.
   *
   * In that order, and only on success: a verifier updated ahead of the
   * registry would lock the owner out of the app with a password the account
   * no longer has.
   */
  async setPassword(input: { current: string; next: string }): Promise<AccountResult<void>> {
    if (input.next.length < MIN_PASSWORD) return { ok: false, reason: 'weak_password' }
    const result = await this.authed<void>('/v2/me/password', {
      method: 'POST',
      body: JSON.stringify({ current: input.current, next: input.next }),
      parse: false,
    })
    if (!result.ok) return result
    const account = this.cached
    // A passcode Mac keeps its passcode: this changed the account's password.
    if (account && account.unlockBy !== 'passcode') {
      this.save({ ...account, unlock: unlockVerifierFor(input.next) })
    }
    return { ok: true, value: undefined }
  }

  /**
   * Register this Mac's workspaces by NAME AND ID — never their content (P1).
   *
   * Silently a no-op when the owner has turned reachability off: the toggle in
   * the Workspaces tab is a statement about what cookrew.dev may offer their
   * phone, so honouring it has to happen before the request, not after.
   */
  /**
   * File this desktop with the registry: its name, the workspaces it will open
   * for the account's other devices, and — when one is offered — the signed
   * reach card saying how to get here.
   *
   * The reach card is passed in rather than computed here because reach is a
   * fact about the mobile server's listeners and certificate, which this class
   * knows nothing about. What this class owns is the device key that signs it.
   *
   * `trusted` rides beside the card for the same reason and one step further:
   * it is not signed at all, because it is a claim the registry can check
   * against the certificate it issued and has no reason to take on trust.
   */
  async registerDesktop(
    workspaces: readonly { id: string; name: string }[],
    reach?: { reach: unknown; sig: string; nodes?: readonly { id: string; origin: string }[] },
    trusted?: readonly string[],
    doors?: readonly string[],
  ): Promise<AccountResult<void>> {
    const account = this.cached
    if (!account) return { ok: false, reason: 'no_account' }
    const listed = account.workspacesReachable
      ? workspaces.map((w) => ({ id: w.id, name: w.name }))
      : []
    // A probe that failed files nothing new: the registry keeps what it has.
    const machine = this.machine ? await this.machine().catch(() => null) : null
    return this.authed<void>(`/v2/me/desktops/${encodeURIComponent(account.deviceId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: account.name,
        workspaces: listed,
        ...(machine ? { profile: machine.profile, appVersion: machine.appVersion } : {}),
        // Omitted rather than null when there is nothing to publish: a desktop
        // with reachability off must not overwrite yesterday's card with an
        // empty one, it must leave the registry with nothing new to say.
        ...(reach ? { reach: reach.reach, sig: reach.sig } : {}),
        // The relay node lines held (reach.ts · PublishedReach), BESIDE the
        // signed card for the reason `trusted` is, and only with a card: a PUT
        // with no card says nothing of them, and the registry keeps what it has.
        ...(reach?.nodes ? { nodes: reach.nodes.map((n) => ({ id: n.id, origin: n.origin })) } : {}),
        /**
         * THE DOORS THIS MAC HOLDS (V3-18) — a CLAIM, not a description.
         *
         * `@drej/alpha` names a team of the account and is served by one of
         * its Macs; filing the list here is how the registry knows which, so
         * the next Mac to save the same slug is told before the relay refuses
         * it. Omitted rather than emptied when the caller has nothing to say,
         * for the same reason `reach` is: a PUT about a renamed workspace must
         * not hand every door back to nobody.
         */
        ...(doors === undefined ? {} : { doors: [...doors] }),
        // REACH v2.1 — the origins a browser will trust for this Mac, OUTSIDE
        // the signed card. `reach` is signed over exactly the members the
        // registry's reader names (registry/src/v2-reach.ts · `cardOf`), so a
        // field added inside it would fail every verification; and the
        // registry computes its own `names` flag from the ACME order rather
        // than believing this, which is why nothing here needs to be signed.
        ...(trusted && trusted.length > 0 ? { trusted: [...trusted] } : {}),
      }),
      parse: false,
    })
  }

  /** The Workspaces-tab toggle, persisted for Phase 3 to act on. */
  setWorkspacesReachable(on: boolean): boolean {
    const account = this.cached
    if (!account) return false
    this.save({ ...account, workspacesReachable: on })
    return on
  }

  /**
   * ONE AUTHENTICATED CALL, for the modules that came after this one.
   *
   * Approvals (D6) and the factor ladder (D3) are their own modules — they
   * are their own problem, and this file is long enough — but they need the
   * session, which lives here and only here. So they are given the CALL, not
   * the token: nothing outside this class ever holds the bearer, and the
   * expiry check, the refusal mapping and the offline answer stay in one
   * place rather than being re-implemented per feature.
   */
  call<T>(
    pathname: string,
    init: RequestInit & { parse?: boolean } = {},
  ): Promise<AccountResult<T>> {
    return this.authed<T>(pathname, init)
  }

  /** The idle-lock setting, 0 meaning off. Persisted beside the account. */
  setLockAfterMs(ms: number): number {
    const account = this.cached
    if (!account) return ms
    const value = Number.isFinite(ms) && ms >= 0 ? Math.floor(ms) : DEFAULT_LOCK_AFTER_MS
    this.save({ ...account, lockAfterMs: value })
    return value
  }
}
