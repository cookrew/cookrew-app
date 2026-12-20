import { LAST_USED_GRAIN_MS, sessionEnded, type SessionAge, type VerifiedBy } from './v2-session-age'
import { matchSalt, phoneMatchCode } from './v2-phone-match'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { passwordGate } from './v2-hash-gate'
import { SESSION_TTL_MS } from './v2-tokens'
import { RELAY_REVOKED_WINDOW_MS } from './v2-relay-pass'
import {
  hashPassword,
  hashRecoveryCode,
  mintRecoveryCode,
  passwordIsAcceptable,
  recoveryCodeMatches,
  sanitiseJwk,
  unusablePassword,
  verifyPassword,
  type Hashed
} from './v2-secrets'
import type { V2Reach } from './v2-reach'
import type { V2ReachNode } from './v2-reach-nodes'
import {
  DOORS_MAX,
  doorHolderOf,
  doorsAfterMove,
  isTeamSlug,
  type DoorClaim
} from '../../src/shared/door-ownership'
import type { MachineProfile } from '../../src/shared/fleet'
import type { HostedMark } from '../../src/shared/cloud'
import { BAD, readAppVersion, readProfile } from './v2-fleet'
import type { ProviderId, VerifiedEmail } from '../../src/shared/oauth'
import { isAccountSkinId, type SkinId } from '../../src/shared/skins'

/**
 * IDENTITY v2 — THE ACCOUNT STORE.
 *
 * A person is an account; a device is a proof of presence (P2). Everything
 * here follows from that: a username is claimed once and never re-minted, a
 * password is the floor under it, and any device can be taken away as long as
 * one is left to take the next one away with.
 *
 * DIRECTORY FACTS ONLY (P1). A desktop registers the NAMES and IDS of its
 * workspaces and nothing else — no canvas, no transcript, no address of a
 * file. Anything a person made lives on the machine they made it on.
 */

export const V2_FILE = 'accounts-v2.json'

const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
/** Reserved: `acct-…` is how a generated identifier reads, not a person. */
const RESERVED_PREFIX = 'acct-'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const AVATAR = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/
/** 64 KB of data URL, which is a picture small enough to sit in a header. */
const AVATAR_MAX = 64 * 1024
const DISPLAY_NAME_MAX = 40
const DEVICE_NAME_MAX = 64
const WORKSPACE_NAME_MAX = 64
const WORKSPACES_MAX = 64
/** Sessions per account. Fifty devices' worth of open tabs, then the oldest goes. */
export const SESSIONS_MAX = 50
/**
 * Revoked ids kept PER ACCOUNT.
 *
 * It was one 500-long ring across the whole registry, which meant a busy
 * account's revocations quietly evicted a quiet account's — so a phone
 * somebody revoked in March could come back because a stranger cycled five
 * hundred devices in April. A cap per account cannot be spent by anyone but
 * its owner.
 */
export const REVOKED_MAX = 200
/** A session id stays published this long: past it, nothing minted under it is alive. */
const SESSION_REVOKED_KEEP_MS = 31 * 24 * 60 * 60 * 1000
const RECOVERY_CODES = 8

/**
 * `legacy` is the key a handle held BEFORE passwords (phase 6). It is never
 * self-declared: `readDevice` still accepts only the three a client may name,
 * and the migration route is the one place that files one — a device that
 * could call itself legacy would be a stranger claiming the old world's trust.
 */
/** A watch is the one device that enters every machine on its pairing alone (v2-device-grant.ts · issueWatchGrant). */
export type DeviceKind = 'desktop' | 'phone' | 'browser' | 'watch' | 'legacy'

export interface DeviceInput {
  id: string
  kind: DeviceKind
  name: string
  jwk: Record<string, unknown>
}

export interface V2Device {
  id: string
  kind: DeviceKind
  name: string
  jwk: Record<string, string>
  addedAt: number
  lastSeenAt: number
  /** A desktop that proved itself once on this machine: it enters the account's others with no proof (v2-device-grant.ts · issueMachineGrant). */
  machine?: true
  /**
   * A PHONE JOINED BY A PHONE'S CODE (owner 2026-11-16): when it was made a
   * trusted phone, which enters every machine of the account on its pairing
   * alone (v2-device-grant.ts · issuePhoneGrant). Only a phone's code sets it
   * ("phone" is a kind any sign-in may name); a password change or "Not me"
   * drops it. The moment rides on every pass, so a machine that forgot this
   * phone keeps it out until it joins again (account-pair.ts).
   */
  phonePassAt?: number
  /**
   * A PHONE THAT JOINED AND IS NOT KEPT YET (owner 2026-11-17): the Mac that
   * showed the code (`by`) is asked "A phone joined: <name>. Keep it?" until
   * `until`. Meanwhile the phone gets no pass; Remove, or no answer in time,
   * revokes it everywhere (keepPhone, removePendingPhone, sweepPendingPhones).
   */
  phonePending?: { by: string; at: number; until: number; salt: string }
  /**
   * A SANDBOX: a microVM the host machine `by` started and vouched for at `at`,
   * with a sandbox's join code (v2-join.ts). The account's machines may enter
   * it; it enters none of them. So the mark is for good: no proof made on it
   * makes it a machine (trustMachine, issueMachineGrant), it holds no pass,
   * mints no code and acts on no other device (isSandbox, and every route
   * that asks it). It stays a desktop, and only revocation takes it off.
   *
   * `guests` (S6): OTHER accounts, by username, the owner invited into this
   * one sandbox (setSandboxGuests). Each may ask for a short guest pass into
   * it (v2-guests.ts) and reach it through the canvas relay as a guest, never
   * as the owner. Absent when nobody is invited; gone with the device.
   *
   * `hostedBy` (Cookrew Cloud, src/shared/cloud.ts · HostedMark): the VM runs
   * on a PROVIDER's machine, for the order named. `by` is then that machine's
   * id, a device of ANOTHER account: every rule that reads `by` finds it only
   * in this account, so it vouches for nothing here. A hosted sandbox joins
   * once, as a new device, and ends with its order (removeHostedSandbox).
   *
   * `roomId` and `roomOwner` (rooms, src/shared/rooms.ts): the room on this
   * sandbox and who manages its members now, published so the sandbox reads
   * them where it reads its guests. Written from the room store (v2-rooms.ts),
   * which is their truth; absent until the sandbox has a room.
   */
  sandbox?: {
    by: string
    at: number
    guests?: readonly string[]
    hostedBy?: HostedMark
    roomId?: string
    roomOwner?: string
    /** 'ended' once the room is over; absent reads as open, for clients older than the field. */
    roomState?: 'open' | 'ended'
  }
}

/** At most this many guests in one sandbox: a room, not a broadcast. */
export const SANDBOX_GUESTS_MAX = 20
/**
 * At most this many rooms one username is a guest of, across every account
 * (review L3): anyone may invite a stranger, so what an invitation makes the
 * index, guest-of and the relay hold is bounded by the guest, not the hosts.
 */
export const GUEST_ROOMS_MAX = 8

/** One sandbox a guest is invited into, as guest-of lists it. */
export interface GuestRoom {
  owner: string
  deviceId: string
  name: string
}

export type GuestsRefusal =
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'bad_guests' }
  | { ok: false; reason: 'unknown_user'; usernames: string[] }
  | { ok: false; reason: 'guest_full'; usernames: string[] }

/**
 * A GUEST LIST NAMES ONLY ACCOUNTS THAT EXIST (review L5): a name whose account
 * was deleted is dropped as the file is read, so nobody is left a guest under a
 * name nobody can sign in as. The account as it stands when nothing is dropped.
 */
function withLiveGuests(account: V2Account, exists: (username: string) => boolean): V2Account {
  const stale = account.devices.some((d) => (d.sandbox?.guests ?? []).some((g) => !exists(g)))
  if (!stale) return account
  const devices = account.devices.map((d) => {
    if (d.sandbox?.guests === undefined) return d
    const { guests, ...mark } = d.sandbox
    const kept = guests.filter(exists)
    return { ...d, sandbox: kept.length === 0 ? mark : { ...mark, guests: kept } }
  })
  return { ...account, devices }
}

/** Is this device a sandbox (V2Device.sandbox)? The one question every refusal asks. */
export const isSandbox = (device: V2Device | undefined | null): boolean => device?.sandbox !== undefined

/** How long the Mac that showed a phone's code has to keep the phone: a few minutes (owner 2026-11-17). */
export const PHONE_KEEP_WINDOW_MS = 5 * 60 * 1000

/**
 * A KEPT PHONE'S SESSION LIVES UNTIL REVOKED (owner 2026-11-17): no thirty-day
 * and no seven-day cap, for a phone kept by its Mac and nothing else. A
 * password change or "Not me" drops the mark (untrustOtherMachines), and the
 * caps apply again.
 */
export const livesUntilRevoked = (device: V2Device | undefined): boolean =>
  device !== undefined && device.kind === 'phone' && device.phonePassAt !== undefined

/**
 * The device as a join leaves it. A phone's code makes it a PENDING phone, to
 * be kept by the Mac that minted the code before it is trusted (a trusted phone
 * that rejoins waits again). Any other join keeps an earlier trust only while
 * the device stays a phone.
 */
function joinedPhone(device: V2Device, pending: { by: string; at: number } | null): V2Device {
  const { phonePassAt, phonePending: _earlier, ...plain } = device
  if (pending !== null && device.kind === 'phone') {
    return { ...plain, phonePending: { by: pending.by, at: pending.at, until: pending.at + PHONE_KEEP_WINDOW_MS, salt: matchSalt() } }
  }
  // Any other join was its own approval (a plain code, a sign-in): a question still open about this phone is moot.
  if (device.kind !== 'phone' || phonePassAt === undefined) return plain
  return { ...plain, phonePassAt }
}

export interface V2Workspace {
  id: string
  name: string
}

/** A door this desktop holds, and since when. Re-exported for the routes. */
export type V2Door = DoorClaim

