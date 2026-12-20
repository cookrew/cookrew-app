import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { SANDBOX_SETUP_FOR_MS, USER_SANDBOXES_AT_ONCE, type OrderState, type SandboxOrder } from '../../src/shared/cloud'
import type { BootTook } from '../../src/shared/sandbox'
import { writeAtomically } from './v2-cloud-file'

/**
 * COOKREW CLOUD — PROVIDER OFFERS AND SANDBOX ORDERS, ON DISK.
 *
 * An OFFER is what one provider machine says it has (PUT /v2/provider/offer).
 * An ORDER is one user's sandbox from one such machine, moved through the
 * contract's states (src/shared/cloud.ts · ORDER_STATES) by three hands:
 *
 *   provider  queued→starting, joined→ready, any live→failed, ending→ended
 *   user      any live but ending → ending (DELETE /v2/me/cloud-sandboxes/:id)
 *   registry  starting→joined (the hosted code redeemed), → ending (past endsAt,
 *             its device gone, its user gone), ending→ended (ENDING_GRACE_MS
 *             with no word), → failed (its provider machine gone)
 *
 * Every order that reaches ended or failed with a device is SETTLED: its
 * device revoked (v2-cloud.ts). CRASH-SAFE, in three writes: a pending
 * revocation is put on disk first, then the device is revoked, then the order
 * is written ended or failed and the record cleared. A process that dies in
 * between leaves the record, and the next start (and every sweep) finishes it:
 * revokes the device again (harmless if gone) and writes the order's end.
 *
 * A QUEUE IS NOT A WAITING ROOM: an order no provider took within
 * QUEUED_WAIT_MS fails, and queued orders count against capacity like any
 * live one, so no provider has more waiting than it has room for.
 *
 * BOUNDED: ended and failed orders go ENDED_KEEP_MS after their last move, and
 * the file holds at most ORDERS_MAX — the oldest finished ones make room; a
 * store whose every order is live takes no new one. A torn file stops the
 * process rather than forgetting which VMs are running for whom.
 *
 * THE FEED LONG-POLLS (listen): a provider machine waits up to 25 s for any
 * of its orders to change, at most POLLERS_PER_DEVICE at once; a further one
 * answers the oldest now, so a provider that lost a connection never shuts
 * itself out.
 */

export const CLOUD_ORDERS_FILE = 'cloud-sandboxes.json'
export const ORDERS_MAX = 10_000
export const ENDED_KEEP_MS = 7 * 24 * 60 * 60 * 1000
export const ENDING_GRACE_MS = 5 * 60 * 1000
/** How long an order may wait for a provider to take it. */
export const QUEUED_WAIT_MS = 10 * 60 * 1000
/** What an order that waited too long says. */
export const NO_SLOT = 'No sandbox slot came free; try again later.'
export const POLLERS_PER_DEVICE = 4
/** GET /v2/me/cloud-sandboxes answers at most this many, newest first. */
export const ORDERS_LISTED_MAX = 20

export const LIVE_STATES: readonly OrderState[] = ['queued', 'starting', 'joined', 'ready', 'ending']
export const isLiveState = (state: OrderState): boolean => LIVE_STATES.includes(state)

export interface StoredOffer {
  readonly account: string
  readonly deviceId: string
  readonly sandboxes: { readonly capacity: number; readonly lifetimeMs: number } | null
  readonly models: { readonly origin: string; readonly models: readonly string[] } | null
}

export interface StoredOrder extends SandboxOrder {
  readonly updatedAt: number
  /** When it became ending: the fallback counts from here. */
  readonly endingAt?: number
  /** When its join code was minted: one per order. */
  readonly codeAt?: number
  /**
   * WHEN IT MOVED, kept for good (2026-12-20): updatedAt is overwritten by every
   * later move, so an ended order no longer said how long it took to open. Taken
   * (starting), joined, ready; and the boot's own step times, as its provider sent
   * them with ready (shared/sandbox.ts · BootTook). Counted by
   * scripts/sandbox-open-times.mjs; no reader of an order sees them.
   */
  readonly startedAt?: number
  readonly joinedAt?: number
  readonly readyAt?: number
  readonly boot?: BootTook
}

