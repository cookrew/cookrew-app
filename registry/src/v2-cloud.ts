import { isSandbox, type V2Accounts, type V2Device } from './v2-accounts'
import type { V2Events } from './v2-events'
import type { DesktopPresence } from './v2-fleet'
import { Limiter } from './v2-limiter'
import { ModelPasses } from './v2-cloud-passes'
import { CloudOrders, isLiveState, type StoredOffer, type StoredOrder } from './v2-cloud-orders'
import { MODELS_PROVIDER_NAME, OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_LIFETIME_MS, type ProviderOffer } from '../../src/shared/cloud'

/**
 * COOKREW CLOUD — THE REGISTRY'S HALF, ASSEMBLED (src/shared/cloud.ts is the
 * contract). Two stores (v2-cloud-passes.ts, v2-cloud-orders.ts), the
 * providers this registry names, the limiters, and the three things the
 * registry does by itself:
 *
 *   SETTLE    an order that reached ended or failed revokes the sandbox device
 *             it made in the user's account, as DELETE /v2/me/sandboxes would.
 *   STANDING  whenever an account's devices change or it goes: a model pass
 *             whose device left is revoked; a live order whose sandbox left, or
 *             whose user went, is ending; one whose provider machine left
 *             failed. Told by V2Accounts.watchStanding, so every path counts.
 *   CLOCK     sweep(): lifetimes, the five-minute fallback, expired passes. On
 *             an interval the server starts (start), and on every cloud read.
 *
 * A PROVIDER is a proved machine (machine === true, never a sandbox) of an
 * account named at boot (--providers; OFFICIAL_PROVIDER_ACCOUNT by default).
 * What it is told of a user is the order: the username, the order and the
 * sandbox's device id. Its own `by` on that device names a device of another
 * account, which every rule that reads `sandbox.by` looks up in the
 * sandbox's own account and so never finds (v2-canvas-relay.ts · hostOf).
 */

export interface CloudOptions {
  /** Accounts whose proved machines may offer. Default: the official one alone. */
  readonly providers?: readonly string[]
  readonly ordersPerHour?: number
  readonly providerPerHour?: number
  readonly modelPassesPerHour?: number
  /** The clock's interval; 0 starts none (a suite that sweeps by hand). */
  readonly sweepEveryMs?: number
}

export const CLOUD_SWEEP_EVERY_MS = 30_000
const HOUR_MS = 60 * 60 * 1000
/** The sentence an order fails with when its provider machine is gone. */
const PROVIDER_GONE = 'The provider stopped hosting this sandbox.'

export interface CloudFeature {
  readonly providers: ReadonlySet<string>
  readonly passes: ModelPasses
  readonly orders: CloudOrders
  readonly limits: { readonly orders: Limiter; readonly provider: Limiter; readonly passes: Limiter }
  /** One turn of the clock. Never throws: an interval must not be what ends the process. */
  sweep(): void
  /** An account's devices changed, or it went. */
  standing(username: string): void
  /** The account is being deleted: its passes go, its live orders end, its finished ones are forgotten. */
  forget(username: string): void
  /** The interval, started by the server; answers the way to stop it. */
  start(): () => void
}

export interface CloudDeps {
  readonly accounts: V2Accounts
  readonly events: V2Events
  readonly now: () => number
  readonly options?: CloudOptions
  readonly log?: (message: string) => void
}

