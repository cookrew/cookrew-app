import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeAtomically } from './v2-cloud-file'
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
 */

export const ROOMS_FILE = 'rooms-v2.json'
export const ROOMS_MAX = 50_000
export const ROOM_ENDED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** The workspace a room is called by until its sandbox files one. */
export const ROOM_DEFAULT_WORKSPACE = 'main'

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

const isStored = (raw: unknown): raw is StoredRoom => {
  if (typeof raw !== 'object' || raw === null) return false
  const r = raw as Record<string, unknown>
  return (
    typeof r.id === 'string' &&
    typeof r.deviceId === 'string' &&
    typeof r.account === 'string' &&
    typeof r.owner === 'string' &&
    Array.isArray(r.guests) &&
    r.guests.every((g) => typeof g === 'string') &&
    (r.state === 'open' || r.state === 'ended') &&
    typeof r.workspace === 'string' &&
    typeof r.createdAt === 'number' &&
    typeof r.updatedAt === 'number' &&
    typeof r.endsAt === 'number' &&
    typeof r.lastMessageAt === 'number'
  )
}

export class RoomStore {
  private readonly file: string
  private readonly now: () => number
  private readonly max: number
  private byDevice = new Map<string, StoredRoom>()
  private byId = new Map<string, StoredRoom>()
  /** username → device ids of the rooms it is in (as the account or a guest): the cross-account read. */
  private byUser = new Map<string, ReadonlySet<string>>()

  constructor(base: string, now: () => number = Date.now, max = ROOMS_MAX) {
    mkdirSync(base, { recursive: true })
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
    for (const room of held.rooms.filter(isStored)) {
      if (!this.expired(room, at)) this.index(room)
    }
  }

  private save(): void {
    const body: Persisted = { version: 1, rooms: [...this.byDevice.values()] }
    writeAtomically(this.file, JSON.stringify(body))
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
  }

  private unindex(room: StoredRoom): void {
    this.byDevice.delete(room.deviceId)
    this.byId.delete(room.id)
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

  /** An open room's owner, guests or workspace, changed. Ended rooms change no more: null. */
  change(deviceId: string, patch: Partial<Pick<StoredRoom, 'owner' | 'guests' | 'workspace'>>): StoredRoom | null {
    const room = this.byDevice.get(deviceId)
    if (room === undefined || room.state !== 'open') return null
    const next: StoredRoom = { ...room, ...patch, updatedAt: this.now() }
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

  /**
   * An account is gone: it leaves every room it is a guest of, ended ones
   * too (no name of a deleted account stays in anyone's list), and a room it
   * owned goes back to the sandbox's account. Answers the open rooms it left.
   */
  forgetGuest(username: string): StoredRoom[] {
    const left = this.of(username).filter((room) => room.account !== username)
    if (left.length === 0) return []
    for (const room of left) {
      const next: StoredRoom = {
        ...room,
        guests: room.guests.filter((g) => g !== username),
        owner: room.owner === username ? room.account : room.owner,
        ...(room.state === 'open' ? { updatedAt: this.now() } : {})
      }
      this.unindex(room)
      this.index(next)
    }
    this.save()
    return left.filter((room) => room.state === 'open')
  }
}
