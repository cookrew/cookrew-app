import { MODELS_ORIGIN, OFFICIAL_MODELS, parseSandboxOrder, SANDBOX_CAPACITY, SANDBOX_LIFETIME_MS, shownSentence, type OrderState, type SandboxOrder } from '../../shared/cloud'
import type { OrderVm, SandboxOrderVms } from '../sandbox-host/host'
import type { JoinCodeSource } from '../sandbox-host/vm-boot'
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
 */

export const OFFER_EVERY_MS = 10 * 60_000
/** How long a taken order may take to say ready before it fails. */
export const SETUP_FOR_MS = 15 * 60_000
/** A microVM lives a little past its order's end, so ending can kill it rather than E2B. */
const END_GRACE_MS = 10 * 60_000
const WAIT_IDLE_S = 25
const WAIT_WATCHING_S = 5
const NOT_ELIGIBLE_MS = 60_000
const BACKOFF_FIRST_MS = 5_000
const BACKOFF_MOST_MS = 60_000

export const PROVIDER_WORDS = {
  lost: 'The server restarted before this sandbox could start. Order a new one.',
  slow: 'The sandbox did not finish setting up in time.',
  stopped: 'The sandbox stopped on the server.',
  bootFailed: 'The sandbox could not finish setting up.',
  noCode: 'The registry gave no join code for this order.'
} as const

export interface ProviderHostDeps {
  readonly registry: RegistryCall
  /** Official account, proved machine, sandbox-capable, and no sandbox itself: asked before every round. */
  eligible(): boolean
  readonly vms: SandboxOrderVms
  readonly ledger: OrderLedger
  /** The account this host runs under: the boot file's `cloud.account`. */
  account(): string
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
  let watching = false

