import { isLiveState, type CloudOrders } from './v2-cloud-orders'
import type { RoomStore } from './v2-rooms-store'
import { isSandbox, type V2Account, type V2Accounts } from './v2-accounts'

/**
 * THE OPERATOR'S VIEW of who is registered, what they run and where (owner
 * 2026-12-20). Read-only, and built from the stores as they are: no copy is
 * kept, nothing is written.
 *
 * WHAT IS NEVER IN IT: an email, a key, a token, an address, a device's id or
 * name, a password hash, a recovery code. A row is a username, times, counts,
 * an app version and an order's state. The tests read the JSON for each.
 */

const DAY_MS = 24 * 60 * 60 * 1000
export const OPS_PAGE_DEFAULT = 50
export const OPS_PAGE_MAX = 200

export interface OpsSandbox {
  readonly state: string
  readonly provider: string
  readonly startedAt: number
  readonly endsAt: number
}

export interface OpsUser {
  readonly username: string
  readonly createdAt: number
  readonly devices: number
  readonly lastSeenAt: number | null
  readonly appVersion: string | null
  readonly sandbox: OpsSandbox | null
  readonly roomsOwned: number
  readonly roomsMember: number
}

export interface OpsProvider {
  readonly provider: string
  readonly live: number
  readonly capacity: number
}

export interface OpsSummary {
  readonly registered: number
  readonly seen: { readonly d1: number; readonly d7: number; readonly d30: number }
  readonly sandboxes: { readonly live: number; readonly providers: readonly OpsProvider[] }
  readonly at: number
}

export interface OpsSources {
  readonly accounts: V2Accounts
  readonly orders: CloudOrders
  readonly rooms: RoomStore
  readonly now: () => number
}

/** The newest moment any of the account's own devices (not its sandboxes) was seen. */
const lastSeenOf = (account: V2Account): number | null => {
  const seen = account.devices.filter((d) => !isSandbox(d)).map((d) => d.lastSeenAt)
  return seen.length === 0 ? null : Math.max(...seen)
}

/** The app version its most recently filed desktop runs. */
const appVersionOf = (account: V2Account): string | null =>
  [...account.desktops].sort((a, b) => b.updatedAt - a.updatedAt).find((d) => typeof d.appVersion === 'string')?.appVersion ?? null

function sandboxOf(orders: CloudOrders, username: string): OpsSandbox | null {
  const live = orders.ofUser(username).find((o) => isLiveState(o.state))
  return live === undefined ? null : { state: live.state, provider: live.provider.account, startedAt: live.createdAt, endsAt: live.endsAt }
}

function roomsOf(rooms: RoomStore, username: string): { owned: number; member: number } {
  const open = rooms.of(username).filter((r) => r.state === 'open')
  return { owned: open.filter((r) => r.owner === username).length, member: open.filter((r) => r.owner !== username).length }
}

export function opsUser(sources: OpsSources, account: V2Account): OpsUser {
  const rooms = roomsOf(sources.rooms, account.username)
  return {
    username: account.username,
    createdAt: account.claimedAt,
    devices: account.devices.filter((d) => !isSandbox(d)).length,
    lastSeenAt: lastSeenOf(account),
    appVersion: appVersionOf(account),
    sandbox: sandboxOf(sources.orders, account.username),
    roomsOwned: rooms.owned,
    roomsMember: rooms.member
  }
}

export interface OpsPage {
  readonly users: readonly OpsUser[]
  readonly total: number
  readonly page: number
  readonly limit: number
}

/** A page of users, newest sign-up first. `page` from 1; out of range reads as an empty page. */
export function opsUsers(sources: OpsSources, page: number, limit: number): OpsPage {
  const all = [...sources.accounts.everyAccount()].sort((a, b) => b.claimedAt - a.claimedAt)
  const start = (page - 1) * limit
  return { users: all.slice(start, start + limit).map((a) => opsUser(sources, a)), total: all.length, page, limit }
}

export function opsSummary(sources: OpsSources): OpsSummary {
  const at = sources.now()
  const accounts = sources.accounts.everyAccount()
  const seenWithin = (days: number): number => accounts.filter((a) => (lastSeenOf(a) ?? 0) >= at - days * DAY_MS).length
  const providers = sources.orders
    .allOffers()
    .filter((offer) => offer.sandboxes !== null)
    .map((offer) => ({ provider: offer.account, live: sources.orders.liveOf(offer.deviceId).length, capacity: offer.sandboxes?.capacity ?? 0 }))
  return {
    registered: accounts.length,
    seen: { d1: seenWithin(1), d7: seenWithin(7), d30: seenWithin(30) },
    sandboxes: { live: providers.reduce((sum, p) => sum + p.live, 0), providers },
    at
  }
}

/** `?page=` and `?limit=` as whole numbers in range, else the defaults. */
export function readPaging(params: URLSearchParams): { page: number; limit: number } {
  const whole = (value: string | null, fallback: number, max: number): number => {
    const n = Number(value)
    return value !== null && Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback
  }
  return { page: whole(params.get('page'), 1, 1_000_000), limit: whole(params.get('limit'), OPS_PAGE_DEFAULT, OPS_PAGE_MAX) }
}
