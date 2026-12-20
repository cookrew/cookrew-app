import { MODELS_ORIGIN, OFFICIAL_MODELS, parseSandboxOrder, SANDBOX_CAPACITY, SANDBOX_LIFETIME_MS, SANDBOX_SETUP_FOR_MS, shownSentence, type OrderState, type SandboxOrder } from '../../shared/cloud'
import type { BootTook } from '../../shared/sandbox'
import type { OrderTags, OrderVm, SandboxOrderVms } from '../sandbox-host/host'
import type { JoinCodeSource, LaunchPhase } from '../sandbox-host/vm-boot'
import type { OrderLedger } from './order-ledger'
import { saidNo, unreachedWords, type RegistryCall } from './registry-call'

/**
 * PROVIDER HOST MODE: THE OFFICIAL SERVER TAKES COOKREW CLOUD ORDERS
 * (shared/cloud.ts · registry routes, PROVIDER). Only where this machine's
 * account is the official provider, it is a proved machine and it makes
 * sandboxes (index.ts decides `eligible`); the registry checks the same and
 * answers 403 `not_provider` to anything else.
 *
 *   offer    PUT /v2/provider/offer at start and every 10 minutes
 *   round    GET /v2/provider/orders (long-polled), then for each live order:
 *            queued   → starting, a microVM booted with the order's own join
 *                       code (minted for the ORDERING user's account), only
 *                       while the host has room
 *            starting/joined → its state.json watched: ready → ready (once
 *                       the registry saw it join), failed → failed with its
 *                       words, too slow → failed
 *            ready    → past its end: killed; its microVM gone: failed
 *            ending   → killed, then ended
 *            and every order microVM with no live order is killed (reconcile:
 *            the feed is the truth, so a restart that lost the ledger loses nothing)
 *
 * Capacity and the per-user rules are the registry's; the host still refuses
 * past SANDBOX_CAPACITY (host.ts · orders.launch shares the own sandboxes' cap).
 *
 * REVIEWED (security review H1, M6, M8). Every order microVM is tagged with
 * the registry's origin, this provider device and its order (the ledger keeps
 * the same), and only a microVM whose tags match is ever read or killed; an
 * order of another provider device is never touched. A feed that cannot be read
 * in full (a row that does not parse, more than FEED_MAX_ORDERS, past
 * FEED_MAX_BYTES or its deadline) aborts the round: nothing is killed on it.
 * Each launch's phase is kept as it is reached; after a restart, an order whose
 * launch stopped short of `booted` has its microVM (found by its tags, if it
 * was made at all) killed and is failed. Its join code, if one was minted, is
 * never used again and expires on its own at the registry (10 minutes).
 */

export const OFFER_EVERY_MS = 10 * 60_000
/** How long a taken order may take to say ready before it fails: the median-based deadline (shared/cloud.ts, with its data). */
export const SETUP_FOR_MS = SANDBOX_SETUP_FOR_MS
/** A microVM lives a little past its order's end, so ending can kill it rather than E2B. */
const END_GRACE_MS = 10 * 60_000
const WAIT_IDLE_S = 25
/** An order on its way to ready: the sandbox's own ready is looked for about every second, not every 6 s. */
const WAIT_WATCHING_S = 1
const ROUND_GAP_WATCHING_MS = 250
/**
 * THE FAST PACE IS FOR A BOOT, WHICH TAKES SECONDS (2026-12-20). The registry gives a provider
 * device 600 calls an hour. A sandbox that crashed as it started was watched at the fast pace
 * for 14 minutes (48 calls a minute), the hour's calls were spent, and the provider took no
 * order from anyone until the hour turned. Past its first minute an order is watched slowly:
 * 10 calls a minute. With SETUP_FOR_MS at 50 s an order fails inside its fast minute: one that
 * never gets ready costs about 40 calls.
 */
export const WATCH_FAST_FOR_MS = 60_000
/** A starting sandbox that answers nothing for this long has crashed: it is failed then, not watched to the end of SETUP_FOR_MS. */
export const SILENT_FOR_MS = 45_000
const WAIT_WATCHING_SLOW_S = 5
const ROUND_GAP_SLOW_MS = 1_000
const NOT_ELIGIBLE_MS = 60_000
const BACKOFF_FIRST_MS = 5_000
const BACKOFF_MOST_MS = 60_000
/** The order feed, read in full or not at all. */
export const FEED_MAX_BYTES = 1024 * 1024
export const FEED_MAX_ORDERS = 100
/** A long-poll's deadline: its wait, and this. */
const FEED_SLACK_MS = 10_000

