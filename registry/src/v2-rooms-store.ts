import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeAtomically } from './v2-cloud-file'
import { boundInvites, isLive, parseStoredInvites, revokeLive, type StoredInvite } from './v2-room-invites-held'
import type { RoomState } from '../../src/shared/rooms'

/**
 * ROOMS, AS THE REGISTRY KEEPS THEM (src/shared/rooms.ts is the contract).
 *
 * One record per sandbox device, in its own file beside the account store.
 * The record is the room's truth: who owns it, who is in it, what it is
 * called, whether it is over. What the sandbox and the relay read at the
 * door (V2Device.sandbox.guests) is written from it (v2-rooms.ts).
 *
 * An ENDED room keeps its members for the record and changes no more; it is
 * dropped ROOM_ENDED_KEEP_MS after it ended. At most ROOMS_MAX are held: an
 * open room is never dropped to make space, the oldest ended ones are.
 *
 * `guests` are the members other than the sandbox's own account, which is
 * always one; `owner` is the account or one of the guests.
 *
 * THE FILE IS WRITTEN AT MOST EVERY SAVE_EVERY_MS, and a batch of changes (a
 * reconcile over every room of an account) writes it once when the batch
 * ends: a store of fifty thousand rooms is not rewritten once per room.
 *
 * INVITE LINKS (v2-room-invites-held.ts) are kept on their room's record,
 * hashed, bounded per room, and indexed by hash. They go wherever the room
 * goes: forgotten with it, kept (and answered as ended) while an ended one is
 * kept. A CHANGE OF OWNER REVOKES THE LIVE ONES: an invite is the owner's,
 * and the next owner never held those tokens, so could not revoke them.
 */

export const ROOMS_FILE = 'rooms-v2.json'
export const ROOMS_MAX = 50_000
export const ROOM_ENDED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** The workspace a room is called by until its sandbox files one. */
export const ROOM_DEFAULT_WORKSPACE = 'main'
/** Members besides the sandbox's own account, at most: the guest list's own bound. */
export const ROOM_MEMBERS_MAX = 20

export interface StoredRoom {
  readonly id: string
  readonly deviceId: string
  readonly account: string
  readonly owner: string
  readonly guests: readonly string[]
  readonly state: RoomState
  readonly workspace: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly endsAt: number
  readonly endedAt?: number
  readonly lastMessageAt: number
  /** Invite links, hashed (v2-room-invites-held.ts). Absent when the room has none. */
  readonly invites?: readonly StoredInvite[]
}

export interface NewRoom {
  readonly deviceId: string
  readonly account: string
  readonly guests: readonly string[]
  readonly endsAt: number
  readonly workspace?: string
  /** When it began, if not now: a room migrated from a guest list dates from its sandbox, so every boot agrees. */
  readonly createdAt?: number
}

interface Persisted {
  version: 1
  rooms: StoredRoom[]
}

const ROOM_ID = /^[A-Za-z0-9_-]{22}$/
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** src/shared/rooms.ts bounds a username at 64 in a room; a workspace name at 80. */
const USERNAME_MAX = 64
const WORKSPACE_MAX = 80

/** A room id, 22 base64url characters, the shape order ids have. */
export const isRoomId = (value: string): boolean => ROOM_ID.test(value)

/**
 * A ROOM'S ID, MINTED FROM ITS DEVICE: the same sandbox always gives the same
 * id, so a room migrated from a guest list, made again after a crash, or made
 * by two hooks at once is one room. Not a secret: a room's view names its
 * device anyway, and an id opens nothing without a member's session.
 */
export const roomIdFor = (deviceId: string): string =>
  createHash('sha256').update(`cookrew-room:${deviceId}`).digest('base64url').slice(0, 22)

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const isName = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/**
 * A ROOM AS READ FROM DISK, validated field by field (a file is not trusted
 * because it is ours): an id of exactly 22 base64url characters, a device id,
 * names within their limits, at most 20 members each 1–64 characters, a known
 * state, and whole non-negative times. Any field out of bounds drops the
 * record, rather than letting a tampered one reach a door.
 */
