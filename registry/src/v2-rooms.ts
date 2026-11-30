import { isSandbox, type V2Accounts, type V2Device } from './v2-accounts'
import { ROOM_MEMBERS_MAX, RoomStore, type StoredRoom } from './v2-rooms-store'
import type { RoomMember, RoomView } from '../../src/shared/rooms'

export { ROOM_ENDED_KEEP_MS, ROOM_MEMBERS_MAX, ROOMS_FILE, ROOMS_MAX, RoomStore, isRoomId, roomIdFor, type StoredRoom } from './v2-rooms-store'

/**
 * ROOMS — THE REGISTRY'S HALF (src/shared/rooms.ts is the contract).
 *
 * The room store (v2-rooms-store.ts) holds each room; the sandbox's own row
 * (V2Device.sandbox) carries what the door reads: `guests`, which the guest
 * pass, the relay and the sandbox's guest gate already admit by, and now
 * `roomId` and `roomOwner`. THE TWO ARE WRITTEN TOGETHER: a member change is
 * validated and written to the row (setSandboxGuests, the one place a guest
 * list is judged), and the room follows at once. Whenever an account's
 * devices change (watchStanding) the rooms of that account are brought into
 * step, so every path counts, the older PUT /v2/me/sandboxes/:id/guests
 * included: a list written to the row there is the room's members too.
 *
 * WHAT THE REGISTRY DOES BY ITSELF:
 *   MAKE  a sandbox gets its room when a hosted VM joins, when it files a
 *         desktop record with a workspace in it (what a share leaves), when a
 *         guest list is first written, and when its account first lists
 *         rooms. On start, every sandbox with guests and no room gets one
 *         (the migration from guest lists).
 *   END   when its device leaves the account (revoked, torn down, or its
 *         order settled), when its order ends with the VM left in place, and
 *         when its account goes.
 *   LEAVE an account that goes leaves every room it was a guest of; a room
 *         it was handed goes back to the sandbox's account.
 */

/** How often a read drops the rooms whose keep ran out. */
const ROOM_SWEEP_EVERY_MS = 60 * 60 * 1000

/** What GET /v2/me/rooms lists at most (src/shared/rooms.ts · parseRoomViews). */
export const ROOMS_LISTED_MAX = 200

export type RoomRefusal =
  | { ok: false; reason: 'not_found' | 'not_owner' | 'room_ended' | 'bad_members' | 'not_member' | 'owner_must_transfer' }
  | { ok: false; reason: 'unknown_user' | 'guest_full'; usernames: string[] }

type Out<T> = ({ ok: true } & T) | RoomRefusal

export interface RoomsDeps {
  readonly accounts: V2Accounts
  /** A hosted sandbox's end, from its order; undefined when the order is not known. */
  readonly endsAtOf: (orderId: string) => number | undefined
  /** A hosted sandbox's order is over (ended or failed): its room is over, whatever its row still says. */
  readonly orderOver: (orderId: string) => boolean
  readonly log?: (message: string) => void
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** The workspace a sandbox works on, from its desktop record: the last one it filed. */
const workspaceOf = (accounts: V2Accounts, deviceId: string): string | undefined => accounts.desktopFor(deviceId)?.workspaces.at(-1)?.name

const membersOf = (room: StoredRoom): RoomMember[] => [
  { username: room.account, role: room.owner === room.account ? 'owner' : 'member' },
  ...room.guests.map((username): RoomMember => ({ username, role: username === room.owner ? 'owner' : 'member' }))
]

/** A room as both surfaces list it. */
export const roomView = (room: StoredRoom): RoomView => ({
  id: room.id,
  deviceId: room.deviceId,
  account: room.account,
  workspace: room.workspace,
  owner: room.owner,
  members: membersOf(room),
  state: room.state,
  createdAt: room.createdAt,
  endsAt: room.endsAt,
  lastMessageAt: room.lastMessageAt
})

/** Open rooms first, then the newest activity (a message, or a change to the room). */
const activity = (room: StoredRoom): number => Math.max(room.lastMessageAt, room.updatedAt)
const byActivity = (a: StoredRoom, b: StoredRoom): number =>
  (a.state === b.state ? 0 : a.state === 'open' ? -1 : 1) || activity(b) - activity(a) || b.createdAt - a.createdAt || a.id.localeCompare(b.id)

export class Rooms {
  readonly store: RoomStore
  private readonly accounts: V2Accounts
  private readonly endsAtOf: RoomsDeps['endsAtOf']
  private readonly orderOver: RoomsDeps['orderOver']
  private readonly now: () => number
  private readonly log: (message: string) => void
  /** Devices already refused a room by a full store, so the refusal is said once. */
  private readonly full = new Set<string>()
  private sweptAt = 0