export interface V2Desktop {
  deviceId: string
  name: string
  workspaces: readonly V2Workspace[]
  /**
   * THE DOORS THIS MACHINE HOLDS — one name, one holder (V3-18).
   *
   * `@drej/alpha` names a team of the ACCOUNT and is served by exactly one of
   * its Macs. Keeping the claim here rather than in a list of its own is what
   * makes the rule checkable in one read: a save sheet asks "does another
   * desktop of mine already hold this slug?" before the relay can refuse it,
   * and the answer is on the /v2/me body every client already fetches.
   *
   * OPTIONAL BECAUSE FILES ARE OLDER THAN CODE. Every desktop written before
   * this lane has none, and a required field would make this store read them
   * as malformed — see `revoked` on the account for the same reason.
   */
  doors?: readonly V2Door[]
  /**
   * WHERE THIS MACHINE CAN BE FOUND, as it signed it. Absent until the
   * desktop has published one, and readable only by the account's own devices
   * — an address is a directory fact about a machine, not a public one.
   */
  reach: V2Reach | null
  /**
   * THE RELAY NODE LINES IT SAID IT HOLDS, beside the card and not signed by
   * it (v2-reach-nodes.ts). Only entries the registry vouched for when they
   * arrived; checked again on every read. Optional: records are older.
   */
  nodes?: readonly V2ReachNode[]
  /**
   * What kind of machine this is, as the desktop probed it, and the
   * app it runs (v2-fleet.ts reads both). Optional because records are older
   * than the probe: a desktop that never sent one is drawn as `unknown`.
   */
  profile?: MachineProfile | null
  appVersion?: string | null
  updatedAt: number
}

export interface V2Session extends SessionAge {
  jti: string
  dev: string
  issuedAt: number
  /**
   * THE SIGN-IN this session continues: its own jti at a sign-in, carried
   * across renewals. A device pass names it (v2-device-grant.ts), so ending
   * the sign-in — sign-out, a password change, "Not me", revoking the device —
   * ends every pass minted under it, renewed or not.
   */
  sitting?: string
  /**
   * OPENED BY THE CONSOLE'S PAGE, and carried across renewals: its tokens are
   * short and narrow (v2-tokens.ts · CONSOLE_SESSION_TTL_MS, console-scope.ts).
   */
  via?: 'console'
}

/** Did this write end a session or take a device off? Reference first: most writes touch neither array. */
const lostSomething = (previous: V2Account, account: V2Account): boolean =>
  (previous.sessions !== account.sessions && previous.sessions.some((s) => !account.sessions.some((n) => n.jti === s.jti))) ||
  (previous.devices !== account.devices && previous.devices.some((d) => !account.devices.some((n) => n.id === d.id)))

/** The ids a door must refuse once these sessions end: each jti and its sign-in. */
const endedIds = (sessions: readonly V2Session[], kept: readonly V2Session[] = []): string[] => {
  const live = new Set(kept.map((s) => s.sitting ?? s.jti))
  const ids = sessions.flatMap((s) => [s.jti, ...(s.sitting !== undefined && !live.has(s.sitting) ? [s.sitting] : [])])
  return [...new Set(ids)]
}

/**
 * ONE PROVIDER IDENTITY THAT OPENS THIS ACCOUNT.
 *
 * `subject` is the provider's immutable id and the only key: `login` is shown
 * to the owner and never compared. `pausedAt` means "not me" was pressed on a
 * sign-in through this link, so it opens nothing until the owner links it again.
 */
export interface V2Link {
  provider: ProviderId
  subject: string
  login: string | null
  linkedAt: number
  pausedAt?: number
}

export interface V2Account {
  username: string
  /** Unusable random bytes when `passwordless`; see `unusablePassword`. */
  password: Hashed
  /**
   * This account began at a provider and has no password.
   *
   * THE OPTIONAL FIELDS BELOW ARE OLDER FILES' SILENCE: an account written
   * before them is a password account with no links and no email.
   */
  passwordless?: boolean
  links?: readonly V2Link[]
  /** Copied from a provider's verified claim. Owner-only, and never a key. */
  email?: VerifiedEmail | null
  displayName: string
  avatar: string | null
  /**
   * The whole app's look, picked once for every Mac on the account
   * (src/shared/skins.ts). Older files' silence is no pick: each Mac wears its
   * own until one chooses.
   */
  skin?: SkinId | null
  claimedAt: number
  devices: readonly V2Device[]
  desktops: readonly V2Desktop[]
  sessions: readonly V2Session[]
  recovery: readonly Hashed[]
  /**
   * Ids this account has taken back: device ids AND session ids.
   *
   * Both, and published together, because a door verifies a token OFFLINE
   * against /v2/keys — it can see neither our session list nor our device
   * list. A device id here means "this device is gone"; a session id means
   * "this one sitting was ended" (a password change ends the others without
   * detaching the phone they were on, which taking the device away would).
   */
  revoked?: readonly { id: string; at: number; kind?: 'session' }[]
  /**
   * MADE, NEVER FINISHED (auth UX 2026-11-09): created by an app that could not
   * then set up its second step (0.5.x answers the 403 with a sentence). Its
   * only device is a key that app threw away, so the set-up may finish on
   * auth.cookrew.dev from any device until this time (ms), and only while the
   * account holds no second step; cleared when one is set up, so removing
   * every factor later never reopens it.
   */
  setupPending?: number
}

/**
 * WHAT A DELETED ACCOUNT LEAVES IN THIS FILE, and it holds no name.
 *
 * `digest` keeps the username from ever being claimed again: a new holder would
 * inherit its links, its published presets and the trust of everyone who knew
 * it. `revoked` keeps its tokens dead. A door verifies offline against /v2/keys,
 * so if these ids left with the account a stolen session would start working
 * there again until it expired.
 */
export interface V2Retired {
  digest: string
  at: number
  revoked: readonly string[]
}

/** No token outlives this: a session lasts SESSION_TTL_MS and renewal needs the account. */
const RETIRED_REVOKED_MS = SESSION_TTL_MS + 24 * 60 * 60 * 1000

/** Exported for one check: the ops history keys a user the same way (src/shared/ops.ts · opsUserKey). */
export const retiredDigest = (username: string): string =>
  createHash('sha256').update(`cookrew-retired:${username.trim().toLowerCase()}`).digest('hex')

interface Persisted {
  version: 2
  accounts: V2Account[]
  /** Optional because files are older than this code. */
  retired?: V2Retired[]
}

/** A door that changed hands, and the machine it was taken from. */
export interface DoorMove {
  team: string
  from: string
  fromName: string
}

/**
 * The one-holder rule over a whole desktop list. One line, so that every
 * caller in this file moves a door the same way; the rule itself is in
 * src/shared/door-ownership.ts, where the app reads it too.
 */
const move = (
  desktops: readonly V2Desktop[],
  team: string,
  toDeviceId: string | null,
  at: number
): readonly V2Desktop[] =>
  desktops.map((desktop) => {
    const doors = doorsAfterMove(desktop, team, toDeviceId, at)
    return doors === null ? desktop : { ...desktop, doors }
  })

export type CreateRefusal = 'taken' | 'bad_username' | 'weak_password' | 'bad_device'
export type Refused<R extends string> = { ok: false; reason: R }
export type Attached = { ok: true; account: V2Account; device: V2Device }

/**
 * ONE ID, ONE KEY. An id is public (it is in a certificate's name) and the key is
 * the proof, so the same id arriving with another key is a stranger wearing the
 * device's name: it would skip the ladder as "known" and then replace the key.
 */
const sameKey = (held: Record<string, string>, offered: Record<string, string>): boolean =>
  held.kty === offered.kty && held.crv === offered.crv && held.x === offered.x && held.y === offered.y

export class V2Accounts {
  private readonly file: string
  private readonly now: () => number
  private accounts: readonly V2Account[] = []
  private retired: readonly V2Retired[] = []
  /** Names being claimed right now — see `create`, which awaits a hash midway. */
  private readonly claiming = new Set<string>()
  /**
   * deviceId → the desktop with that id, and whose it is.
   *
   * THE ONE READER THAT DOES NOT COME IN THROUGH AN ACCOUNT is DNS, and it is
   * also the only one an unauthenticated stranger can drive: every NXDOMAIN
   * asks this question and then the one below it, on the same event loop that
   * serves the HTTPS API. A scan across every account per UDP packet is a
   * denial of service somebody else gets to schedule, so the crossing lookup
   * is an index — maintained in `replace`, which is the single function every
   * write to an account goes through.
   */
  private desktops = new Map<string, { username: string; desktop: V2Desktop }>()
  /**
   * Epoch ms of the last change to any desktop — the DNS zone's SOA serial.
   *
   * Kept rather than computed for the same reason, and moved only when the
   * desktops of an account actually changed: `touch` rewrites an account on
   * every /v2/me read, and a serial that moved with it would make every page
   * view look like a zone change.
   */
  private desktopsChanged = 0
  /**
   * guest username → the sandboxes (owner, device id) that list it, and owner
   * → the guests its sandboxes list. AN INDEX FOR THE SAME REASON `desktops`
   * is one: "which rooms is this person invited to" crosses accounts, and the
   * relay asks it on every guest request. Kept by `replace` (whenever an
   * account's devices change) and `close`, and rebuilt by `load`.
   */
  private guestRooms = new Map<string, readonly { owner: string; deviceId: string }[]>()
  /**
   * Told the username whenever an account's devices change, a sitting ends or
   * the account goes (watchStanding). What the canvas relay holds open for a
   * guest is checked again then, so a guest's long stream ends with the
   * guest's standing rather than outliving it (review M2).
   */
  private readonly watchers = new Set<(username: string) => void>()
  private hosting = new Map<string, readonly string[]>()

  /**
   * Told when an account lost a session or a device: sign-out, "Not me", a
   * password change, a recovery, a revocation, a sitting closed on the clock.
   * What lives only as long as a sign-in (a push subscription) goes then.
   */
  private readonly ended: (account: V2Account) => void
  /**
   * NAMES NO SIGN-UP MAY CLAIM (Cookrew Cloud): every provider account this
   * registry is configured with. An account that already holds one keeps it;
   * on a registry where the name is free, no stranger can be handed it by any
   * way an account is made (create, createWithProvider; migration goes through
   * create). Ops makes such an account before naming it, as cookrew-cloud is.
   */
  private readonly reserved: ReadonlySet<string>