export function createCloud(base: string, deps: CloudDeps): CloudFeature {
  const { accounts, events, now, options = {} } = deps
  const log = deps.log ?? (() => undefined)
  const settle = (order: StoredOrder): void => {
    if (order.deviceId === null) return
    const out = accounts.removeHostedSandbox(order.user, order.deviceId, order.id)
    // §06: every device is told when one leaves, as a host's teardown tells them.
    if (out.ok) events.append(order.user, { kind: 'revoked', device: out.name })
  }
  const passes = new ModelPasses(base, now)
  const orders = new CloudOrders(base, now, { settled: settle })
  const everyMs = options.sweepEveryMs ?? CLOUD_SWEEP_EVERY_MS

  const sweep = (): void => {
    try {
      orders.sweep()
      passes.sweep()
    } catch (error) {
      log(`cloud sweep failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const standing = (username: string): void => {
    const account = accounts.get(username)
    const holds = (id: string): boolean => account?.devices.some((d) => d.id === id) ?? false
    passes.revokeWhere((p) => p.username === username && !holds(p.deviceId))
    for (const order of orders.ofUser(username)) {
      if (!isLiveState(order.state) || order.state === 'ending') continue
      if (account === null || (order.deviceId !== null && !holds(order.deviceId))) orders.move(order.id, 'ending', 'registry')
    }
    for (const order of orders.hostedBy(username)) {
      if (isLiveState(order.state) && !holds(order.provider.deviceId)) orders.move(order.id, 'failed', 'registry', PROVIDER_GONE)
    }
  }

  return {
    providers: new Set(options.providers ?? [OFFICIAL_PROVIDER_ACCOUNT]),
    passes,
    orders,
    limits: {
      orders: new Limiter(options.ordersPerHour ?? 10, HOUR_MS, now),
      provider: new Limiter(options.providerPerHour ?? 600, HOUR_MS, now),
      passes: new Limiter(options.modelPassesPerHour ?? 10, HOUR_MS, now)
    },
    sweep,
    standing,
    forget: (username) => {
      passes.revokeWhere((p) => p.username === username)
      for (const order of orders.ofUser(username)) {
        if (isLiveState(order.state) && order.state !== 'ending') orders.move(order.id, 'ending', 'registry')
      }
      orders.forgetUser(username)
    },
    start: () => {
      if (everyMs <= 0) return () => orders.stop()
      const timer = setInterval(sweep, everyMs)
      // The clock must not be the reason the process stays alive.
      timer.unref()
      return () => {
        clearInterval(timer)
        orders.stop()
      }
    }
  }
}

/** A proved machine of a provider account: the only device the provider routes answer. */
export const isProviderDevice = (cloud: Pick<CloudFeature, 'providers'>, username: string, device: V2Device): boolean =>
  cloud.providers.has(username) && device.kind === 'desktop' && device.machine === true && !isSandbox(device)

type Presence = (username: string) => ReadonlyMap<string, DesktopPresence>

/** One stored offer as GET /v2/providers lists it, or null when its machine is no longer a provider's. */
export function offerView(cloud: CloudFeature, accounts: V2Accounts, offer: StoredOffer, presence?: Presence): ProviderOffer | null {
  const device = accounts.get(offer.account)?.devices.find((d) => d.id === offer.deviceId)
  if (device === undefined || !isProviderDevice(cloud, offer.account, device)) return null
  const official = offer.account === OFFICIAL_PROVIDER_ACCOUNT
  return {
    account: offer.account,
    deviceId: offer.deviceId,
    name: official ? MODELS_PROVIDER_NAME : device.name,
    official,
    online: presence?.(offer.account).get(offer.deviceId)?.online === true,
    sandboxes:
      offer.sandboxes === null
        ? null
        : { capacity: offer.sandboxes.capacity, free: cloud.orders.freeOf(offer.deviceId), lifetimeMs: offer.sandboxes.lifetimeMs },
    models: offer.models === null ? null : { origin: offer.models.origin, models: [...offer.models.models] }
  }
}

/** Every offer that offers something, from a machine that is still a provider's. */
export function offersOf(cloud: CloudFeature, accounts: V2Accounts, presence?: Presence): ProviderOffer[] {
  return cloud.orders.allOffers().flatMap((offer) => {
    const view = offerView(cloud, accounts, offer, presence)
    return view === null || (view.sandboxes === null && view.models === null) ? [] : [view]
  })
}

/** Does an official provider offer models? The model pass routes answer 503 not_offered when not. */
export const modelsOffered = (cloud: CloudFeature, accounts: V2Accounts): boolean =>
  offersOf(cloud, accounts).some((offer) => offer.official && offer.models !== null)

/** Capacity per machine, and model names per offer: what one PUT may say. */
const CAPACITY_MAX = 64
const MODELS_MAX = 64

/** The body of PUT /v2/provider/offer, or null when any part of it is not an offer. */
export function readOffer(body: Record<string, unknown>, account: string, deviceId: string): StoredOffer | null {
  if (!('sandboxes' in body) || !('models' in body)) return null
  const sandboxes = readSandboxes(body.sandboxes)
  const models = readModels(body.models)
  if (sandboxes === undefined || models === undefined) return null
  return { account, deviceId, sandboxes, models }
}

function readSandboxes(raw: unknown): StoredOffer['sandboxes'] | undefined {
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { capacity, lifetimeMs } = raw as Record<string, unknown>
  if (!Number.isInteger(capacity) || (capacity as number) < 0 || (capacity as number) > CAPACITY_MAX) return undefined
  if (!Number.isInteger(lifetimeMs) || (lifetimeMs as number) < 60_000 || (lifetimeMs as number) > SANDBOX_LIFETIME_MS) return undefined
  return { capacity: capacity as number, lifetimeMs: lifetimeMs as number }
}

function readModels(raw: unknown): StoredOffer['models'] | undefined {
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { origin, models } = raw as Record<string, unknown>
  if (typeof origin !== 'string' || origin.length > 256 || !isHttpsOrigin(origin)) return undefined
  if (!Array.isArray(models) || models.length > MODELS_MAX) return undefined
  if (!models.every((m) => typeof m === 'string' && m.length > 0 && m.length <= 128 && !/[\u0000-\u001f\u007f]/.test(m))) return undefined
  return { origin, models: [...new Set(models as string[])] }
}

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}