  constructor(base: string, now: () => number, deps: RoomsDeps) {
    this.store = new RoomStore(base, now)
    this.accounts = deps.accounts
    this.endsAtOf = deps.endsAtOf
    this.orderOver = deps.orderOver
    this.now = now
    this.log = deps.log ?? (() => undefined)
  }

  // ── the registry by itself ─────────────────────────────────────────────

  /** On start: every sandbox with guests gets its room, and every room is brought into step with its account. */
  migrate(): void {
    const owners = new Set(this.accounts.allSandboxes().map((s) => s.username))
    for (const account of this.store.openAccounts()) owners.add(account)
    // One write for the whole migration, not one per room (v2-rooms-store.ts · batch).
    this.store.batch(() => {
      for (const username of owners) this.standing(username)
    })
  }

  /**
   * AN ACCOUNT'S DEVICES CHANGED, OR IT WENT (watchStanding). Its rooms end
   * with their devices, follow the guest lists on their rows, and a sandbox
   * with guests and no room gets one. Writes nothing when all is in step, so
   * it is cheap on the hot path (a /v2/me read touches the account).
   */
  standing(username: string): void {
    // A reconcile touches many rooms and writes once (v2-rooms-store.ts · batch); nested ones join the same batch.
    this.store.batch(() => this.reconcile(username))
  }

  private reconcile(username: string): void {
    const account = this.accounts.get(username)
    if (account === null) {
      this.gone(username)
      return
    }
    for (const room of this.store.of(username)) {
      if (room.account !== username) continue
      const device = account.devices.find((d) => d.id === room.deviceId)
      // An ended room's row says so, including one an earlier process ended and this one is reading back.
      if (room.state === 'ended') {
        if (device !== undefined) this.accounts.setRoomMark(username, room.deviceId, { id: room.id, owner: room.owner, state: 'ended' })
        continue
      }
      const orderId = device?.sandbox?.hostedBy?.orderId
      // A VM is over when its row is gone, REVOKED (v2-accounts.ts · removeHostedSandbox ends the last one in place),
      // or its order ended: a restart must not bring such a room back open.
      if (
        device === undefined ||
        !isSandbox(device) ||
        (account.revoked ?? []).some((r) => r.id === room.deviceId) ||
        (orderId !== undefined && this.orderOver(orderId))
      ) {
        this.endWith(room.deviceId)
      } else {
        this.adopt(room, device)
      }
    }
    for (const device of account.devices) {
      if (isSandbox(device) && (device.sandbox?.guests?.length ?? 0) > 0 && this.store.forDevice(device.id) === null) this.open(username, device.id, device.sandbox?.at)
    }
  }

  /**
   * THE ROOM IS OVER: ended for the record, and its row's guest list emptied,
   * so nobody is let in through it any more. A device that left the account
   * has no row to empty.
   */
  private endWith(deviceId: string): void {
    const room = this.store.forDevice(deviceId)
    if (room === null || room.state !== 'open') return
    this.store.end(deviceId)
    this.accounts.setRoomMark(room.account, deviceId, { id: room.id, owner: room.owner, state: 'ended' })
    if ((this.accounts.get(room.account)?.devices.find((d) => d.id === deviceId)?.sandbox?.guests?.length ?? 0) > 0) {
      this.accounts.setSandboxGuests(room.account, deviceId, [])
    }
  }

  /**
   * THE ACCOUNT WENT. Rooms on its own sandboxes are FORGOTTEN, not kept ended:
   * their record names the account, and a deleted name stays in no file (its
   * devices went with it anyway). In every other room it leaves the members,
   * and a room it was handed goes back to the sandbox's account, still open.
   * Written at once: a delete is durable when it answers.
   */
  private gone(username: string): void {
    this.store.forgetAccount(username)
    for (const left of this.store.forgetGuest(username)) {
      // Its name leaves the row too (the store dropped it already): the next reconcile must not adopt it back.
      const kept = (this.accounts.get(left.account)?.devices.find((d) => d.id === left.deviceId)?.sandbox?.guests ?? []).filter((g) => g !== username)
      this.accounts.setSandboxGuests(left.account, left.deviceId, kept)
      const fresh = this.store.forDevice(left.deviceId)
      if (fresh !== null) this.accounts.setRoomMark(fresh.account, fresh.deviceId, { id: fresh.id, owner: fresh.owner, state: fresh.state })
    }
    this.store.flush()
  }

  /** The registry is shutting down: what the store holds is written, and its timer cleared. */
  close(): void {
    this.store.close()
  }

  /**
   * The row is what the door admits by, so its list is the room's members: a
   * list written by the older guest route, or one a crash left between the two
   * writes, is adopted. The owner stays only while still a member.
   */
  private adopt(room: StoredRoom, device: V2Device): void {
    const guests = device.sandbox?.guests ?? []
    const owner = room.owner === room.account || guests.includes(room.owner) ? room.owner : room.account
    const current = sameList(room.guests, guests) && owner === room.owner ? room : (this.store.change(room.deviceId, { guests, owner }) ?? room)
    this.accounts.setRoomMark(room.account, room.deviceId, { id: current.id, owner: current.owner, state: 'open' })
  }