  constructor(
    base: string,
    now: () => number = Date.now,
    ended: (account: V2Account) => void = () => undefined,
    reserved: Iterable<string> = []
  ) {
    mkdirSync(base, { recursive: true })
    this.now = now
    this.ended = ended
    this.reserved = new Set([...reserved].map((name) => name.trim().toLowerCase()))
    this.file = path.join(base, V2_FILE)
    if (existsSync(this.file)) this.load()
  }

  /**
   * A TORN FILE STOPS THE PROCESS, and says which file.
   *
   * The alternative — starting empty — is worse than not starting: every
   * account would read as free, the first person to sign in would be told
   * their name is available, and the damage would be a new account written
   * over the evidence of the old one. So nothing is repaired and nothing is
   * reset; a human is told where to look.
   */
  private load(): void {
    const complain = (why: string): never => {
      throw new Error(
        `refusing to start: ${this.file} could not be read as an account file (${why}). ` +
          'Nothing has been changed — restore it from a backup, or move it aside to start with no accounts.'
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      complain(error instanceof Error ? error.message : 'it is not JSON')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) complain('it is not an object')
    const held = parsed as Partial<Persisted>
    if (!Array.isArray(held.accounts)) complain('it has no list of accounts')
    for (const account of held.accounts as V2Account[]) {
      if (typeof account?.username !== 'string' || typeof account?.password?.hash !== 'string') {
        complain('an account in it has no username or no password')
      }
    }
    const names = new Set((held.accounts as V2Account[]).map((a) => a.username))
    this.accounts = (held.accounts as V2Account[]).map((account) => withLiveGuests(account, (name) => names.has(name)))
    this.retired = Array.isArray(held.retired) ? held.retired : []
    this.reindex()
  }

  /** The whole index, from the accounts as they stand. Load-time only. */
  private reindex(): void {
    this.desktops = new Map()
    this.guestRooms = new Map()
    this.hosting = new Map()
    for (const account of this.accounts) {
      this.trackGuests(account.username, account)
      for (const desktop of account.desktops) {
        this.desktops.set(desktop.deviceId, { username: account.username, desktop })
        this.desktopsChanged = Math.max(this.desktopsChanged, desktop.updatedAt)
      }
    }
  }

  /** Temp file then rename: a reader never sees half a write, whatever happens. */
  private save(): void {
    const body: Persisted = {
      version: 2,
      accounts: [...this.accounts],
      ...(this.retired.length === 0 ? {} : { retired: [...this.retired] })
    }
    const temp = `${this.file}.${process.pid}.tmp`
    try {
      writeFileSync(temp, JSON.stringify(body), { mode: 0o600 })
      renameSync(temp, this.file)
    } catch (error) {
      try {
        if (existsSync(temp)) unlinkSync(temp)
      } catch {
        // The rename is what matters; a stranded temp file is not worth a throw.
      }
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  private replace(account: V2Account): V2Account {
    const previous = this.accounts.find((a) => a.username === account.username) ?? null
    this.accounts = this.accounts.map((a) => (a.username === account.username ? account : a))
    // REFERENCE EQUALITY IS THE TEST, and it is exact rather than approximate:
    // every write in this file builds a new account object and reuses the
    // arrays it did not touch, so an unchanged `desktops` is the same array.
    if (previous === null || previous.desktops !== account.desktops) this.trackDesktops(previous, account)
    if (previous === null || previous.devices !== account.devices) this.trackGuests(account.username, account)
    this.save()
    if (previous !== null && lostSomething(previous, account)) this.tellEnded(account)
    if (previous !== null && (previous.devices !== account.devices || lostSomething(previous, account))) this.tellStanding(account.username)
    return account
  }

  /** Be told (by username) when an account's devices or sittings change, or it goes. Answers the way to stop. */
  watchStanding(watcher: (username: string) => void): () => void {
    this.watchers.add(watcher)
    return () => {
      this.watchers.delete(watcher)
    }
  }

  private tellStanding(username: string): void {
    for (const watcher of this.watchers) {
      try {
        watcher(username)
      } catch {
        // A watcher that failed is its own problem; the write it was told about has happened.
      }
    }
  }

  /** Never in the way of the write that ended the session: what is left over is filtered again on every read. */
  private tellEnded(account: V2Account): void {
    try {
      this.ended(account)
    } catch {
      // A store that could not be tidied now is tidied on its next read.
    }
  }

  /** The guest index, for one owner whose devices changed (null: the account is gone). */
  private trackGuests(owner: string, account: V2Account | null): void {
    for (const guest of this.hosting.get(owner) ?? []) {
      const kept = (this.guestRooms.get(guest) ?? []).filter((room) => room.owner !== owner)
      if (kept.length === 0) this.guestRooms.delete(guest)
      else this.guestRooms.set(guest, kept)
    }
    const listed = (account?.devices ?? []).flatMap((d) => (d.sandbox?.guests ?? []).map((guest) => ({ guest, deviceId: d.id })))
    for (const { guest, deviceId } of listed) this.guestRooms.set(guest, [...(this.guestRooms.get(guest) ?? []), { owner, deviceId }])
    const guests = [...new Set(listed.map((l) => l.guest))]
    if (guests.length === 0) this.hosting.delete(owner)
    else this.hosting.set(owner, guests)
  }

  /** The index and the serial, for one account whose desktops moved. */
  private trackDesktops(previous: V2Account | null, account: V2Account): void {
    for (const desktop of previous?.desktops ?? []) {
      if (this.desktops.get(desktop.deviceId)?.username === account.username) {
        this.desktops.delete(desktop.deviceId)
      }
    }
    for (const desktop of account.desktops) {
      this.desktops.set(desktop.deviceId, { username: account.username, desktop })
    }
    // Never backwards: a clock that stepped back would hand a secondary a
    // serial it has already seen and freeze the zone at the old contents.
    this.desktopsChanged = Math.max(this.desktopsChanged, this.now())
  }

  // ── reading ────────────────────────────────────────────────────────────

  has(username: string): boolean {
    return this.get(username) !== null
  }

  get(username: unknown): V2Account | null {
    if (typeof username !== 'string') return null
    const wanted = username.trim().toLowerCase()
    return this.accounts.find((a) => a.username === wanted) ?? null
  }

  /** Every account, read-only: the operator's panel (ops-view.ts) and nothing that writes. */
  everyAccount(): readonly V2Account[] {
    return this.accounts
  }

  /** What anyone may see: a name and a face, never a device. */
  publicProfile(username: string): { username: string; displayName: string; avatar?: string } | null {
    const account = this.get(username)
    if (!account) return null
    return {
      username: account.username,
      displayName: account.displayName,
      ...(account.avatar === null ? {} : { avatar: account.avatar })
    }
  }

  verifyPassword(username: string, password: string): Promise<boolean> {
    return passwordGate.run(() => verifyPassword(this.get(username)?.password ?? null, password))
  }

  /**
   * Every id this registry has taken back, flat. Device ids and session ids
   * are both opaque to a door: it refuses a token naming either.
   */
  revokedIds(): string[] {
    const held = this.accounts.flatMap((a) => (a.revoked ?? []).map((r) => r.id))
    const cutoff = this.now() - RETIRED_REVOKED_MS
    return [...held, ...this.retired.filter((r) => r.at >= cutoff).flatMap((r) => r.revoked)]
  }

  /**
   * Every id taken back at `since` or later, with when: the relay feed's window
   * (v2-relay-pass.ts · RELAY_REVOKED_WINDOW_MS). A deleted account's ids carry
   * the moment it was deleted.
   */
  revokedSince(since: number): { id: string; at: number }[] {
    const held = this.accounts.flatMap((a) => (a.revoked ?? []).filter((r) => r.at >= since).map((r) => ({ id: r.id, at: r.at })))
    const gone = this.retired.filter((r) => r.at >= since).flatMap((r) => r.revoked.map((id) => ({ id, at: r.at })))
    return [...held, ...gone]
  }

  /** Is this name kept for a provider this registry names (see `reserved`)? */
  isReserved(username: string): boolean {
    return this.reserved.has(username.trim().toLowerCase())
  }

  /** Was this name deleted? It stays taken for good, and no name is stored. */
  isRetired(username: string): boolean {
    const digest = retiredDigest(username)
    return this.retired.some((r) => r.digest === digest)
  }

  /**
   * THE ACCOUNT GOES. The caller has proved the owner and cleared every other
   * store first (v2-delete.ts), so this is the last step of a delete: nothing
   * authenticates after it, and the name zone stops answering for its desktops.
   */
  close(username: string): boolean {
    const account = this.get(username)
    if (account === null) return false
    const revoked = [
      ...new Set([
        ...account.devices.map((d) => d.id),
        ...account.sessions.map((s) => s.jti),
        // A renewed session's sign-in too: a relay pass names the sitting, and refuses on it (v2-relay-pass.ts).
        ...account.sessions.flatMap((s) => (s.sitting === undefined ? [] : [s.sitting])),
        ...(account.revoked ?? []).map((r) => r.id)
      ])
    ]
    const { accounts, retired } = this
    const emptied = { ...account, desktops: [] }
    this.trackDesktops(account, emptied)
    this.trackGuests(account.username, null)
    this.accounts = accounts.filter((a) => a !== account)
    this.retired = [...retired, { digest: retiredDigest(username), at: this.now(), revoked }]
    try {
      this.save()
    } catch (error) {
      // Nothing stored changed, so nothing here may look as if it did: the owner
      // has to be able to sign in and ask again.
      this.accounts = accounts
      this.retired = retired
      this.trackDesktops(emptied, account)
      this.trackGuests(account.username, account)
      throw error
    }
    this.tellStanding(account.username)
    return true
  }

  /**
   * THE ACCOUNT THAT REMOVED THIS DEVICE, or null (QA 2026-12-04, F3). A device id taken back
   * stays taken back for good: its old key never comes back in. Asked only once a caller has
   * proved it holds that key, so what it tells is told to the device's own holder, who then
   * starts again on a fresh key.
   */
  removedBy(deviceId: string): string | null {
    for (const account of this.accounts) {
      if ((account.revoked ?? []).some((r) => r.id === deviceId && r.kind !== 'session')) return account.username
    }
    return null
  }

  /** Does this device still hold any sitting at all, live or ended by age (an ended sign-in's why)? */
  hasSitting(username: string, deviceId: string): boolean {
    return (this.get(username)?.sessions ?? []).some((s) => s.dev === deviceId)
  }

  /** The ids one account has taken back — for tests and for a person's own page. */
  revokedFor(username: string): string[] {
    return (this.get(username)?.revoked ?? []).map((r) => r.id)
  }

  /**
   * Publish ids as taken back. SESSION ids are tagged: nothing minted under a
   * sitting outlives its thirty days (and a device pass its twelve hours), so
   * they age out after that, and when the list is full they go before any
   * DEVICE id — a revoked device must never come back because people signed
   * out a lot.
   */
  private withRevoked(account: V2Account, ids: readonly string[], sessions: readonly string[] = ids): V2Account {
    const at = this.now()
    const held = (account.revoked ?? [])
      .filter((r) => !ids.includes(r.id))
      .filter((r) => r.kind !== 'session' || at - r.at < SESSION_REVOKED_KEEP_MS)
    const added = ids.map((id) => (sessions.includes(id) ? { id, at, kind: 'session' as const } : { id, at }))
    const all = [...held, ...added]
    if (all.length <= REVOKED_MAX) return { ...account, revoked: all }
    // NOTHING TAKEN BACK INSIDE THE RELAY WINDOW IS TRIMMED: a relay pass minted
    // under it may still be admitted, and the relay feed is the only place a relay
    // learns it is not (v2-relay-pass.ts). The bound applies to the older ones;
    // the feed's own bound fails closed if a burst outgrows it.
    const recent = all.filter((r) => at - r.at < RELAY_REVOKED_WINDOW_MS)
    const older = all.filter((r) => at - r.at >= RELAY_REVOKED_WINDOW_MS)
    const bound = Math.max(0, REVOKED_MAX - recent.length)
    const devices = bound > 0 ? older.filter((r) => r.kind !== 'session').slice(-bound) : []
    const room = bound - devices.length
    const kept = room > 0 ? older.filter((r) => r.kind === 'session').slice(-room) : []
    return { ...account, revoked: [...devices, ...kept, ...recent] }
  }

  /**
   * PHASE 4 FILLED THIS SEAM, and moved it.
   *
   * The ladder — passkey, authenticator, approve on a trusted device,
   * recovery code — needs to know what an account HAS, and what it has lives
   * in `v2-factor-store.ts` (a TOTP seed is a secret; it does not belong in
   * the file rendered on every profile). So the decision is made in
   * `factorsFor` there, and this store keeps the two things only it can
   * answer: the devices, and the sittings below.
   */

  /**
   * END EVERY SITTING BUT ONE — what "not me" does.
   *
   * The same machinery a password change uses: the other session ids join the
   * published revoked list, so a door verifying OFFLINE refuses them without
   * asking us, and the devices stay attached (taking somebody's phone off the
   * account is not what they said). The caller's own sitting survives.
   */
  endOtherSessions(username: string, keepJti: string): number {
    const account = this.get(username)
    if (!account) return 0
    const ended = this.otherSessions(account, keepJti)
    if (ended.length === 0) return 0
    this.replace(this.withRevoked({ ...account, sessions: this.keptSessions(account, keepJti) }, ended))
    return ended.length
  }

  // ── claiming and signing in ────────────────────────────────────────────

  async create(input: {
    username: unknown
    password: unknown
    device: unknown
  }): Promise<Attached | Refused<CreateRefusal>> {
    // STRICT ON THE WAY IN, forgiving on the way back: `@Drej` is refused with
    // the sentence the sheet shows rather than quietly becoming `@drej`, but
    // signing in later with any casing finds the account (see `get`).
    const username = typeof input.username === 'string' ? input.username.trim() : ''
    if (!USERNAME.test(username) || username.startsWith(RESERVED_PREFIX)) {
      return { ok: false, reason: 'bad_username' }
    }
    if (this.has(username) || this.isRetired(username) || this.isReserved(username)) return { ok: false, reason: 'taken' }
    if (!passwordIsAcceptable(input.password)) return { ok: false, reason: 'weak_password' }
    const device = this.readDevice(input.device)
    if (device === null) return { ok: false, reason: 'bad_device' }
    // A device id another account already holds is not this account's device,
    // whatever it claims: one key, one place it is attached.
    if (this.ownerOfDevice(device.id) !== null) return { ok: false, reason: 'bad_device' }

    /**
     * THE NAME IS HELD ACROSS THE HASH. Stretching a password takes long
     * enough that two requests could both pass the "is it taken" check above
     * and both write; the name is reserved for the duration and checked once
     * more after, because a username minted twice is the one thing this store
     * exists to make impossible.
     */
    if (this.claiming.has(username)) return { ok: false, reason: 'taken' }
    this.claiming.add(username)
    let hashed: Hashed
    try {
      hashed = await passwordGate.run(() => hashPassword(input.password as string))
    } finally {
      this.claiming.delete(username)
    }
    if (this.has(username)) return { ok: false, reason: 'taken' }

    const account: V2Account = {
      username,
      password: hashed,
      displayName: '',
      avatar: null,
      claimedAt: this.now(),
      devices: [device],
      desktops: [],
      sessions: [],
      recovery: [],
      revoked: []
    }
    this.accounts = [...this.accounts, account]
    // A new account has no desktops, so this files nothing today — and it is
    // here so that the index cannot be wrong the day one arrives with some.
    this.trackDesktops(null, account)
    this.save()
    return { ok: true, account, device }
  }

  /**
   * CLAIM A NAME WITH A PROVIDER'S PROOF INSTEAD OF A PASSWORD.
   *
   * The same rules `create` keeps for the name and the device, and no awaited
   * hash, so nothing can land between the check and the write.
   */
  createWithProvider(input: {
    username: unknown
    device: unknown
    link: V2Link
    email: VerifiedEmail | null
  }): Attached | Refused<Exclude<CreateRefusal, 'weak_password'> | 'link_taken'> {
    const username = typeof input.username === 'string' ? input.username.trim() : ''
    if (!USERNAME.test(username) || username.startsWith(RESERVED_PREFIX)) {
      return { ok: false, reason: 'bad_username' }
    }
    if (this.has(username) || this.claiming.has(username) || this.isRetired(username) || this.isReserved(username)) {
      return { ok: false, reason: 'taken' }
    }
    if (this.findByLink(input.link.provider, input.link.subject) !== null) return { ok: false, reason: 'link_taken' }
    const device = this.readDevice(input.device)
    if (device === null || this.ownerOfDevice(device.id) !== null) return { ok: false, reason: 'bad_device' }
    const account: V2Account = {
      username,
      password: unusablePassword(),
      passwordless: true,
      links: [input.link],
      email: input.email,
      displayName: '',
      avatar: null,
      claimedAt: this.now(),
      devices: [device],
      desktops: [],
      sessions: [],
      recovery: [],
      revoked: []
    }
    this.accounts = [...this.accounts, account]
    this.trackDesktops(null, account)
    this.save()
    return { ok: true, account, device }
  }

  /** The account this provider identity opens, or null. Never by email. */
  findByLink(provider: ProviderId, subject: string): V2Account | null {
    return (
      this.accounts.find((a) => a.links?.some((l) => l.provider === provider && l.subject === subject)) ?? null
    )
  }

  /** One change to one account, for the stores that sit beside this one. */
  amend(username: string, change: (account: V2Account) => V2Account): void {
    const account = this.get(username)
    if (account !== null) this.replace(change(account))
  }

  /**
   * The password path. Same refusal and same cost for a name nobody has taken
   * and a password that is wrong — see verifyPassword, which stretches against
   * a decoy rather than returning early.
   */
  async signIn(input: {
    username: unknown
    password: unknown
    device: unknown
  }): Promise<Attached | Refused<'bad_credentials' | 'bad_device'>> {
    const password = typeof input.password === 'string' ? input.password : ''
    const account = this.get(input.username)
    const right = await passwordGate.run(() => verifyPassword(account?.password ?? null, password))
    if (!right || !account) {
      return { ok: false, reason: 'bad_credentials' }
    }
    return this.attachDevice(account.username, input.device)
  }

  /**
   * Attach a device, or recognise one already attached.
   *
   * A device id this account knows is REUSED rather than duplicated — a phone
   * that signs in twice is one phone — and its name and last-seen are brought
   * up to date, because "iPhone" being renamed should show on the profile.
   */
  attachDevice(
    username: string,
    input: unknown,
    as: { watch?: boolean; phoneKeptBy?: string; sandboxBy?: string; hostedBy?: HostedMark } = {}
  ): Attached | Refused<'bad_credentials' | 'bad_device'> {
    const account = this.get(username)
    if (!account) return { ok: false, reason: 'bad_credentials' }
    const phone = as.phoneKeptBy !== undefined
    const sandbox = as.sandboxBy !== undefined
    // A hosted code names its provider's machine too, or it is no sandbox's.
    if (as.hostedBy !== undefined && !sandbox) return { ok: false, reason: 'bad_device' }
    const device = this.readDevice(input, as.watch === true ? 'watch' : phone ? 'phone' : sandbox ? 'desktop' : null)
    if (device === null) return { ok: false, reason: 'bad_device' }
    const owner = this.ownerOfDevice(device.id)
    if (owner !== null && owner !== account.username) return { ok: false, reason: 'bad_device' }
    // A device that was revoked here cannot walk back in under its old id.
    if ((account.revoked ?? []).some((r) => r.id === device.id)) return { ok: false, reason: 'bad_device' }

    const known = account.devices.find((d) => d.id === device.id)
    if (known && !sameKey(known.jwk, device.jwk)) return { ok: false, reason: 'bad_device' }
    // A watch that joined as a phone (before there were watches) becomes one; nothing else does.
    if (known && as.watch === true && known.kind !== 'phone' && known.kind !== 'watch') return { ok: false, reason: 'bad_device' }
    // A phone's code trusts a phone, never a desktop or a browser the account already knows.
    if (known && phone && known.kind !== 'phone') return { ok: false, reason: 'bad_device' }
    // A sandbox's code makes a sandbox of a new device or an old sandbox, never of a device the account already knows as more.
    if (known && sandbox && !isSandbox(known)) return { ok: false, reason: 'bad_device' }
    // And a sandbox stays a desktop whatever code it joins again with: a mark on a phone would be a phone nobody refuses.
    if (known && isSandbox(known) && device.kind !== 'desktop') return { ok: false, reason: 'bad_device' }
    // A HOSTED sandbox joins once, as a device nobody knows, and never again by
    // any code: re-marking one would let another host's `by` vouch for a VM a
    // provider runs, and a hosted code must not take over a device of the user's.
    if (known && (as.hostedBy !== undefined || known.sandbox?.hostedBy !== undefined)) return { ok: false, reason: 'bad_device' }
    const updated: V2Device = known
      ? { ...known, kind: device.kind, name: device.name, lastSeenAt: this.now() }
      : device
    // A sandbox vouched for again keeps whom its owner let in (review L2).
    const guests = updated.sandbox?.guests
    const hosted = as.hostedBy === undefined ? {} : { hostedBy: { account: as.hostedBy.account, orderId: as.hostedBy.orderId } }
    // And keeps its room (v2-rooms.ts): the record is the room store's, and a rejoin is not a new room.
    const { roomId, roomOwner, roomState } = updated.sandbox ?? {}
    const room = roomId === undefined || roomOwner === undefined ? {} : { roomId, roomOwner, ...(roomState === undefined ? {} : { roomState }) }
    const marked: V2Device = sandbox
      ? { ...updated, sandbox: { by: as.sandboxBy ?? '', at: this.now(), ...(guests === undefined ? {} : { guests }), ...hosted, ...room } }
      : updated
    const attached = joinedPhone(marked, phone ? { by: as.phoneKeptBy ?? '', at: this.now() } : null)
    const next: V2Account = {
      ...account,
      devices: known
        ? account.devices.map((d) => (d.id === attached.id ? attached : d))
        : [...account.devices, attached]
    }
    this.replace(next)
    return { ok: true, account: next, device: attached }
  }

  /**
   * WOULD THIS DEVICE ATTACH? Asked before a rung is climbed.
   *
   * The ladder holds a device payload for ten minutes without acting on it,
   * and only attaches when a factor passes. Without this, a payload that can
   * never attach — an unusable key, an id another account holds, an id this
   * account revoked — would be discovered AFTER a recovery code had been
   * spent on it. The same rules `attachDevice` applies, asked early and
   * changing nothing.
   */
  /**
   * IS THIS DEVICE ALREADY ANOTHER ACCOUNT'S (signin-ux 12-08)? A browser keeps one
   * key, so one that signed in (or began an account) as @a could never sign in as
   * @b, and was told only that it "did not say what it is". Asked first, so the
   * refusal can say what is really in the way.
   */
  deviceHeldElsewhere(username: string, input: unknown): boolean {
    const device = this.readDevice(input)
    if (device === null) return false
    const owner = this.ownerOfDevice(device.id)
    if (owner === null || owner === (this.get(username)?.username ?? username)) return false
    // Only the device itself, by its own key: an id copied with another key stays a plain bad_device.
    const held = this.get(owner)?.devices.find((d) => d.id === device.id)
    return held !== undefined && sameKey(held.jwk, device.jwk)
  }

  mayAttach(username: string, input: unknown): boolean {
    const account = this.get(username)
    if (!account) return false
    const device = this.readDevice(input)
    if (device === null) return false
    const owner = this.ownerOfDevice(device.id)
    if (owner !== null && owner !== account.username) return false
    const known = account.devices.find((d) => d.id === device.id)
    if (known && !sameKey(known.jwk, device.jwk)) return false
    return !(account.revoked ?? []).some((r) => r.id === device.id)
  }

  /**
   * FILE THE KEY THIS NAME HELD BEFORE PASSWORDS (phase 6).
   *
   * Not `attachDevice`: nothing on the wire may say `legacy`, and this device
   * describes itself with a key the REGISTRY already holds (credentials.json)
   * rather than one a request brought. So the migration route is the only
   * caller, and what it passes is the id derived from that stored key.
   *
   * Null rather than a throw when it cannot be filed — the account it belongs
   * to has just been created, and a device row is not worth losing it over.
   */
  attachLegacyKey(username: string, input: { id: string; name: string; jwk: unknown }): V2Device | null {
    const account = this.get(username)
    if (!account) return null
    const jwk = sanitiseJwk(input.jwk)
    if (jwk === null || !UUID.test(input.id)) return null
    if (this.ownerOfDevice(input.id) !== null) return null
    const at = this.now()
    const device: V2Device = {
      id: input.id,
      kind: 'legacy',
      name: input.name.slice(0, DEVICE_NAME_MAX),
      jwk,
      addedAt: at,
      lastSeenAt: at
    }
    this.replace({ ...account, devices: [...account.devices, device] })
    return device
  }

  /**
   * A device as a request names it. A WATCH only when the caller says so: a
   * watch enters every machine on its pairing alone (v2-device-grant.ts), so it
   * is made only by a watch's join code (v2-join.ts), and that code makes
   * nothing else. Creating an account, recovery and every other door read the
   * three kinds a client may name. A sandbox's code reads a desktop alone.
   */
  private readDevice(input: unknown, only: 'watch' | 'phone' | 'desktop' | null = null): V2Device | null {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
    const raw = input as Partial<DeviceInput>
    const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : ''
    if (!UUID.test(id)) return null
    if (only !== null ? raw.kind !== only : raw.kind !== 'desktop' && raw.kind !== 'phone' && raw.kind !== 'browser') return null
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (name.length === 0 || name.length > DEVICE_NAME_MAX) return null
    const jwk = sanitiseJwk(raw.jwk)
    if (jwk === null) return null
    const at = this.now()
    return { id, kind: raw.kind as DeviceKind, name, jwk, addedAt: at, lastSeenAt: at }
  }

  private ownerOfDevice(id: string): string | null {
    return this.accounts.find((a) => a.devices.some((d) => d.id === id))?.username ?? null
  }

  // ── sessions ───────────────────────────────────────────────────────────

  /**
   * A new sitting. `signedInAt` is carried forward by a renewal (the thirty days
   * run from the sign-in, not from the last renewal); `verifiedBy` marks a
   * sitting that was just proved, which opens the five-minute window for
   * sensitive acts (v2-session-age.ts).
   */
  startSession(
    username: string,
    deviceId: string,
    age: { signedInAt?: number; verifiedBy?: VerifiedBy; sitting?: string; trust?: false; via?: 'console' } = {}
  ): V2Session | null {
    const account = this.get(username)
    if (!account || !account.devices.some((d) => d.id === deviceId)) return null
    const at = this.now()
    const jti = randomUUID()
    const session: V2Session = {
      jti,
      dev: deviceId,
      issuedAt: at,
      sitting: age.sitting ?? jti,
      signedInAt: age.signedInAt ?? at,
      lastUsedAt: at,
      ...(age.verifiedBy === undefined ? {} : { verifiedAt: at, verifiedBy: age.verifiedBy }),
      ...(age.via === undefined ? {} : { via: age.via })
    }
    // Bounded: the oldest goes so a long-lived account cannot grow a list
    // nobody reads into a file nobody can load.
    const all = [...account.sessions, session]
    const sessions = all.slice(-SESSIONS_MAX)
    // Pushed out by the cap is ended too: what was minted under it must not outlive it.
    const evicted = all.slice(0, Math.max(0, all.length - SESSIONS_MAX))
    this.replace(evicted.length === 0 ? { ...account, sessions } : this.withRevoked({ ...account, sessions }, endedIds(evicted, sessions)))
    // A desktop signed in with a proof made on it is a trusted machine of the account from now:
    // a password, a passkey, or the authenticator as the second step. Not a recovery code, not a
    // provider alone, not a join code (which starts its session with no proof at all).
    if (age.trust !== false && (age.verifiedBy === 'password' || age.verifiedBy === 'passkey' || age.verifiedBy === 'totp')) this.trustMachine(username, deviceId)
    return session
  }

  /**
   * The account and device this id belongs to, or null.
   *
   * A device id names exactly one account, which is why renewal needs no
   * username on the wire: asking the caller to also name it would be one more
   * thing to get wrong and nothing more to prove.
   */
  deviceOwner(deviceId: string): { username: string; device: V2Device } | null {
    for (const account of this.accounts) {
      const device = account.devices.find((d) => d.id === deviceId)
      if (device) return { username: account.username, device }
    }
    return null
  }

  /**
   * Every OTHER session this device holds, closed.
   *
   * A renewal replaces rather than adds: a month of renewals must not be a
   * month of accumulating bearer tokens, each one still good. Which sessions
   * belonged to the device is a fact the registry already holds, so it is not
   * asked of the caller — a client that forgot to name its old jti would
   * otherwise leave it live, and a client that named somebody else's would be
   * closing a session that is not its own.
   */
  closeOtherSessionsForDevice(username: string, deviceId: string, keepJti: string): number {
    const account = this.get(username)
    if (!account) return 0
    const kept = account.sessions.filter((s) => s.dev !== deviceId || s.jti === keepJti)
    const closed = account.sessions.length - kept.length
    if (closed > 0) this.replace({ ...account, sessions: kept })
    return closed
  }

  isLiveSession(username: string, jti: string): boolean {
    return this.get(username)?.sessions.some((s) => s.jti === jti) ?? false
  }

  /**
   * SIGN-OUT. The id is published as revoked, like a password change's: a
   * machine checks a device pass offline against that list, and a pass minted
   * under this sitting must stop opening machines when the sitting ends.
   */
  closeSession(username: string, jti: string): void {
    const account = this.get(username)
    if (!account) return
    const ending = account.sessions.filter((s) => s.jti === jti)
    const ids = ending.length === 0 ? [jti] : endedIds(ending)
    this.replace(this.withRevoked({ ...account, sessions: account.sessions.filter((s) => s.jti !== jti) }, ids))
  }

  /**
   * The account and device a set of verified claims names, or null. The
   * signature was already checked; this is the half a signature cannot answer
   * — was this session ended, was this device taken away, does this account
   * still exist.
   */
  authenticate(claims: { sub: string; dev: string; jti: string }): { account: V2Account; device: V2Device } | null {
    // A phone nobody kept in time is revoked before anything of this account is answered.
    const account = this.sweepPendingPhones(claims.sub)
    if (!account) return null
    const device = account.devices.find((d) => d.id === claims.dev)
    if (!device) return null
    const session = account.sessions.find((s) => s.jti === claims.jti)
    if (!session) return null
    /**
     * IDLE SEVEN DAYS, OR THIRTY SINCE THE SIGN-IN, AND IT IS OVER (auth UX
     * 2026-11-09). Closed here, the one place every authenticated request
     * passes, so no route can forget to ask. A session written before the
     * ruling has no clock yet: it gets one now, so it has thirty days from
     * the deploy rather than ending on the spot.
     */
    const at = this.now()
    // A kept phone's session lives until revoked (owner 2026-11-17); every other ends on the clock.
    if (!(livesUntilRevoked(device) && session.via !== 'console') && sessionEnded(session, at) !== null) {
      this.closeSession(account.username, session.jti)
      return null
    }
    const stale = session.lastUsedAt === undefined || at - session.lastUsedAt >= LAST_USED_GRAIN_MS
    if (session.signedInAt === undefined || stale) {
      const touched: V2Session = { ...session, signedInAt: session.signedInAt ?? at, lastUsedAt: at }
      const next = { ...account, sessions: account.sessions.map((s) => (s.jti === session.jti ? touched : s)) }
      this.replace(next)
      return { account: next, device }
    }
    return { account, device }
  }

  /**
   * The live sitting a device would renew from: its newest, if it has not
   * ended. Null means there is nothing to carry forward — renewal is not a
   * way to start a new thirty days on the device key alone.
   */
  liveSessionOf(username: string, deviceId: string): V2Session | null {
    const at = this.now()
    // A phone nobody kept in time has no sitting to carry forward.
    const account = this.sweepPendingPhones(username)
    const lasting = livesUntilRevoked(account?.devices.find((d) => d.id === deviceId))
    const mine = (account?.sessions ?? []).filter((s) => s.dev === deviceId && ((lasting && s.via !== 'console') || sessionEnded(s, at) === null))
    return mine.sort((a, b) => b.issuedAt - a.issuedAt)[0] ?? null
  }

  /** The sitting this token names, or null. */
  session(username: string, jti: string): V2Session | null {
    return this.get(username)?.sessions.find((s) => s.jti === jti) ?? null
  }

  /** This sitting just proved itself again: the five-minute window opens from now. */
  /**
   * EVERY OTHER MACHINE PROVES ITSELF AGAIN, AND EVERY OTHER PHONE JOINS AGAIN.
   * A machine's trust was earned under the password of its day, and a trusted
   * phone's under the step-up its code was minted with; "Not me" and a password
   * change say that password may be someone else's, so only the device the
   * owner is on keeps it (security review 2026-11-09; phones 2026-11-16).
   */
  untrustOtherMachines(username: string, keepDeviceId: string | null): void {
    const account = this.get(username)
    const trusted = (d: V2Device): boolean =>
      d.id !== keepDeviceId && (d.machine === true || d.phonePassAt !== undefined || d.phonePending !== undefined)
    if (!account || !account.devices.some(trusted)) return
    // A phone joined under that password is trusted the same way (or waiting to be), and walks back in only by a new phone's code.
    const unkept = account.devices.filter((d) => d.id !== keepDeviceId && d.phonePending !== undefined).map((d) => d.id)
    const devices = account.devices.map((d) => {
      if (!trusted(d)) return d
      const { machine: _machine, phonePassAt: _phone, phonePending: _pending, ...rest } = d
      return rest
    })
    this.replace({ ...account, devices })
    // A phone still waiting to be kept joined on a code that password may have minted for someone else: it goes.
    for (const id of unkept) this.dropUnkeptPhone(username, id)
  }

  /**
   * PHONES WAITING ON THIS MAC: joined with a code it showed, not kept yet.
   * Those whose time ran out are revoked first, so a Mac never offers one.
   */
  pendingPhones(username: string, byDeviceId: string): { deviceId: string; name: string; match: string; at: number; until: number }[] {
    const account = this.sweepPendingPhones(username)
    if (!account) return []
    // The match number is the phone's key in six digits: the owner checks it against the phone, since the name is the joiner's to choose.
    return account.devices.flatMap((d) =>
      d.phonePending !== undefined && d.phonePending.by === byDeviceId
        ? [{ deviceId: d.id, name: d.name, match: phoneMatchCode(d.jwk, d.phonePending.salt) ?? '', at: d.phonePending.at, until: d.phonePending.until }]
        : []
    )
  }

  /**
   * KEEP IT: the Mac that showed the code says yes, in time. The phone is a
   * trusted phone from now (phonePassAt): its passes need no proof, and its
   * session lives until revoked. Anyone else asking, or too late, is not_found.
   */
  keepPhone(username: string, deviceId: string, byDeviceId: string): { ok: true } | Refused<'not_found'> {
    const account = this.sweepPendingPhones(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    if (!account || device?.phonePending === undefined || device.phonePending.by !== byDeviceId) return { ok: false, reason: 'not_found' }
    const { phonePending: _kept, ...plain } = device
    const kept: V2Device = { ...plain, phonePassAt: this.now() }
    this.replace({ ...account, devices: account.devices.map((d) => (d.id === deviceId ? kept : d)) })
    return { ok: true }
  }

  /** REMOVE IT: the Mac that showed the code says no. Revoked everywhere, as Devices does. */
  removePendingPhone(username: string, deviceId: string, byDeviceId: string): { ok: true } | Refused<'not_found'> {
    const account = this.sweepPendingPhones(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    if (!account || device?.phonePending === undefined || device.phonePending.by !== byDeviceId) return { ok: false, reason: 'not_found' }
    const revoked = this.revokeDevice(username, deviceId)
    return revoked.ok ? revoked : { ok: false, reason: 'not_found' }
  }

  /**
   * NO ANSWER IN TIME IS A NO: every pending phone of the account whose window
   * has passed is revoked, as Remove would. Asked wherever the account is read
   * for a request (authenticate), so it happens on the next request of anyone
   * on the account, the phone's own included. The account as it is after.
   */
  sweepPendingPhones(username: string): V2Account | null {
    const account = this.get(username)
    if (!account) return null
    const at = this.now()
    const lapsed = account.devices.filter((d) => d.phonePending !== undefined && d.phonePending.until <= at)
    if (lapsed.length === 0) return account
    for (const d of lapsed) this.dropUnkeptPhone(username, d.id)
    return this.get(username)
  }

  /**
   * A phone that was never kept goes: revoked everywhere, as Remove does. When
   * it is somehow the account's last device (the Mac that showed the code was
   * revoked meanwhile), revoking refuses, so its mark and sittings end instead:
   * a plain phone with no session, which a sweep never meets again.
   */
  private dropUnkeptPhone(username: string, deviceId: string): void {
    if (this.revokeDevice(username, deviceId).ok) return
    const account = this.get(username)
    if (!account) return
    const ended = account.sessions.filter((s) => s.dev === deviceId)
    const devices = account.devices.map((d) => {
      if (d.id !== deviceId) return d
      const { phonePending: _gone, ...plain } = d
      return plain
    })
    this.replace(this.withRevoked({ ...account, devices, sessions: account.sessions.filter((s) => s.dev !== deviceId) }, endedIds(ended), endedIds(ended)))
  }

  /** This desktop proved itself: from now on a trusted machine of the account. Never a sandbox, whatever it proved. */
  trustMachine(username: string, deviceId: string): void {
    const account = this.get(username)
    if (!account) return
    const device = account.devices.find((d) => d.id === deviceId)
    if (!device || device.kind !== 'desktop' || device.machine === true || isSandbox(device)) return
    this.replace({ ...account, devices: account.devices.map((d) => (d.id === deviceId ? { ...d, machine: true as const } : d)) })
  }

  markVerified(username: string, jti: string, by: VerifiedBy): void {
    const account = this.get(username)
    if (!account || !account.sessions.some((s) => s.jti === jti)) return
    const at = this.now()
    this.replace({
      ...account,
      sessions: account.sessions.map((s) => (s.jti === jti ? { ...s, verifiedAt: at, verifiedBy: by } : s))
    })
  }

  /** Last seen, for the Devices list. Written on a read, so it stays honest. */
  touch(username: string, deviceId: string): void {
    const account = this.get(username)
    if (!account) return
    const at = this.now()
    const devices = account.devices.map((d) => (d.id === deviceId ? { ...d, lastSeenAt: at } : d))
    this.replace({ ...account, devices })
  }

  // ── revoking ───────────────────────────────────────────────────────────

  /**
   * REVOKE. The device's sessions end with it, and its id joins the published
   * revoked list so a door verifying offline refuses it too. The CURRENT
   * device may be revoked — signing yourself out of the machine in your hand
   * is a thing people mean to do — but the LAST one may not: an account with
   * no device is an account nobody can prove.
   */
  revokeDevice(username: string, deviceId: string): { ok: true } | Refused<'last_device' | 'not_found'> {
    const account = this.get(username)
    if (!account) return { ok: false, reason: 'not_found' }
    if (!account.devices.some((d) => d.id === deviceId)) return { ok: false, reason: 'not_found' }
    if (account.devices.length <= 1) return { ok: false, reason: 'last_device' }
    // The device AND every sitting it opened: a door checking offline sees
    // both in the published list, so neither outlives the revocation.
    const ended = endedIds(account.sessions.filter((s) => s.dev === deviceId))
    this.replace(
      this.withRevoked(
        {
          ...account,
          devices: account.devices.filter((d) => d.id !== deviceId),
          desktops: account.desktops.filter((d) => d.deviceId !== deviceId),
          sessions: account.sessions.filter((s) => s.dev !== deviceId)
        },
        [deviceId, ...ended],
        ended
      )
    )
    return { ok: true }
  }

  /**
   * A HOST TEARS A SANDBOX DOWN: revoked exactly as Devices revokes, and only
   * a sandbox of this account — anything else is not_found, so the route
   * cannot be used to take a machine or a phone off. The caller is checked by
   * the route (v2-sandbox.ts).
   */
  removeSandbox(username: string, deviceId: string): { ok: true; name: string } | Refused<'last_device' | 'not_found'> {
    const device = this.get(username)?.devices.find((d) => d.id === deviceId)
    if (!device || !isSandbox(device)) return { ok: false, reason: 'not_found' }
    const out = this.revokeDevice(username, deviceId)
    return out.ok ? { ok: true, name: device.name } : out
  }

  /**
   * A COOKREW CLOUD ORDER ENDED: the hosted sandbox it made goes, revoked as
   * Devices revokes. Only the device whose mark names THIS order — so an order
   * can take nothing of the user's but the VM it made (v2-cloud.ts · settle).
   */
  removeHostedSandbox(username: string, deviceId: string, orderId: string): { ok: true; name: string } | Refused<'last_device' | 'not_found'> {
    const account = this.get(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    if (!account || !device || device.sandbox?.hostedBy?.orderId !== orderId) return { ok: false, reason: 'not_found' }
    const out = this.removeSandbox(username, deviceId)
    if (out.ok || out.reason !== 'last_device') return out
    /*
     * THE LAST DEVICE LEFT IS THE PROVIDER'S VM (the user revoked their own).
     * It cannot be taken off, so it is ended in place: its id and every sitting
     * it opened are published as revoked, and nothing it holds verifies again.
     */
    const ended = endedIds(account.sessions.filter((s) => s.dev === deviceId))
    this.replace(this.withRevoked({ ...account, sessions: account.sessions.filter((s) => s.dev !== deviceId) }, [deviceId, ...ended], ended))
    return out
  }

  /**
   * THE GUESTS OF ONE SANDBOX (S6), replaced whole. Each entry must be the
   * username of an account that exists now, never the owner's own, at most
   * SANDBOX_GUESTS_MAX after normalising (trimmed, lower-cased, deduplicated)
   * — names compared as `get` compares them. Nothing changes on a refusal.
   * The caller is checked by the route (v2-guests.ts).
   */
  setSandboxGuests(username: string, deviceId: string, input: unknown): { ok: true; guests: string[] } | GuestsRefusal {
    const account = this.get(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    if (!account || !device || device.sandbox === undefined) return { ok: false, reason: 'not_found' }
    if (!Array.isArray(input) || input.some((name) => typeof name !== 'string')) return { ok: false, reason: 'bad_guests' }
    // A deleted account's name is nobody's and is dropped without a word (review L5); `unknown_user` is for names never held.
    const guests = [...new Set((input as string[]).map((name) => name.trim().toLowerCase()))].filter((name) => !this.isRetired(name))
    if (guests.length > SANDBOX_GUESTS_MAX || guests.includes(account.username)) return { ok: false, reason: 'bad_guests' }
    const unknown = guests.filter((name) => !USERNAME.test(name) || !this.has(name))
    if (unknown.length > 0) return { ok: false, reason: 'unknown_user', usernames: unknown }
    // This room counts once, whether or not it already lists them: writing a list again is no new room.
    const elsewhere = (name: string): number =>
      (this.guestRooms.get(name) ?? []).filter((room) => !(room.owner === account.username && room.deviceId === deviceId)).length
    const full = guests.filter((name) => elsewhere(name) >= GUEST_ROOMS_MAX)
    if (full.length > 0) return { ok: false, reason: 'guest_full', usernames: full }
    const { guests: _before, ...mark } = device.sandbox
    const listed: V2Device = { ...device, sandbox: guests.length === 0 ? mark : { ...mark, guests } }
    this.replace({ ...account, devices: account.devices.map((d) => (d.id === deviceId ? listed : d)) })
    return { ok: true, guests }
  }

  /**
   * THE ROOM ON ONE SANDBOX, as its row publishes it (v2-rooms.ts writes it
   * from the room store). Nothing is written when the row already says so,
   * so a reconcile that finds things in step writes nothing. False when the
   * device is not a sandbox of this account.
   */
  setRoomMark(username: string, deviceId: string, room: { id: string; owner: string; state: 'open' | 'ended' }): boolean {
    const account = this.get(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    if (!account || !device || device.sandbox === undefined) return false
    if (device.sandbox.roomId === room.id && device.sandbox.roomOwner === room.owner && device.sandbox.roomState === room.state) return true
    const marked: V2Device = { ...device, sandbox: { ...device.sandbox, roomId: room.id, roomOwner: room.owner, roomState: room.state } }
    this.replace({ ...account, devices: account.devices.map((d) => (d.id === deviceId ? marked : d)) })
    return true
  }

  /** Every sandbox device of every account: what a room store starting up migrates from. */
  allSandboxes(): { username: string; device: V2Device }[] {
    return this.accounts.flatMap((account) => account.devices.filter(isSandbox).map((device) => ({ username: account.username, device })))
  }

  /** Every sandbox, of any account, that lists this guest — with the name it goes by now. */
  guestRoomsOf(guest: string): GuestRoom[] {
    return (this.guestRooms.get(guest) ?? []).flatMap(({ owner, deviceId }) => {
      const room = this.guestRoom(guest, deviceId)
      return room !== null && room.owner === owner ? [room] : []
    })
  }

  /**
   * THE SANDBOX `deviceId` IF IT LISTS THIS GUEST, else null — the one question
   * a guest pass and a guest's relay request ask. Read through the index and
   * then confirmed against the device itself, so the answer is the store's.
   */
  guestRoom(guest: string, deviceId: string): GuestRoom | null {
    const indexed = (this.guestRooms.get(guest) ?? []).find((room) => room.deviceId === deviceId)
    if (indexed === undefined) return null
    const device = this.get(indexed.owner)?.devices.find((d) => d.id === deviceId)
    if (device?.sandbox?.guests?.includes(guest) !== true) return null
    return { owner: indexed.owner, deviceId, name: device.name }
  }

  // ── profile, desktops, password, recovery ──────────────────────────────

  setProfile(
    username: string,
    input: { displayName?: unknown; avatar?: unknown; skin?: unknown }
  ): { ok: true } | Refused<'not_found' | 'bad_profile'> {
    const account = this.get(username)
    if (!account) return { ok: false, reason: 'not_found' }
    let displayName = account.displayName
    if (input.displayName !== undefined) {
      if (typeof input.displayName !== 'string' || input.displayName.trim().length > DISPLAY_NAME_MAX) {
        return { ok: false, reason: 'bad_profile' }
      }
      displayName = input.displayName.trim()
    }
    let avatar = account.avatar
    if (input.avatar !== undefined) {
      if (input.avatar === null || input.avatar === '') avatar = null
      else if (typeof input.avatar !== 'string' || input.avatar.length > AVATAR_MAX || !AVATAR.test(input.avatar)) {
        return { ok: false, reason: 'bad_profile' }
      } else avatar = input.avatar
    }
    let skin = account.skin ?? null
    if (input.skin !== undefined) {
      if (input.skin === null) skin = null
      else if (!isAccountSkinId(input.skin)) return { ok: false, reason: 'bad_profile' }
      else skin = input.skin
    }
    this.replace({ ...account, displayName, avatar, skin })
    return { ok: true }
  }

  /**
   * THE DESKTOP WITH THIS DEVICE ID, whoever owns it.
   *
   * Every other reader of this store comes in through an account, because a
   * machine's addresses belong to the person who owns it. DNS does not: a
   * resolver asks about a name and knows nothing about accounts, so the zone
   * needs the one lookup that crosses them — and answers only with what the
   * desktop itself signed and published.
   *
   * AN INDEX, not a scan. It was a scan, on the argument that the alpha holds
   * a handful of accounts — but the caller is unauthenticated UDP and the cost
   * is paid on the API's own event loop, so the size of the registry was
   * something a stranger got to choose. The index is kept in step by `replace`
   * alone, which every write to an account already goes through.
   */
  desktopFor(deviceId: string): V2Desktop | null {
    return this.desktops.get(deviceId)?.desktop ?? null
  }

  /** The most recent change to any desktop — half of the DNS zone's serial. */
  desktopsChangedAt(): number {
    return this.desktopsChanged
  }

  /**
   * A desktop tells the directory which workspaces exist on it, by name and
   * id. Only that desktop may — the route checks the token's device against
   * the path — and both lists are bounded, because this is a fact about a
   * machine and not a place to put a machine's contents.
   */
  putDesktop(
    username: string,
    deviceId: string,
    input: {
      name: unknown
      workspaces: unknown
      doors?: unknown
      reach?: V2Reach | null
      /** Already read by v2-reach-nodes.ts · readReachNodes; absent keeps what is filed. */
      nodes?: readonly V2ReachNode[]
      profile?: unknown
      appVersion?: unknown
    }
  ): { ok: true; moved: readonly DoorMove[] } | Refused<'not_found' | 'bad_desktop'> {
    const account = this.get(username)
    if (!account) return { ok: false, reason: 'not_found' }
    const device = account.devices.find((d) => d.id === deviceId)
    if (!device) return { ok: false, reason: 'not_found' }
    // Only a desktop files a desktop record: a phone, a browser or a watch that did would read as a Mac (review M1).
    if (device.kind !== 'desktop') return { ok: false, reason: 'bad_desktop' }
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (name.length === 0 || name.length > DEVICE_NAME_MAX) return { ok: false, reason: 'bad_desktop' }
    if (!Array.isArray(input.workspaces) || input.workspaces.length > WORKSPACES_MAX) {
      return { ok: false, reason: 'bad_desktop' }
    }
    const workspaces: V2Workspace[] = []
    for (const raw of input.workspaces as unknown[]) {
      if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'bad_desktop' }
      const { id, name: label } = raw as { id?: unknown; name?: unknown }
      if (typeof id !== 'string' || id.length === 0 || id.length > WORKSPACE_NAME_MAX) {
        return { ok: false, reason: 'bad_desktop' }
      }
      if (typeof label !== 'string' || label.length === 0 || label.length > WORKSPACE_NAME_MAX) {
        return { ok: false, reason: 'bad_desktop' }
      }
      workspaces.push({ id, name: label })
    }
    /**
     * THE DOORS IT IS SERVING, and they are claims rather than descriptions.
     *
     * Absent keeps what is stored — the same rule as `reach`, for the same
     * reason: a desktop renaming a workspace has not stopped serving, and a
     * PUT that quietly emptied the list would hand every one of its doors back
     * to nobody. An EMPTY ARRAY is a statement and does release them.
     */
    let doors: string[] | null = null
    if (input.doors !== undefined) {
      if (!Array.isArray(input.doors) || input.doors.length > DOORS_MAX) {
        return { ok: false, reason: 'bad_desktop' }
      }
      for (const team of input.doors as unknown[]) {
        if (!isTeamSlug(team)) return { ok: false, reason: 'bad_desktop' }
      }
      doors = [...new Set(input.doors as string[])]
    }
    // A PUT with no reach keeps the one already stored: a desktop that is
    // only renaming a workspace has not forgotten where it lives, and making
    // it re-sign a card to say so would mean the address disappears whenever
    // the two writes are not made together.
    const held = account.desktops.find((d) => d.deviceId === deviceId) ?? null
    const reach = input.reach === undefined ? (held?.reach ?? null) : input.reach
    // Absent keeps what is filed, like reach: a PUT about a renamed workspace
    // has not forgotten what the machine is.
    const profile = readProfile(input.profile)
    const appVersion = readAppVersion(input.appVersion)
    if (profile === BAD || appVersion === BAD) return { ok: false, reason: 'bad_desktop' }
    const keptProfile = profile === undefined ? held?.profile : profile
    const keptVersion = appVersion === undefined ? held?.appVersion : appVersion
    // Absent keeps what is filed: the route turns a card with no node lines
    // into [] itself (v2-routes.ts), and a PUT with no card says nothing of them.
    const keptNodes = input.nodes === undefined ? held?.nodes : input.nodes.map((node) => ({ id: node.id, origin: node.origin }))
    const desktop: V2Desktop = {
      deviceId,
      name,
      workspaces,
      ...(held?.doors === undefined ? {} : { doors: held.doors }),
      reach,
      ...(keptNodes === undefined ? {} : { nodes: keptNodes }),
      ...(keptProfile === undefined ? {} : { profile: keptProfile }),
      ...(keptVersion === undefined ? {} : { appVersion: keptVersion }),
      updatedAt: this.now()
    }
    const known = held !== null
    const listed: readonly V2Desktop[] = known
      ? account.desktops.map((d) => (d.deviceId === deviceId ? desktop : d))
      : [...account.desktops, desktop]
    if (doors === null) {
      this.replace({ ...account, desktops: listed })
      return { ok: true, moved: [] }
    }
    const { desktops, moved } = this.applyDoors(listed, deviceId, doors)
    this.replace({ ...account, desktops })
    return { ok: true, moved }
  }

  /**
   * ONE NAME, ONE HOLDER — applied to a whole list at once.
   *
   * Each named team is taken off every OTHER desktop and given to this one,
   * keeping the `since` it already had; anything this desktop used to hold and
   * no longer names is released. `since` is minted here and never accepted
   * from a caller: the sentence says "served by MacBook Pro since Tue", and a
   * Mac with a wrong clock would otherwise print a wrong day on another Mac's
   * screen.
   */
  private applyDoors(
    desktops: readonly V2Desktop[],
    deviceId: string,
    teams: readonly string[]
  ): { desktops: readonly V2Desktop[]; moved: readonly DoorMove[] } {
    const at = this.now()
    const moved: DoorMove[] = []
    let next = desktops
    for (const team of teams) {
      const before = doorHolderOf(next, team)
      if (before !== null && before.deviceId !== deviceId) {
        moved.push({ team, from: before.deviceId, fromName: before.name })
      }
      next = move(next, team, deviceId, at)
    }
    // What this desktop used to hold and did not name again. Dropped from it
    // alone — a door another Mac holds is not this PUT's to release.
    const dropped = (next.find((d) => d.deviceId === deviceId)?.doors ?? []).filter(
      (door) => !teams.includes(door.team)
    )
    for (const door of dropped) next = move(next, door.team, null, at)
    return { desktops: next, moved }
  }

  /**
   * MOVE ONE DOOR, from wherever it is to this machine — what the relay calls
   * when a Mac takes a name over at the hub rather than at a save sheet.
   *
   * `toDeviceId` of null releases the claim without giving it to anybody: the
   * door moved to a machine this account has not filed a desktop record for,
   * and saying "nobody holds it" is truer than leaving it on the Mac that just
   * stopped serving it.
   */
  moveDoor(
    username: string,
    team: string,
    toDeviceId: string | null
  ): { ok: true; from: V2Desktop | null } | Refused<'not_found' | 'bad_desktop'> {
    const account = this.get(username)
    if (!account) return { ok: false, reason: 'not_found' }
    if (!isTeamSlug(team)) return { ok: false, reason: 'bad_desktop' }
    const from = doorHolderOf(account.desktops, team)
    if (from?.deviceId === toDeviceId) return { ok: true, from: null }
    this.replace({ ...account, desktops: move(account.desktops, team, toDeviceId, this.now()) })
    return { ok: true, from }
  }

  /** Which desktop of this account holds `team` right now, if any. */
  doorHolder(username: string, team: string): V2Desktop | null {
    const account = this.get(username)
    return account === null ? null : doorHolderOf(account.desktops, team)
  }

  /**
   * CHANGING A PASSWORD ENDS EVERY OTHER SITTING.
   *
   * Somebody changes their password because they think someone else has it.
   * Leaving the other sessions open would mean the change did nothing to the
   * only thing they were worried about. The caller's own session survives —
   * being signed out of the browser you just used reads as a failure — and
   * the ended session ids join the published revoked list, so a door refuses
   * them without asking us.
   */
  async changePassword(
    username: string,
    current: unknown,
    next: unknown,
    keepJti?: string
  ): Promise<{ ok: true } | Refused<'bad_credentials' | 'weak_password' | 'same_password'>> {
    const account = this.get(username)
    const right = await passwordGate.run(() =>
      verifyPassword(account?.password ?? null, typeof current === 'string' ? current : '')
    )
    if (!right || !account) return { ok: false, reason: 'bad_credentials' }
    if (!passwordIsAcceptable(next)) return { ok: false, reason: 'weak_password' }
    /**
     * THE SAME PASSWORD IS NOT A CHANGE, and answering 204 to one would be a
     * lie with consequences: a person changes their password because they
     * think somebody else has it, and this route ends every OTHER sitting as
     * part of doing so. Told "done", they would walk away believing the one
     * thing they came to fix had been fixed.
     */
    if (next === current) return { ok: false, reason: 'same_password' }
    const hashed = await passwordGate.run(() => hashPassword(next))
    // Re-read: stretching took long enough that a device may have signed in
    // meanwhile, and that sitting must be ended by this change too.
    const fresh = this.get(username) ?? account
    this.replace(
      this.withRevoked(
        { ...fresh, password: hashed, sessions: this.keptSessions(fresh, keepJti) },
        this.otherSessions(fresh, keepJti)
      )
    )
    // A machine trusted under the old password proves itself under the new one.
    this.untrustOtherMachines(username, fresh.sessions.find((s) => s.jti === keepJti)?.dev ?? null)
    return { ok: true }
  }

  /**
   * A FIRST PASSWORD for an account that began at a provider (owner's ruling
   * 3, 2026-11-09: entering a machine with no passkey needs one). Not a change:
   * nobody else was holding a password, so no sitting ends. The caller has
   * checked the five-minute verification.
   */
  async setFirstPassword(username: string, next: unknown): Promise<{ ok: true } | Refused<'not_passwordless' | 'weak_password'>> {
    const account = this.get(username)
    if (!account || account.passwordless !== true) return { ok: false, reason: 'not_passwordless' }
    if (!passwordIsAcceptable(next)) return { ok: false, reason: 'weak_password' }
    const hashed = await passwordGate.run(() => hashPassword(next))
    const fresh = this.get(username) ?? account
    this.replace({ ...fresh, password: hashed, passwordless: false })
    return { ok: true }
  }

  private otherSessions(account: V2Account, keepJti?: string): string[] {
    return endedIds(
      account.sessions.filter((s) => s.jti !== keepJti),
      account.sessions.filter((s) => s.jti === keepJti)
    )
  }
  private keptSessions(account: V2Account, keepJti?: string): V2Session[] {
    return account.sessions.filter((s) => s.jti === keepJti)
  }

  /**
   * Eight codes, shown once, REPLACING any previous set — so an old sheet
   * found in a drawer opens nothing. Only their hashes are kept.
   */
  mintRecoveryCodes(username: string, keepJti?: string, opts: { keepSessions?: boolean } = {}): string[] {
    const account = this.get(username)
    if (!account) return []
    const codes = Array.from({ length: RECOVERY_CODES }, () => mintRecoveryCode())
    // A SET-UP'S FIRST SHEET is not "someone else is in": the account is adding its
    // second step on a new device it just proved (signin-ux 12-08). Ending every
    // sitting there signed the owner's Mac out for setting up a phone.
    if (opts.keepSessions === true) {
      this.replace({ ...account, recovery: codes.map((code) => hashRecoveryCode(code)) })
      return codes
    }
    // Same reasoning as a password change: a new sheet of codes is what a
    // person does when they think someone else is in, so the other sittings
    // end with it and their ids are published as revoked.
    this.replace(
      this.withRevoked(
        {
          ...account,
          recovery: codes.map((code) => hashRecoveryCode(code)),
          sessions: this.keptSessions(account, keepJti)
        },
        this.otherSessions(account, keepJti)
      )
    )
    return codes
  }

  /** Single use: the code that matched is consumed before this returns true. */
  useRecoveryCode(username: string, code: unknown): boolean {
    const account = this.get(username)
    if (!account || typeof code !== 'string') return false
    const at = account.recovery.findIndex((stored) => recoveryCodeMatches(stored, code))
    if (at < 0) return false
    this.replace({ ...account, recovery: account.recovery.filter((_, i) => i !== at) })
    return true
  }

  recoveryCodesLeft(username: string): number {
    return this.get(username)?.recovery.length ?? 0
  }
}