const parseStored = (raw: unknown, at: number): StoredRoom | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ROOM_ID.test(r.id)) return null
  if (typeof r.deviceId !== 'string' || !DEVICE_ID.test(r.deviceId)) return null
  if (!isName(r.account, USERNAME_MAX) || !isName(r.owner, USERNAME_MAX) || !isName(r.workspace, WORKSPACE_MAX)) return null
  if (r.state !== 'open' && r.state !== 'ended') return null
  if (!Array.isArray(r.guests) || r.guests.length > ROOM_MEMBERS_MAX || !r.guests.every((g) => isName(g, USERNAME_MAX))) return null
  if (!isCount(r.createdAt) || !isCount(r.updatedAt) || !isCount(r.endsAt) || !isCount(r.lastMessageAt)) return null
  if (r.endedAt !== undefined && !isCount(r.endedAt)) return null
  // Bad invites drop only themselves (v2-room-invites-held.ts · parseStoredInvites): one that cannot be read admits nobody.
  const invites = parseStoredInvites(r.invites, at)
  return {
    id: r.id,
    deviceId: r.deviceId,
    account: r.account,
    owner: r.owner,
    guests: [...(r.guests as string[])],
    state: r.state,
    workspace: r.workspace,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    endsAt: r.endsAt,
    ...(r.endedAt === undefined ? {} : { endedAt: r.endedAt }),
    lastMessageAt: r.lastMessageAt,
    ...(invites === undefined ? {} : { invites })
  }
}

/** A room with its invites replaced: the field left out when there are none. */
const withInvites = (room: StoredRoom, invites: readonly StoredInvite[] | undefined): StoredRoom => {
  const { invites: _before, ...rest } = room
  return invites === undefined ? rest : { ...rest, invites }
}

/** How often the file is written at most, however fast rooms change. */
const SAVE_EVERY_MS = 250

/** Stores whose latest state is not on disk yet, flushed when the process ends: a debounce must never lose a change. */
const unsaved = new Set<RoomStore>()
process.once('exit', () => {
  for (const store of unsaved) {
    try {
      store.flush()
    } catch {
      // Nothing can be done for it at exit; the last write on disk stands.
    }
  }
})

export class RoomStore {
  private readonly base: string
  private readonly file: string
  private readonly now: () => number
  private readonly max: number
  private byDevice = new Map<string, StoredRoom>()
  private byId = new Map<string, StoredRoom>()
  /** username → device ids of the rooms it is in (as the account or a guest): the cross-account read. */
  private byUser = new Map<string, ReadonlySet<string>>()
  /** sha256 of an invite's token → the device id of its room. */
  private byInvite = new Map<string, string>()
  /** Inside batch(): saves wait for its end, so a reconcile of many rooms writes the file once. */
  private depth = 0
  private dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastWrite = 0
  private written = 0
  /** After close(): nothing is written again, by a timer or anyone. */
  private closed = false

  constructor(base: string, now: () => number = Date.now, max = ROOMS_MAX) {
    mkdirSync(base, { recursive: true })
    this.base = base
    this.file = path.join(base, ROOMS_FILE)
    this.now = now
    this.max = max
    if (existsSync(this.file)) this.load()
  }