  /**
   * THE ROOM ON THIS SANDBOX, made if it has none and it is one of this
   * account's live sandboxes. Null when it is not, or the store is full of
   * open rooms.
   */
  open(username: string, deviceId: string, since?: number): StoredRoom | null {
    const held = this.store.forDevice(deviceId)
    if (held !== null) return held.account === username ? held : null
    const account = this.accounts.get(username)
    const device = account?.devices.find((d) => d.id === deviceId)
    // A VM its order ended in place keeps its row, revoked: it is no room's.
    if (!account || !device || !isSandbox(device) || (account.revoked ?? []).some((r) => r.id === deviceId)) return null
    const orderId = device.sandbox?.hostedBy?.orderId
    const workspace = workspaceOf(this.accounts, deviceId)
    const room = this.store.open({
      deviceId,
      account: username,
      guests: device.sandbox?.guests ?? [],
      endsAt: orderId === undefined ? 0 : (this.endsAtOf(orderId) ?? 0),
      ...(workspace === undefined ? {} : { workspace }),
      ...(since === undefined ? {} : { createdAt: since })
    })
    if (room === null) {
      // Said once per device: a full store is asked again on many reads, and one line is enough per file.
      if (!this.full.has(deviceId)) {
        this.full.add(deviceId)
        this.log(`rooms: no room for sandbox ${deviceId}, the store is full of open rooms`)
      }
      return null
    }
    this.full.delete(deviceId)
    this.accounts.setRoomMark(username, deviceId, { id: room.id, owner: room.owner, state: 'open' })
    return room
  }

  /** Every sandbox of this account has its room: asked when the account lists its rooms. */
  openAll(username: string): void {
    for (const device of this.accounts.get(username)?.devices ?? []) if (isSandbox(device)) this.open(username, device.id)
  }

  /**
   * A HOSTED SANDBOX'S ORDER SETTLED. Its room ends; and when the VM was the
   * account's last device it was ended in place, its row kept, so the row's
   * guest list goes too: nobody is let in through a VM that is over.
   */
  orderSettled(username: string, deviceId: string, orderId: string): void {
    // Only the VM that order made: a settle names an order, and a room is never ended by another device's.
    const mark = this.accounts.get(username)?.devices.find((d) => d.id === deviceId)?.sandbox?.hostedBy
    if (mark !== undefined && mark.orderId !== orderId) return
    this.endWith(deviceId)
  }

  /** A sandbox filed its desktop record: the room is named for the workspace it works on, and made at its first one. */
  desktopFiled(username: string, deviceId: string): void {
    const name = workspaceOf(this.accounts, deviceId)
    if (name === undefined) return
    const room = this.open(username, deviceId)
    if (room !== null && room.state === 'open' && room.workspace !== name) this.store.change(deviceId, { workspace: name })
  }

  // ── reading ────────────────────────────────────────────────────────────

  forDevice(deviceId: string): StoredRoom | null {
    return this.store.forDevice(deviceId)
  }

  /** Every room this account hosts or is a member of, open first, newest activity first. */
  viewsFor(username: string): RoomView[] {
    // Ended rooms past their keep go on a read, hourly, so a registry nobody writes to still forgets them.
    if (this.now() - this.sweptAt >= ROOM_SWEEP_EVERY_MS) {
      this.sweptAt = this.now()
      this.store.sweep()
    }
    return this.store.of(username).sort(byActivity).slice(0, ROOMS_LISTED_MAX).map(roomView)
  }

  /**
   * THE ROOM BY ID, IF THE CALLER IS IN IT, and fit for what is asked: one
   * answer (not_found) for a room that does not exist and one the caller is
   * not in, so nobody learns which rooms exist by asking.
   */
  gate(caller: string, id: string, need: 'member' | 'owner'): Out<{ room: StoredRoom }> {
    const room = this.store.byRoomId(id)
    if (room === null || (room.account !== caller && !room.guests.includes(caller))) return { ok: false, reason: 'not_found' }
    if (!this.stillOpen(room)) return { ok: false, reason: 'room_ended' }
    if (need === 'owner' && room.owner !== caller) return { ok: false, reason: 'not_owner' }
    return { ok: true, room }
  }

  /**
   * THE ROOM BY ID, WHOEVER ASKS: only for a caller who holds an invite to it
   * (v2-room-invites.ts), the one case where not being in a room is the point.
   */
  openById(id: string): Out<{ room: StoredRoom }> {
    const room = this.store.byRoomId(id)
    if (room === null) return { ok: false, reason: 'not_found' }
    return this.stillOpen(room) ? { ok: true, room } : { ok: false, reason: 'room_ended' }
  }