/** A taken order its provider never said ready or failed: failed by the registry this long after it was taken. */
export const SETUP_LATE_MS = SANDBOX_SETUP_FOR_MS + 30_000
/** What it says. */
export const SETUP_LATE = 'The sandbox did not finish setting up in time; try again.'

export type OrderActor = 'provider' | 'user' | 'registry'

/** The moves each hand may make, as the contract lists them. */
export function mayMove(from: OrderState, to: OrderState, actor: OrderActor): boolean {
  if (to === 'failed') return actor !== 'user' && isLiveState(from)
  if (actor === 'provider') return (from === 'queued' && to === 'starting') || (from === 'joined' && to === 'ready') || (from === 'ending' && to === 'ended')
  if (to === 'ending') return isLiveState(from) && from !== 'ending'
  if (actor === 'user') return false
  return (from === 'starting' && to === 'joined') || (from === 'ending' && to === 'ended')
}

/** An order as both parties read it: the contract's shape, nothing the registry keeps beside it. */
export const orderView = (order: StoredOrder): SandboxOrder => ({
  id: order.id,
  user: order.user,
  provider: { account: order.provider.account, deviceId: order.provider.deviceId },
  name: order.name,
  firstTask: order.firstTask,
  state: order.state,
  deviceId: order.deviceId,
  error: order.error,
  createdAt: order.createdAt,
  endsAt: order.endsAt
})

export interface OrderInput {
  readonly user: string
  readonly provider: { readonly account: string; readonly deviceId: string }
  /** Already cleaned by the route; null takes "Sandbox <n>". */
  readonly name: string | null
  readonly firstTask: string | null
}

type Out<R extends string> = { ok: true; order: StoredOrder } | { ok: false; reason: R }

/** A device an ended or failed order still owes a revocation: on disk before the order's end is. */
export interface PendingRevocation {
  readonly orderId: string
  readonly user: string
  readonly deviceId: string
  readonly to: 'ended' | 'failed'
  readonly error: string | null
  readonly at: number
}

/** What settling needs: the order, whose account, which device. */
export interface SettleTarget {
  readonly id: string
  readonly user: string
  readonly deviceId: string
}

interface Persisted {
  version: 1
  offers: StoredOffer[]
  orders: StoredOrder[]
  /** Optional because files are older than it. */
  pending?: PendingRevocation[]
}

export interface CloudOrdersOptions {
  readonly max?: number
  /** Revokes the device an ended or failed order made. A throw leaves the pending record for a retry. */
  readonly settled?: (target: SettleTarget) => void
  readonly log?: (message: string) => void
}

export class CloudOrders {
  private readonly file: string
  private readonly now: () => number
  private readonly max: number
  private readonly settled: (target: SettleTarget) => void
  private readonly log: (message: string) => void
  private offers: readonly StoredOffer[] = []
  private orders: readonly StoredOrder[] = []
  private pending: readonly PendingRevocation[] = []
  private readonly waiters = new Map<string, readonly ((wake: boolean) => void)[]>()

  constructor(base: string, now: () => number = Date.now, options: CloudOrdersOptions = {}) {
    mkdirSync(base, { recursive: true })
    this.file = path.join(base, CLOUD_ORDERS_FILE)
    this.now = now
    this.max = options.max ?? ORDERS_MAX
    this.settled = options.settled ?? (() => undefined)
    this.log = options.log ?? (() => undefined)
    if (existsSync(this.file)) this.load()
  }