  /** A torn file stops the process, as the account and order files do: nothing is reset behind anyone's back. */
  private load(): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new Error(`refusing to start: ${this.file} is not JSON (${error instanceof Error ? error.message : String(error)}). Restore it from a backup.`)
    }
    const held = parsed as Partial<Persisted> | null
    if (typeof held !== 'object' || held === null || !Array.isArray(held.rooms)) {
      throw new Error(`refusing to start: ${this.file} is not a room file. Restore it from a backup.`)
    }
    const at = this.now()
    for (const raw of held.rooms) {
      const room = parseStored(raw, at)
      if (room !== null && !this.expired(room, at)) this.index(room)
    }
  }

  // ── writing the file ───────────────────────────────────────────────────

  /**
   * SAVE, COALESCED. A batch of changes (a reconcile over many rooms) writes
   * once when it ends; outside one, the file is written immediately when it
   * has been idle, and otherwise at most every SAVE_EVERY_MS. The clock here
   * is the wall clock, not the store's: the file's pace is not a fact any
   * caller tests with a fake now.
   */
  private save(): void {
    if (this.closed) return
    if (this.depth > 0) {
      this.dirty = true
      return
    }
    const wait = SAVE_EVERY_MS - (Date.now() - this.lastWrite)
    if (wait <= 0) {
      this.writeNow()
      return
    }
    this.dirty = true
    unsaved.add(this)
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        if (this.dirty) this.writeNow()
      } catch {
        // A timer must never be what throws out of the process; the next change writes again.
        this.dirty = true
      }
    }, wait)
    // Never the reason a process stays alive: exit flushes what it holds (`unsaved`).
    this.timer.unref?.()
  }

  /**
   * THE ONE WRITE, temp file then rename (writeAtomically: a failed write
   * leaves no half file). A store whose directory was removed (a test's
   * teardown, a wipe) drops what it held silently: nothing here ever makes
   * the directory again, and a delayed save is no reason to resurrect it.
   */
  private writeNow(): void {
    this.dirty = false
    unsaved.delete(this)
    if (this.closed || !existsSync(this.base)) return
    this.lastWrite = Date.now()
    this.written += 1
    const body: Persisted = { version: 1, rooms: [...this.byDevice.values()] }
    writeAtomically(this.file, JSON.stringify(body))
  }

  /** Many changes, one write: what a standing or migration pass over rooms uses. */
  batch<T>(fn: () => T): T {
    this.depth += 1
    try {
      return fn()
    } finally {
      this.depth -= 1
      if (this.depth === 0 && this.dirty) this.writeNow()
    }
  }

  /** Write now whatever a batch or a debounce still holds. */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.dirty) this.writeNow()
  }

  /** Flushed and stopped: what the registry calls as it shuts down (server.ts, on close). */
  close(): void {
    if (this.closed) return
    this.flush()
    this.closed = true
    this.dirty = false
    unsaved.delete(this)
  }

  /** Files written so far: what a coalescing test asks. */
  writes(): number {
    return this.written
  }

  /** Is a change waiting to be written? */
  pending(): boolean {
    return this.dirty
  }

  /** Does the save timer keep the process alive? Never: it is unref'd. */
  holdsProcess(): boolean {
    return this.timer?.hasRef?.() ?? false
  }

  private expired(room: StoredRoom, at: number): boolean {
    return room.state === 'ended' && at - (room.endedAt ?? room.updatedAt) >= ROOM_ENDED_KEEP_MS
  }

  private usersOf(room: StoredRoom): string[] {
    return [room.account, ...room.guests]
  }

  private index(room: StoredRoom): void {
    this.byDevice.set(room.deviceId, room)
    this.byId.set(room.id, room)
    for (const user of this.usersOf(room)) this.byUser.set(user, new Set([...(this.byUser.get(user) ?? []), room.deviceId]))
    for (const invite of room.invites ?? []) this.byInvite.set(invite.hash, room.deviceId)
  }

  private unindex(room: StoredRoom): void {
    this.byDevice.delete(room.deviceId)
    this.byId.delete(room.id)
    for (const invite of room.invites ?? []) if (this.byInvite.get(invite.hash) === room.deviceId) this.byInvite.delete(invite.hash)
    for (const user of this.usersOf(room)) {
      const kept = new Set([...(this.byUser.get(user) ?? [])].filter((id) => id !== room.deviceId))
      if (kept.size === 0) this.byUser.delete(user)
      else this.byUser.set(user, kept)
    }
  }

  /** Ended rooms past their keep, gone, now (a read asks hourly). */
  sweep(): void {
    if (this.dropExpired()) this.save()
  }

  /** Ended rooms past their keep, gone. True when anything went. */
  private dropExpired(): boolean {
    const at = this.now()
    const gone = [...this.byDevice.values()].filter((room) => this.expired(room, at))
    for (const room of gone) this.unindex(room)
    return gone.length > 0
  }

  // ── reading ────────────────────────────────────────────────────────────

  forDevice(deviceId: string): StoredRoom | null {
    return this.byDevice.get(deviceId) ?? null
  }

  byRoomId(id: string): StoredRoom | null {
    return this.byId.get(id) ?? null
  }

  /** The room an invite belongs to, by the hash of its token, and the invite itself. */
  byInviteHash(hash: string): { room: StoredRoom; invite: StoredInvite } | null {
    const deviceId = this.byInvite.get(hash)
    const room = deviceId === undefined ? undefined : this.byDevice.get(deviceId)
    const invite = room?.invites?.find((i) => i.hash === hash)
    return room === undefined || invite === undefined ? null : { room, invite }
  }

  /** Every room this username is in, as the sandbox's account or a guest. */
  of(username: string): StoredRoom[] {
    return [...(this.byUser.get(username) ?? [])].flatMap((id) => {
      const room = this.byDevice.get(id)
      return room === undefined ? [] : [room]
    })
  }

  /** The accounts that host an open room: what a start brings into step. */
  openAccounts(): string[] {
    return [...new Set([...this.byDevice.values()].filter((room) => room.state === 'open').map((room) => room.account))]
  }

  size(): number {
    return this.byDevice.size
  }

  // ── writing ────────────────────────────────────────────────────────────

  /**
   * A NEW ROOM for a sandbox that has none, owned by its account. Null when
   * the store is full of open rooms (nothing open is dropped to make space),
   * or the device already has a room.
   */
  open(input: NewRoom): StoredRoom | null {
    if (this.byDevice.has(input.deviceId)) return null
    this.dropExpired()
    if (this.byDevice.size >= this.max && !this.makeRoom()) return null
    const at = this.now()
    const id = roomIdFor(input.deviceId)
    if (this.byId.has(id)) return null
    const room: StoredRoom = {
      id,
      deviceId: input.deviceId,
      account: input.account,
      owner: input.account,
      guests: [...input.guests],
      state: 'open',
      workspace: input.workspace ?? ROOM_DEFAULT_WORKSPACE,
      createdAt: input.createdAt ?? at,
      updatedAt: input.createdAt ?? at,
      endsAt: input.endsAt,
      lastMessageAt: 0
    }
    this.index(room)
    this.save()
    return room
  }

  /** The oldest ended room goes, to make space for one. False when every room is open. */
  private makeRoom(): boolean {
    const oldest = [...this.byDevice.values()]
      .filter((room) => room.state === 'ended')
      .sort((a, b) => (a.endedAt ?? a.updatedAt) - (b.endedAt ?? b.updatedAt))[0]
    if (oldest === undefined) return false
    this.unindex(oldest)
    return true
  }

  /** An open room's owner, guests or workspace, changed. Ended rooms change no more: null. A new owner revokes the live invites. */
  change(deviceId: string, patch: Partial<Pick<StoredRoom, 'owner' | 'guests' | 'workspace'>>): StoredRoom | null {
    const room = this.byDevice.get(deviceId)
    if (room === undefined || room.state !== 'open') return null
    const at = this.now()
    const handed = patch.owner !== undefined && patch.owner !== room.owner
    const next: StoredRoom = withInvites({ ...room, ...patch, updatedAt: at }, handed ? revokeLive(room.invites, at) : room.invites)
    this.unindex(room)
    this.index(next)
    this.save()
    return next
  }

  /** The room is over: its members are kept for the record. False when it was not open. */
  end(deviceId: string): boolean {
    const room = this.byDevice.get(deviceId)
    if (room === undefined || room.state !== 'open') return false
    const at = this.now()
    this.byDevice.set(deviceId, { ...room, state: 'ended', endedAt: at, updatedAt: at })
    this.byId.set(room.id, this.byDevice.get(deviceId) as StoredRoom)
    this.dropExpired()
    this.save()
    return true
  }

  // ── invites (v2-room-invites-held.ts) ───────────────────────────────────

  /**
   * AN INVITE ADDED to an open room, the bounds applied (the oldest live one
   * dropped past ROOM_INVITES_LIVE_MAX). Not activity: the room's updatedAt
   * stands. Null when the room is not open.
   */
  addInvite(deviceId: string, invite: StoredInvite): StoredRoom | null {
    const room = this.byDevice.get(deviceId)
    if (room === undefined || room.state !== 'open' || this.byInvite.has(invite.hash)) return null
    return this.replaceInvites(room, boundInvites([...(room.invites ?? []), invite], this.now()))
  }

  /** An invite revoked, if it is live in this room. True when one was. */
  revokeInvite(deviceId: string, hash: string): boolean {
    const room = this.byDevice.get(deviceId)
    const at = this.now()
    if (room === undefined || !(room.invites ?? []).some((i) => i.hash === hash && isLive(i, at))) return false
    this.replaceInvites(room, boundInvites((room.invites ?? []).map((i) => (i.hash === hash ? { ...i, revokedAt: at } : i)), at))
    return true
  }

  private replaceInvites(room: StoredRoom, invites: readonly StoredInvite[] | undefined): StoredRoom {
    const next = withInvites(room, invites)
    this.unindex(room)
    this.index(next)
    this.save()
    return next
  }

  /** Rooms on a deleted account's sandboxes: gone whole, as their record names the account. */
  forgetAccount(username: string): void {
    const own = this.of(username).filter((room) => room.account === username)
    for (const room of own) this.unindex(room)
    if (own.length > 0) this.save()
  }

  /**
   * An account is gone: it leaves every room it is a guest of, ended ones
   * too (no name of a deleted account stays in anyone's list), and a room it
   * owned goes back to the sandbox's account. Answers the open rooms it left.
   */
  forgetGuest(username: string): StoredRoom[] {
    const left = this.of(username).filter((room) => room.account !== username)
    if (left.length === 0) return []
    for (const room of left) {
      const handedBack = room.owner === username
      const next: StoredRoom = withInvites(
        {
          ...room,
          guests: room.guests.filter((g) => g !== username),
          owner: handedBack ? room.account : room.owner,
          ...(room.state === 'open' ? { updatedAt: this.now() } : {})
        },
        // The invites of an owner that is gone go with them: revoked, as a change of owner revokes them.
        handedBack ? revokeLive(room.invites, this.now()) : room.invites
      )
      this.unindex(room)
      this.index(next)
    }
    this.save()
    return left.filter((room) => room.state === 'open')
  }
}