  /** Open, and not over in fact: its time is up, or its order is over and neither the settle nor a reconcile has caught up yet. */
  private stillOpen(room: StoredRoom): boolean {
    if (room.state !== 'open') return false
    const orderId = this.accounts.get(room.account)?.devices.find((d) => d.id === room.deviceId)?.sandbox?.hostedBy?.orderId
    if ((room.endsAt > 0 && this.now() >= room.endsAt) || (orderId !== undefined && this.orderOver(orderId))) {
      this.endWith(room.deviceId)
      return false
    }
    return true
  }

  // ── what a person changes ──────────────────────────────────────────────

  /**
   * THE MEMBERS, REPLACED WHOLE, by the owner. Names are trimmed, lower-cased
   * and deduplicated; the sandbox's account is always a member and the owner
   * is kept, whatever the list says. The rest is the guest list's own rule
   * (setSandboxGuests): accounts that exist, each in a bounded number of rooms.
   */
  setMembers(caller: string, id: string, input: unknown): Out<{ room: StoredRoom }> {
    const gated = this.gate(caller, id, 'owner')
    if (!gated.ok) return gated
    const { room } = gated
    if (!Array.isArray(input) || input.some((name) => typeof name !== 'string')) return { ok: false, reason: 'bad_members' }
    const typed = [...new Set((input as string[]).map((name) => name.trim().toLowerCase()))].filter((name) => name !== '' && name !== room.account)
    const names = room.owner === room.account || typed.includes(room.owner) ? typed : [room.owner, ...typed]
    if (names.length > ROOM_MEMBERS_MAX) return { ok: false, reason: 'guest_full', usernames: [] }
    return this.writeGuests(room, names)
  }

  /** THE ROOM HANDED TO A MEMBER, by its owner. The sandbox's account may be handed it back. */
  setOwner(caller: string, id: string, input: unknown): Out<{ room: StoredRoom }> {
    const gated = this.gate(caller, id, 'owner')
    if (!gated.ok) return gated
    const { room } = gated
    const target = typeof input === 'string' ? input.trim().toLowerCase() : ''
    if (target !== room.account && !room.guests.includes(target)) return { ok: false, reason: 'not_member' }
    if (target === room.owner) return { ok: true, room }
    const handed = this.store.change(room.deviceId, { owner: target })
    if (handed === null) return { ok: false, reason: 'room_ended' }
    this.accounts.setRoomMark(handed.account, handed.deviceId, { id: handed.id, owner: handed.owner, state: handed.state })
    return { ok: true, room: handed }
  }

  /**
   * A MEMBER LEAVES. The owner may not (hand the room on first), and neither
   * may the sandbox's own account: its machines enter as machines, and it
   * leaves by ending the sandbox.
   */
  leave(caller: string, id: string): Out<Record<never, never>> {
    const gated = this.gate(caller, id, 'member')
    if (!gated.ok) return gated
    const { room } = gated
    if (caller === room.owner || caller === room.account) return { ok: false, reason: 'owner_must_transfer' }
    const out = this.writeGuests(room, room.guests.filter((g) => g !== caller))
    return out.ok ? { ok: true } : out
  }

  /**
   * THE CALLER JOINS, by an invite (v2-room-invites.ts): added to the members
   * by the same rule a list the owner writes is judged by (writeGuests), so
   * the room's bound and each person's bound hold. Nothing for a member.
   */
  join(caller: string, id: string): Out<{ room: StoredRoom }> {
    const found = this.openById(id)
    if (!found.ok) return found
    const { room } = found
    if (caller === room.account || room.guests.includes(caller)) return { ok: true, room }
    if (room.guests.length >= ROOM_MEMBERS_MAX) return { ok: false, reason: 'guest_full', usernames: [] }
    return this.writeGuests(room, [...room.guests, caller])
  }

  /** The row first (where every list is judged), then the room follows it. */
  private writeGuests(room: StoredRoom, names: readonly string[]): Out<{ room: StoredRoom }> {
    const out = this.accounts.setSandboxGuests(room.account, room.deviceId, names)
    if (!out.ok) {
      if (out.reason === 'unknown_user' || out.reason === 'guest_full') return { ok: false, reason: out.reason, usernames: out.usernames }
      if (out.reason === 'not_found') {
        // The device is gone and the room did not hear: it is over now.
        this.store.end(room.deviceId)
        return { ok: false, reason: 'room_ended' }
      }
      return { ok: false, reason: 'bad_members' }
    }
    this.standing(room.account)
    const fresh = this.store.forDevice(room.deviceId)
    return fresh === null ? { ok: false, reason: 'room_ended' } : { ok: true, room: fresh }
  }
}