  private load(): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new Error(`refusing to start: ${this.file} is not JSON (${error instanceof Error ? error.message : String(error)}). Restore it from a backup.`)
    }
    const held = parsed as Partial<Persisted> | null
    if (typeof held !== 'object' || held === null || !Array.isArray(held.offers) || !Array.isArray(held.orders)) {
      throw new Error(`refusing to start: ${this.file} is not a sandbox order file. Restore it from a backup.`)
    }
    this.offers = held.offers
    this.orders = held.orders
    this.pending = Array.isArray(held.pending) ? held.pending : []
  }

  private save(): void {
    const body: Persisted = { version: 1, offers: [...this.offers], orders: [...this.orders], ...(this.pending.length === 0 ? {} : { pending: [...this.pending] }) }
    writeAtomically(this.file, JSON.stringify(body))
  }

  // ── offers ─────────────────────────────────────────────────────────────

  offer(deviceId: string): StoredOffer | null {
    return this.offers.find((o) => o.deviceId === deviceId) ?? null
  }

  allOffers(): readonly StoredOffer[] {
    return this.offers
  }

  /** One offer per provider machine, replaced whole. */
  putOffer(offer: StoredOffer): StoredOffer {
    this.offers = [...this.offers.filter((o) => o.deviceId !== offer.deviceId), offer]
    this.save()
    return offer
  }

  // ── reading orders ─────────────────────────────────────────────────────

  get(id: string): StoredOrder | null {
    return this.orders.find((o) => o.id === id) ?? null
  }

  /** A provider machine's live orders, oldest first: its feed. */
  liveOf(deviceId: string): StoredOrder[] {
    return this.orders.filter((o) => o.provider.deviceId === deviceId && isLiveState(o.state))
  }

  /** Every order one account hosts, live or not. */
  hostedBy(account: string): StoredOrder[] {
    return this.orders.filter((o) => o.provider.account === account)
  }

  /** One user's orders, newest first. */
  ofUser(username: string): StoredOrder[] {
    return this.orders.filter((o) => o.user === username).sort((a, b) => b.createdAt - a.createdAt)
  }

  /** What the machine has left: its capacity less its live orders, never below none. */
  freeOf(deviceId: string): number {
    const capacity = this.offer(deviceId)?.sandboxes?.capacity ?? 0
    return Math.max(0, capacity - this.liveOf(deviceId).length)
  }

  // ── writing orders ─────────────────────────────────────────────────────

  create(input: OrderInput): Out<'not_found' | 'limit' | 'full'> {
    const offer = this.offer(input.provider.deviceId)
    if (offer === null || offer.account !== input.provider.account || offer.sandboxes === null) return { ok: false, reason: 'not_found' }
    const mine = this.orders.filter((o) => o.user === input.user && isLiveState(o.state))
    if (mine.length >= USER_SANDBOXES_AT_ONCE) return { ok: false, reason: 'limit' }
    if (this.freeOf(offer.deviceId) <= 0) return { ok: false, reason: 'full' }
    const kept = this.withRoom()
    if (kept === null) return { ok: false, reason: 'full' }
    const at = this.now()
    const order: StoredOrder = {
      id: randomBytes(16).toString('base64url'),
      user: input.user,
      provider: { account: offer.account, deviceId: offer.deviceId },
      name: input.name ?? defaultName(mine),
      firstTask: input.firstTask,
      state: 'queued',
      deviceId: null,
      error: null,
      createdAt: at,
      endsAt: at + offer.sandboxes.lifetimeMs,
      updatedAt: at
    }
    this.orders = [...kept, order]
    this.save()
    this.changed(order.provider.deviceId)
    return { ok: true, order }
  }

  /** One move by one hand. `error` is kept only on a failure, already cleaned. */
  move(id: string, to: OrderState, actor: OrderActor, error: string | null = null, boot: BootTook | null = null): Out<'not_found' | 'bad_move'> {
    const order = this.get(id)
    if (order === null) return { ok: false, reason: 'not_found' }
    if (!mayMove(order.state, to, actor)) return { ok: false, reason: 'bad_move' }
    const at = this.now()
    return this.write({
      ...order,
      state: to,
      updatedAt: at,
      ...(to === 'starting' ? { startedAt: at } : {}),
      ...(to === 'ready' ? { readyAt: at, ...(boot ? { boot } : {}) } : {}),
      ...(to === 'ending' ? { endingAt: at } : {}),
      ...(to === 'failed' ? { error: error ?? order.error } : {})
    })
  }

  /** The hosted code was redeemed: starting → joined, naming the sandbox device. */
  attach(id: string, deviceId: string): Out<'not_found' | 'bad_move'> {
    const order = this.get(id)
    if (order === null) return { ok: false, reason: 'not_found' }
    if (order.deviceId !== null || !mayMove(order.state, 'joined', 'registry')) return { ok: false, reason: 'bad_move' }
    const at = this.now()
    return this.write({ ...order, state: 'joined', deviceId, updatedAt: at, joinedAt: at })
  }

  /** Its join code is minted: only in starting, and only once. */
  markCode(id: string): Out<'not_found' | 'bad_move' | 'already'> {
    const order = this.get(id)
    if (order === null) return { ok: false, reason: 'not_found' }
    if (order.state !== 'starting') return { ok: false, reason: 'bad_move' }
    if (order.codeAt !== undefined) return { ok: false, reason: 'already' }
    return this.write({ ...order, codeAt: this.now() })
  }

  /**
   * THE CLOCK: past endsAt a live order is ending; an ending order the provider
   * left for ENDING_GRACE_MS is ended (and settled); finished orders past their
   * week go. Asked on an interval and on every read (v2-cloud.ts).
   */
  sweep(): void {
    const at = this.now()
    for (const order of this.orders) {
      if (order.state === 'queued' && at - order.createdAt >= QUEUED_WAIT_MS) this.move(order.id, 'failed', 'registry', NO_SLOT)
      // A PROVIDER THAT NEVER SAYS (2026-12-20, order UJbDmbRE: joined at 17:34:39, its sandbox gone a
      // minute later, its provider out of calls and silent): the order sat joined for good, holding its
      // user's one sandbox and a slot. Failed here once its provider had its own deadline and a margin.
      // Its device is revoked as any failed order's; its microVM goes at the provider's next reconcile.
      if ((order.state === 'starting' || order.state === 'joined') && at - (order.startedAt ?? order.createdAt) >= SETUP_LATE_MS) {
        this.move(order.id, 'failed', 'registry', SETUP_LATE)
      }
    }
    for (const order of this.orders) {
      if (order.state !== 'ending' && isLiveState(order.state) && at >= order.endsAt) this.move(order.id, 'ending', 'registry')
    }
    for (const order of this.orders) {
      if (order.state === 'ending' && at - (order.endingAt ?? order.updatedAt) >= ENDING_GRACE_MS) this.move(order.id, 'ended', 'registry')
    }
    const kept = this.orders.filter((o) => isLiveState(o.state) || at - o.updatedAt < ENDED_KEEP_MS)
    if (kept.length !== this.orders.length) {
      this.orders = kept
      this.save()
    }
  }

  /** The account is deleted: its finished orders go now. Its live ones are ended through `move`. */
  forgetUser(username: string): void {
    const kept = this.orders.filter((o) => o.user !== username || isLiveState(o.state))
    if (kept.length === this.orders.length) return
    this.orders = kept
    this.save()
  }

  private write(order: StoredOrder): Out<never> {
    const ends = order.state === 'ended' || order.state === 'failed'
    if (ends && order.deviceId !== null) {
      // 1. The revocation is owed, on disk, before anything says the order is over.
      const record: PendingRevocation = { orderId: order.id, user: order.user, deviceId: order.deviceId, to: order.state as 'ended' | 'failed', error: order.error, at: this.now() }
      this.pending = [...this.pending.filter((p) => p.orderId !== order.id), record]
      this.save()
      // 2. The device goes. 3. The order ends, and the record with it — unless step 2 failed.
      const done = this.trySettle({ id: order.id, user: order.user, deviceId: order.deviceId })
      if (done) this.pending = this.pending.filter((p) => p.orderId !== order.id)
    }
    this.orders = this.orders.map((o) => (o.id === order.id ? order : o))
    this.save()
    this.changed(order.provider.deviceId)
    return { ok: true, order }
  }

  private trySettle(target: SettleTarget): boolean {
    try {
      this.settled(target)
      return true
    } catch (error) {
      this.log(`sandbox ${target.id}: its device was not revoked yet (${error instanceof Error ? error.message : String(error)}); retried on the next sweep`)
      return false
    }
  }

  /** Is this order's revocation still owed? Its settling is in hand: nobody else moves it meanwhile. */
  isPending(id: string): boolean {
    return this.pending.some((p) => p.orderId === id)
  }

  pendingRevocations(): readonly PendingRevocation[] {
    return this.pending
  }

  /**
   * FINISH WHAT A CRASH OR A FAILED REVOCATION LEFT: each record's device is
   * revoked (again, if it already went), the order is written as it was ending
   * up, and the record is cleared. At start and on every sweep.
   */
  retryPending(): void {
    for (const record of [...this.pending]) {
      if (!this.trySettle({ id: record.orderId, user: record.user, deviceId: record.deviceId })) continue
      const held = this.get(record.orderId)
      const ended: StoredOrder | null =
        held === null || !isLiveState(held.state)
          ? null
          : { ...held, state: record.to, updatedAt: this.now(), ...(record.to === 'failed' ? { error: record.error ?? held.error } : {}) }
      if (ended !== null) this.orders = this.orders.map((o) => (o.id === ended.id ? ended : o))
      this.pending = this.pending.filter((p) => p.orderId !== record.orderId)
      this.save()
      if (held !== null) this.changed(held.provider.deviceId)
    }
  }

  /** The orders with room for one more, the oldest finished ones dropped to make it; null when every one is live. */
  private withRoom(): readonly StoredOrder[] | null {
    if (this.orders.length < this.max) return this.orders
    const finished = this.orders.filter((o) => !isLiveState(o.state)).sort((a, b) => a.updatedAt - b.updatedAt)
    const over = this.orders.length - this.max + 1
    if (finished.length < over) return null
    const dropped = new Set(finished.slice(0, over).map((o) => o.id))
    return this.orders.filter((o) => !dropped.has(o.id))
  }

  // ── the long-poll ──────────────────────────────────────────────────────

  /**
   * Wait up to `ms` for an order of this machine to change; `wake` is called
   * once, whichever comes first. Answers the way to stop waiting without it
   * (the request went away).
   */
  listen(deviceId: string, ms: number, wake: () => void): () => void {
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (woken: boolean): void => {
      if (done) return
      done = true
      if (timer !== null) clearTimeout(timer)
      const rest = (this.waiters.get(deviceId) ?? []).filter((w) => w !== finish)
      if (rest.length === 0) this.waiters.delete(deviceId)
      else this.waiters.set(deviceId, rest)
      if (woken) wake()
    }
    const held = this.waiters.get(deviceId) ?? []
    if (held.length >= POLLERS_PER_DEVICE) held[0](true)
    this.waiters.set(deviceId, [...(this.waiters.get(deviceId) ?? []), finish])
    timer = setTimeout(() => finish(true), ms)
    timer.unref?.()
    return () => finish(false)
  }

  /** Every waiter answered now: the process is stopping. */
  stop(): void {
    for (const list of [...this.waiters.values()]) for (const finish of list) finish(true)
  }

  private changed(deviceId: string): void {
    for (const finish of this.waiters.get(deviceId) ?? []) finish(true)
  }
}

/** "Sandbox <n>", the smallest n none of the user's live orders goes by. */
function defaultName(live: readonly StoredOrder[]): string {
  const taken = new Set(live.map((o) => o.name))
  let n = 1
  while (taken.has(`Sandbox ${n}`)) n += 1
  return `Sandbox ${n}`
}