  const post = (id: string, state: 'starting' | 'ready' | 'failed' | 'ended', error?: string): Promise<boolean> =>
    deps
      .registry(`/v2/provider/orders/${encodeURIComponent(id)}/state`, { method: 'POST', body: { state, ...(error ? { error: shownSentence(error) ?? PROVIDER_WORDS.bootFailed } : {}) } })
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
    const body = { sandboxes: { capacity: SANDBOX_CAPACITY, lifetimeMs: SANDBOX_LIFETIME_MS }, models: { origin: MODELS_ORIGIN, models: OFFICIAL_MODELS } }
    const sent = await deps.registry('/v2/provider/offer', { method: 'PUT', body }).catch(() => null)
    if (sent === null || !sent.ok) return 'failed'
    if (sent.status === 403) return 'refused'
    return sent.status === 200 ? 'offered' : 'failed'
  }

  /** The microVM an order runs in, if it still runs: the ledger's, else the one whose metadata names the order. */
  const vmOf = (order: SandboxOrder, listed: readonly OrderVm[]): string | null => {
    const kept = deps.ledger.get(order.id)?.sandboxId
    const running = listed.filter((vm) => vm.orderId === order.id)
    return running.find((vm) => vm.sandboxId === kept)?.sandboxId ?? running[0]?.sandboxId ?? null
  }

  /** The order's record, the microVM and device it came to brought up to date (found again after a restart). */
  const note = (order: SandboxOrder, sandboxId: string | null): number => {
    const held = deps.ledger.get(order.id)
    const at = held?.at ?? deps.now()
    const next = { sandboxId: sandboxId ?? held?.sandboxId ?? null, deviceId: order.deviceId ?? held?.deviceId ?? null, at }
    if (held === null || held.sandboxId !== next.sandboxId || held.deviceId !== next.deviceId) deps.ledger.put(order.id, next)
    return at
  }

  const fail = async (order: SandboxOrder, sandboxId: string | null, why: string): Promise<void> => {
    if (sandboxId !== null) await deps.vms.kill(sandboxId)
    if (await post(order.id, 'failed', why)) deps.ledger.forget(order.id)
  }

  const take = async (order: SandboxOrder): Promise<boolean> => {
    const left = await deps.vms.capacityLeft()
    if (left === null || left < 1) return false
    if (!(await post(order.id, 'starting'))) return false
    deps.ledger.put(order.id, { sandboxId: null, deviceId: null, at: deps.now() })
    const timeoutMs = Math.min(Math.max(order.endsAt - deps.now(), 60_000), SANDBOX_LIFETIME_MS) + END_GRACE_MS
    const made = await deps.vms.launch({ orderId: order.id, user: order.user, name: order.name, firstTask: order.firstTask, account: deps.account(), timeoutMs }, joinCodeFor(order.id))
    if (!made.ok) {
      await fail(order, null, made.why)
      return true
    }
    deps.ledger.put(order.id, { sandboxId: made.value.sandboxId, deviceId: null, at: deps.now() })
    return true
  }

  const watch = async (order: SandboxOrder, sandboxId: string | null): Promise<void> => {
    if (sandboxId === null) return fail(order, null, PROVIDER_WORDS.lost)
    const since = note(order, sandboxId)
    const state = await deps.vms.state(sandboxId)
    if (state !== null && state !== 'no-answer' && state.step === 'failed') return fail(order, sandboxId, state.error ?? PROVIDER_WORDS.bootFailed)
    // Ready only once the registry saw the join: joined → ready is the one move it allows.
    if (state !== null && state !== 'no-answer' && state.step === 'ready' && order.state === 'joined') {
      await post(order.id, 'ready')
      return
    }
    if (deps.now() - since > SETUP_FOR_MS) await fail(order, sandboxId, PROVIDER_WORDS.slow)
  }

  const finish = async (order: SandboxOrder, sandboxId: string | null): Promise<void> => {
    if (sandboxId !== null && !(await deps.vms.kill(sandboxId))) return
    if (await post(order.id, 'ended')) deps.ledger.forget(order.id)
  }

  const step = async (order: SandboxOrder, listed: readonly OrderVm[]): Promise<boolean> => {
    const sandboxId = vmOf(order, listed)
    const state: OrderState = order.state
    if (state === 'queued') return take(order)
    if (state === 'starting' || state === 'joined') {
      await watch(order, sandboxId)
      return true
    }
    if (state === 'ready') {
      if (sandboxId === null) await fail(order, null, PROVIDER_WORDS.stopped)
      // Past its end: killed now; the registry makes it ending, and the next round ends it.
      else if (deps.now() >= order.endsAt) await finish(order, sandboxId)
      else note(order, sandboxId)
      return false
    }
    if (state === 'ending') await finish(order, sandboxId)
    else if (sandboxId !== null) await deps.vms.kill(sandboxId)
    return false
  }

  /** Every order microVM whose order is not live goes, and so does its record. */
  const reconcile = async (orders: readonly SandboxOrder[], listed: readonly OrderVm[]): Promise<void> => {
    const live = new Set(orders.map((order) => order.id))
    for (const vm of listed) {
      if (live.has(vm.orderId)) continue
      if (await deps.vms.kill(vm.sandboxId)) console.error(`[cookrew] cloud provider: a sandbox of order ${vm.orderId}, no longer live, was stopped`)
    }
    for (const id of Object.keys(deps.ledger.all())) if (!live.has(id)) deps.ledger.forget(id)
  }

  const round = async (): Promise<'ok' | 'refused' | 'failed'> => {
    const sent = await deps.registry(`/v2/provider/orders?wait=${watching ? WAIT_WATCHING_S : WAIT_IDLE_S}`).catch(() => null)
    if (sent === null || !sent.ok) return 'failed'
    if (sent.status === 403) return 'refused'
    const raw = sent.status === 200 && typeof sent.body === 'object' && sent.body !== null ? (sent.body as { orders?: unknown }).orders : undefined
    // No list is not an empty list: nothing is reconciled against an answer that could not be read.
    if (!Array.isArray(raw)) return 'failed'
    const orders = raw.flatMap((one) => parseSandboxOrder(one) ?? [])
    const listed = await deps.vms.list()
    if (listed === null) return 'failed'
    await reconcile(orders, listed)
    let busy = false
    for (const order of orders) busy = (await step(order, listed).catch((error: unknown) => {
      console.error(`[cookrew] cloud provider: order ${order.id} could not be handled:`, error instanceof Error ? error.message : 'unknown')
      return false
    })) || busy
    watching = busy
    return 'ok'
  }

  let running = false
  const loop = async (): Promise<void> => {
    let offeredAt = Number.NEGATIVE_INFINITY
    let backoff = BACKOFF_FIRST_MS
    while (running) {
      if (!deps.eligible()) {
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
        await deps.sleep(1_000)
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