export const PROVIDER_WORDS = {
  restarted: 'The server restarted while your sandbox was starting; order again.',
  slow: 'The sandbox did not finish setting up in time.',
  silent: 'The sandbox stopped answering as it started; order again.',
  stopped: 'The sandbox stopped on the server.',
  bootFailed: 'The sandbox could not finish setting up.',
  noCode: 'The registry gave no join code for this order.'
} as const

export interface ProviderHostDeps {
  readonly registry: RegistryCall
  /** Opted in, official registry and account, proved machine, sandbox-capable, no sandbox itself (provider-eligible.ts). */
  eligible(): boolean | Promise<boolean>
  readonly vms: SandboxOrderVms
  readonly ledger: OrderLedger
  /** The account this host runs under: the boot file's `cloud.account`. */
  account(): string
  /** The registry's origin: an order microVM's `registry` tag. */
  origin(): string
  /** This provider device; null when signed out (then nothing is read or killed). */
  device(): string | null
  now(): number
  sleep(ms: number): Promise<void>
}

export interface ProviderHost {
  offer(): Promise<'offered' | 'refused' | 'failed'>
  round(): Promise<'ok' | 'refused' | 'failed'>
  start(): void
  stop(): void
}

export function createProviderHost(deps: ProviderHostDeps): ProviderHost {
  let watching: 'no' | 'fast' | 'slow' = 'no'
  /** When each starting order's sandbox was first found not answering, by this process; gone at its next answer. */
  const silentSince = new Map<string, number>()

  /** A move; a ready one carries the boot's step times (state.json `took`), kept by the registry for counting. */
  const post = (id: string, state: 'starting' | 'ready' | 'failed' | 'ended', error?: string, boot?: BootTook): Promise<boolean> =>
    deps
      .registry(`/v2/provider/orders/${encodeURIComponent(id)}/state`, {
        method: 'POST',
        body: { state, ...(error ? { error: shownSentence(error) ?? PROVIDER_WORDS.bootFailed } : {}), ...(boot ? { boot } : {}) }
      })
      .then((sent) => sent.ok && sent.status === 200, () => false)

  /** The order's own join code: the registry mints it once, in state starting, for the ordering user. */
  const joinCodeFor = (id: string): JoinCodeSource => async () => {
    const sent = await deps.registry(`/v2/provider/orders/${encodeURIComponent(id)}/join-code`, { method: 'POST', body: {} })
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    const code = typeof sent.body === 'object' && sent.body !== null ? (sent.body as { code?: unknown }).code : undefined
    if (sent.status !== 201) return { ok: false, why: saidNo(sent.status, sent.body) }
    return typeof code === 'string' && code !== '' ? { ok: true, code } : { ok: false, why: PROVIDER_WORDS.noCode }
  }

  const offer = async (): Promise<'offered' | 'refused' | 'failed'> => {
    const capacity = await deps.vms.capacity().catch(() => SANDBOX_CAPACITY)
    const body = { sandboxes: { capacity, lifetimeMs: SANDBOX_LIFETIME_MS }, models: { origin: MODELS_ORIGIN, models: OFFICIAL_MODELS } }
    const sent = await deps.registry('/v2/provider/offer', { method: 'PUT', body }).catch(() => null)
    if (sent === null || !sent.ok) return 'failed'
    if (sent.status === 403) return 'refused'
    return sent.status === 200 ? 'offered' : 'failed'
  }

  const tagsOf = (orderId: string, provider: string): OrderTags => ({ registry: deps.origin(), provider, orderId })
  /** Made by this host, for this registry: the only microVMs ever read or killed here. */
  const mine = (vm: OrderVm, provider: string): boolean => vm.registry === deps.origin() && vm.provider === provider

  /** The microVM an order runs in, if it still runs: the ledger's, else the one whose tags name the order. */
  const vmOf = (order: SandboxOrder, listed: readonly OrderVm[], provider: string): string | null => {
    const kept = deps.ledger.get(order.id)?.sandboxId
    const running = listed.filter((vm) => vm.orderId === order.id && mine(vm, provider))
    return running.find((vm) => vm.sandboxId === kept)?.sandboxId ?? running[0]?.sandboxId ?? null
  }

  /** The order's record, the microVM and device it came to brought up to date (found again after a restart: booted, as far as can be known). */
  const note = (order: SandboxOrder, sandboxId: string | null, provider: string): number => {
    const held = deps.ledger.get(order.id)
    const at = held?.at ?? deps.now()
    const next = { sandboxId: sandboxId ?? held?.sandboxId ?? null, deviceId: order.deviceId ?? held?.deviceId ?? null, at, registry: deps.origin(), provider, phase: held?.phase ?? ('booted' as const) }
    if (held === null || held.sandboxId !== next.sandboxId || held.deviceId !== next.deviceId) deps.ledger.put(order.id, next)
    return at
  }

  const kill = (order: SandboxOrder, sandboxId: string, provider: string): Promise<boolean> => deps.vms.kill(sandboxId, tagsOf(order.id, provider))

  const fail = async (order: SandboxOrder, sandboxId: string | null, why: string, provider: string): Promise<void> => {
    if (sandboxId !== null) await kill(order, sandboxId, provider)
    silentSince.delete(order.id)
    if (await post(order.id, 'failed', why)) deps.ledger.forget(order.id)
  }

  const take = async (order: SandboxOrder, provider: string): Promise<boolean> => {
    const left = await deps.vms.capacityLeft()
    if (left === null || left < 1) return false
    if (!(await post(order.id, 'starting'))) return false
    const at = deps.now()
    // Every phase on disk as it is reached: a restart finds where it stopped.
    const onPhase = (phase: LaunchPhase, sandboxId: string | null): void =>
      deps.ledger.put(order.id, { sandboxId, deviceId: null, at, registry: deps.origin(), provider, phase })
    // The order's time left plus a grace, but never past SANDBOX_LIFETIME_MS in all: E2B refuses a timeout over
    // 24 hours outright (found end to end 2026-11-29), and the registry ends the order at endsAt anyway.
    const timeoutMs = Math.min(Math.max(order.endsAt - deps.now(), 60_000) + END_GRACE_MS, SANDBOX_LIFETIME_MS)
    const made = await deps.vms.launch({ orderId: order.id, user: order.user, name: order.name, firstTask: order.firstTask, account: deps.account(), registry: deps.origin(), timeoutMs }, joinCodeFor(order.id), onPhase)
    if (!made.ok) await fail(order, null, made.why, provider)
    return true
  }

  const watch = async (order: SandboxOrder, sandboxId: string | null, provider: string): Promise<void> => {
    // Its launch stopped short of booted (this process launches to the end in one round): a restart cut it off.
    const held = deps.ledger.get(order.id)
    if (sandboxId === null || (held !== null && held.phase !== 'booted')) return fail(order, sandboxId, PROVIDER_WORDS.restarted, provider)
    const since = note(order, sandboxId, provider)
    const state = await deps.vms.state(sandboxId)
    if (state !== 'no-answer') silentSince.delete(order.id)
    else if (!silentSince.has(order.id)) silentSince.set(order.id, deps.now())
    else if (deps.now() - (silentSince.get(order.id) ?? deps.now()) > SILENT_FOR_MS) return fail(order, sandboxId, PROVIDER_WORDS.silent, provider)
    if (state !== null && state !== 'no-answer' && state.step === 'failed') return fail(order, sandboxId, state.error ?? PROVIDER_WORDS.bootFailed, provider)
    // Ready only once the registry saw the join: joined → ready is the one move it allows.
    if (state !== null && state !== 'no-answer' && state.step === 'ready' && order.state === 'joined') {
      await post(order.id, 'ready', undefined, state.took)
      return
    }
    if (deps.now() - since > SETUP_FOR_MS) await fail(order, sandboxId, PROVIDER_WORDS.slow, provider)
  }

  const finish = async (order: SandboxOrder, sandboxId: string | null, provider: string): Promise<void> => {
    if (sandboxId !== null && !(await kill(order, sandboxId, provider))) return
    if (await post(order.id, 'ended')) deps.ledger.forget(order.id)
  }

  const step = async (order: SandboxOrder, listed: readonly OrderVm[], provider: string): Promise<boolean> => {
    // Another provider device's order: never read, posted or killed from here.
    if (order.provider.deviceId !== provider) return false
    const sandboxId = vmOf(order, listed, provider)
    const state: OrderState = order.state
    if (state === 'queued') return take(order, provider)
    if (state === 'starting' || state === 'joined') {
      await watch(order, sandboxId, provider)
      return true
    }
    if (state === 'ready') {
      if (sandboxId === null) await fail(order, null, PROVIDER_WORDS.stopped, provider)
      // Past its end: killed now; the registry makes it ending, and the next round ends it.
      else if (deps.now() >= order.endsAt) await finish(order, sandboxId, provider)
      else note(order, sandboxId, provider)
      return false
    }
    if (state === 'ending') await finish(order, sandboxId, provider)
    else if (sandboxId !== null) await kill(order, sandboxId, provider)
    return false
  }

  /** Every microVM of this registry and device whose order is not live goes, and so does its record. */
  const reconcile = async (orders: readonly SandboxOrder[], listed: readonly OrderVm[], provider: string): Promise<void> => {
    const live = new Set(orders.map((order) => order.id))
    for (const vm of listed) {
      if (live.has(vm.orderId) || !mine(vm, provider)) continue
      if (await deps.vms.kill(vm.sandboxId, tagsOf(vm.orderId, provider))) console.error(`[cookrew] cloud provider: a sandbox of order ${vm.orderId}, no longer live, was stopped`)
    }
    for (const id of Object.keys(deps.ledger.all())) if (!live.has(id)) deps.ledger.forget(id)
  }

  const round = async (): Promise<'ok' | 'refused' | 'failed'> => {
    const provider = deps.device()
    if (provider === null) return 'failed'
    const wait = watching === 'fast' ? WAIT_WATCHING_S : watching === 'slow' ? WAIT_WATCHING_SLOW_S : WAIT_IDLE_S
    const sent = await deps.registry(`/v2/provider/orders?wait=${wait}`, { maxBytes: FEED_MAX_BYTES, timeoutMs: wait * 1000 + FEED_SLACK_MS }).catch(() => null)
    if (sent === null || !sent.ok) return 'failed'
    if (sent.status === 403) return 'refused'
    const raw = sent.status === 200 && typeof sent.body === 'object' && sent.body !== null ? (sent.body as { orders?: unknown }).orders : undefined
    // No list is not an empty list, and a list read in part is not the list: nothing is done on either.
    if (!Array.isArray(raw) || raw.length > FEED_MAX_ORDERS) return 'failed'
    const orders = raw.flatMap((one) => parseSandboxOrder(one) ?? [])
    if (orders.length !== raw.length) return 'failed'
    const listed = await deps.vms.list()
    if (listed === null) return 'failed'
    await reconcile(orders, listed, provider)
    let busy = false
    for (const order of orders) busy = (await step(order, listed, provider).catch((error: unknown) => {
      console.error(`[cookrew] cloud provider: order ${order.id} could not be handled:`, error instanceof Error ? error.message : 'unknown')
      return false
    })) || busy
    // Fast only while one of them is in its first minute here (taken this round counts: its record is new).
    const fresh = orders.some((order) => {
      if (order.provider.deviceId !== provider || (order.state !== 'queued' && order.state !== 'starting' && order.state !== 'joined')) return false
      const since = deps.ledger.get(order.id)?.at
      return since !== undefined && deps.now() - since < WATCH_FAST_FOR_MS
    })
    watching = !busy ? 'no' : fresh ? 'fast' : 'slow'
    return 'ok'
  }

  let running = false
  const loop = async (): Promise<void> => {
    let offeredAt = Number.NEGATIVE_INFINITY
    let backoff = BACKOFF_FIRST_MS
    while (running) {
      if (!(await Promise.resolve(deps.eligible()).catch(() => false))) {
        offeredAt = Number.NEGATIVE_INFINITY
        await deps.sleep(NOT_ELIGIBLE_MS)
        continue
      }
      if (deps.now() - offeredAt >= OFFER_EVERY_MS) {
        const offered = await offer()
        offeredAt = deps.now()
        if (offered === 'refused') {
          console.error('[cookrew] cloud provider: the registry names this machine no provider; asked again in 10 minutes')
          await deps.sleep(OFFER_EVERY_MS)
          continue
        }
      }
      const done = await round().catch((): 'failed' => 'failed')
      if (done === 'ok') {
        backoff = BACKOFF_FIRST_MS
        await deps.sleep(watching === 'fast' ? ROUND_GAP_WATCHING_MS : watching === 'slow' ? ROUND_GAP_SLOW_MS : 1_000)
      } else if (done === 'refused') {
        offeredAt = Number.NEGATIVE_INFINITY
        await deps.sleep(OFFER_EVERY_MS)
      } else {
        await deps.sleep(backoff)
        backoff = Math.min(backoff * 2, BACKOFF_MOST_MS)
      }
    }
  }

  return {
    offer,
    round,
    start: () => {
      if (running) return
      running = true
      void loop()
    },
    stop: () => {
      running = false
    }
  }
}
