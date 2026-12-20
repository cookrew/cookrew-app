import type { AccountResult } from '../../shared/account-v2'
import { SANDBOX_CAPACITY, SANDBOX_LIFETIME_MS as CLOUD_LIFETIME_MS } from '../../shared/cloud'
import { CLOUD_BOOT_TEMPLATE_VERSION, SANDBOX_NAME_MAX, SANDBOX_WORKSPACE_DIR, SANDBOX_TASK_MAX, type SandboxAnswer, type SandboxBootFile, type SandboxBootState, type SandboxRow } from '../../shared/sandbox'
import type { E2bConnection } from './e2b-env'
import type { SandboxLedger } from './ledger'
import { vmsFree, vmsHeld, type HugePages } from './huge-pages'
import type { SandboxHandle, SandboxListing, SandboxSdk } from './sdk'
import { askState, launchVm, LAUNCH_WORDS, STATE_READ_MS, templateVersion, textOf, TIMED_OUT, within, type JoinCodeSource, type LaunchPhase } from './vm-boot'

export { BOOT_SCRIPT, SANDBOX_TEMPLATE, STATE_MAX_BYTES, STATE_READ_MS } from './vm-boot'

/**
 * THE HOST HALF OF A SANDBOX DEVICE: make one, list them, take one away.
 *
 * Make: a microVM from the `cookrew-device` template, a sandbox join code from
 * the registry (only a proved machine gets one), the boot directory written
 * into it (the code last), and the template's boot script started in the
 * background (vm-boot.ts). It answers as soon as the boot script is on its
 * way: how far the sandbox's Cookrew got is read back from its state.json by `list`.
 *
 * Only sandboxes this module made are ever listed or taken away: they carry
 * `cookrew: device` in their metadata, and an id without it is refused.
 *
 * COOKREW CLOUD ORDERS (shared/cloud.ts) are microVMs of this host too, for
 * users of OTHER accounts: `orders` makes, reads and kills them (main/cloud/
 * provider-host.ts drives it). They carry `order` in their metadata, count
 * against the same cap, and are never in the owner's own list or Remove.
 *
 * WHAT A SANDBOX WRITES IS ITS OWN WORDS (security review, 2026-11-29). Its
 * state.json is read capped, as a regular file only, under a short timeout; the
 * device id it names is kept the first time (ledger.ts) and a later claim is
 * ignored; and no device is removed from the account unless the registry shows
 * it as this host's sandbox, by the name this host gave it.
 */

export const SANDBOX_LIFETIME_MS = CLOUD_LIFETIME_MS
/** One cap for every microVM this host runs, own sandboxes and orders together. */
export const SANDBOX_CAP = SANDBOX_CAPACITY
export const SANDBOX_METADATA = { cookrew: 'device' } as const
const DEFAULT_DIR = SANDBOX_WORKSPACE_DIR
const DEFAULT_AGENT = { preset: 'Claude Code', name: 'Claude' } as const
/** The workspace an order's sandbox opens. */
export const ORDER_WORKSPACE = 'main'

export const SANDBOX_WORDS = {
  notHost: 'This computer cannot make sandboxes: E2B is not set up on it.',
  signedOut: 'Sign in on this computer first.',
  cap: (cap: number): string => `This computer already runs ${cap} sandboxes, the most it runs at once. Remove one first.`,
  notOurs: 'That is not one of this computer’s sandboxes.',
  ...LAUNCH_WORDS,
  noKill: 'The sandbox could not be stopped. Try again.',
  keptDevice: 'The sandbox is gone, but the account still lists its device: remove it in Devices.',
  unreadable: 'This computer’s E2B did not answer.'
} as const

export interface SandboxRegistry {
  mintSandboxJoinCode(): Promise<AccountResult<{ code: string }>>
  removeSandboxDevice(deviceId: string): Promise<AccountResult<void>>
  /** The account's devices as the registry lists them, its sandbox mark included; null when they cannot be had. */
  devices(): Promise<readonly { id: string; name: string; sandbox?: { by: string; at: number } }[] | null>
}

export interface SandboxHostDeps {
  /** Read afresh on every call: the file may be added or removed while the app runs. */
  connection(): E2bConnection | null
  sdk(connection: E2bConnection): Promise<SandboxSdk>
  registry: SandboxRegistry
  /** This computer as the account knows it; null when signed out. */
  self(): { deviceId: string; name: string } | null
  /** This computer's own route default, handed to the sandbox to use through it. */
  routeDefault(): string | null
  /** Which device each sandbox became, first sighting kept (ledger.ts). */
  readonly ledger: SandboxLedger
  /** Tests shorten it; STATE_READ_MS otherwise. */
  readonly readTimeoutMs?: number
  /** This machine's huge-page pool (huge-pages.ts); none given, or null answered: the fixed cap stands alone. */
  hugePages?(): Promise<HugePages | null>
}

export interface SandboxCreateInput {
  readonly name?: unknown
  readonly firstTask?: unknown
  readonly model?: unknown
}

export interface SandboxHost {
  available(): boolean
  list(): Promise<SandboxAnswer<SandboxRow[]>>
  create(input: SandboxCreateInput): Promise<SandboxAnswer<{ sandboxId: string; name: string }>>
  destroy(sandboxId: unknown): Promise<SandboxAnswer<{ removedDevice: boolean }>>
}

/** A Cookrew Cloud order to boot a microVM for (main/cloud/provider-host.ts). */
export interface OrderLaunch {
  readonly orderId: string
  readonly user: string
  readonly name: string
  readonly firstTask: string | null
  /** The provider account hosting it: the boot file's `cloud.account`. */
  readonly account: string
  /** The registry the order came from: tagged on the microVM with this host's device id and the order id. */
  readonly registry: string
  readonly timeoutMs: number
}

/** The tags an order microVM carries, and that must match before it is read or killed (security review H1). */
export interface OrderTags {
  readonly registry: string
  readonly provider: string
  readonly orderId: string
}

export interface OrderVm {
  readonly sandboxId: string
  readonly orderId: string
  readonly user: string | null
  /** Null on a microVM made before the tags: never killed by a reconcile. */
  readonly registry: string | null
  readonly provider: string | null
}

export interface SandboxOrderVms {
  /** How many more microVMs this host may start; null when E2B cannot be asked. */
  capacityLeft(): Promise<number | null>
  /** How many microVMs this host holds at once: the cap, less what its huge pages cannot hold. */
  capacity(): Promise<number>
  list(): Promise<OrderVm[] | null>
  launch(order: OrderLaunch, joinCode: JoinCodeSource, onPhase?: (phase: LaunchPhase, sandboxId: string | null) => void): Promise<SandboxAnswer<{ sandboxId: string; name: string }>>
  /** Its state.json, through the same hardened read as the own list; 'no-answer' when it did not answer in time, or has no state and reads out nothing else either. */
  state(sandboxId: string): Promise<SandboxBootState | null | 'no-answer'>
  /** True once it is gone; only an order's microVM whose tags are these is ever killed here. */
  kill(sandboxId: string, tags: OrderTags): Promise<boolean>
}

export type SandboxHostWithOrders = SandboxHost & { readonly orders: SandboxOrderVms }

const SANDBOX_ID = /^[A-Za-z0-9_-]{1,128}$/

const refusalWords = (result: { reason: string; message?: string }): string =>
  result.message ?? (result.reason === 'offline' ? 'cookrew.dev did not answer.' : result.reason === 'session-expired' ? 'this computer’s session ended; sign in again.' : `it said no (${result.reason}).`)

/** The next "Sandbox N" no device of the account is called yet. */
export function nextSandboxName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()))
  for (let n = 1; ; n += 1) {
    if (!used.has(`sandbox ${n}`)) return `Sandbox ${n}`
  }
}

const isOrderVm = (listing: SandboxListing): boolean => typeof listing.metadata.order === 'string' && listing.metadata.order !== ''

export function createSandboxHost(deps: SandboxHostDeps): SandboxHostWithOrders {
  /** An SDK error's words for the log, with the API key cut out should it ever be in them. */
  const said = (error: unknown): string => {
    const words = error instanceof Error ? error.message : 'unknown'
    const key = deps.connection()?.apiKey
    return key ? words.split(key).join('[key]') : words
  }
  /** One launch at a time, own or order: two at once would both pass the cap. */
  let lane: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lane.then(work, work)
    lane = next.catch(() => undefined)
    return next
  }

  const sdkNow = async (): Promise<SandboxSdk | null> => {
    const connection = deps.connection()
    return connection === null ? null : deps.sdk(connection)
  }

  /** Every microVM this host made, own sandboxes and orders. */
  const all = (sdk: SandboxSdk): Promise<SandboxListing[]> => sdk.list({ ...SANDBOX_METADATA })
  /** The owner's own sandboxes: an order's microVM is another user's device. */
  const own = async (sdk: SandboxSdk): Promise<SandboxListing[]> => (await all(sdk)).filter((one) => !isOrderVm(one))
  const readMs = deps.readTimeoutMs ?? STATE_READ_MS
  const pagesNow = async (): Promise<HugePages | null> => (deps.hugePages ? deps.hugePages().catch(() => null) : null)

  /** The id this host keeps for the sandbox: the first one it named; a later, different claim is logged and ignored. */
  const keptDevice = (sandboxId: string, claimed: string | undefined): string | null => {
    if (claimed === undefined) return deps.ledger.deviceOf(sandboxId)
    const kept = deps.ledger.record(sandboxId, claimed)
    if (kept !== claimed) console.error(`[cookrew] sandbox ${sandboxId} now names another device than the one it joined as; ignored`)
    return kept
  }

  const rowOf = async (sdk: SandboxSdk, listed: SandboxListing): Promise<SandboxRow> => {
    const state = await askState(sdk, listed.sandboxId, readMs)
    const base = {
      sandboxId: listed.sandboxId,
      name: textOf(listed.metadata.name, SANDBOX_NAME_MAX) ?? listed.sandboxId,
      startedAt: listed.startedAt,
      endAt: listed.endAt
    }
    if (state === TIMED_OUT) return { ...base, step: null, deviceId: deps.ledger.deviceOf(listed.sandboxId), error: null, noAnswer: true }
    return { ...base, step: state?.step ?? null, deviceId: keptDevice(listed.sandboxId, state?.deviceId), error: state?.error ?? null }
  }

  const list = async (): Promise<SandboxAnswer<SandboxRow[]>> => {
    const sdk = await sdkNow()
    if (sdk === null) return { ok: false, why: SANDBOX_WORDS.notHost }
    try {
      const listed = await own(sdk)
      return { ok: true, value: await Promise.all(listed.map((one) => rowOf(sdk, one))) }
    } catch (error) {
      console.error('[cookrew] sandboxes could not be listed:', said(error))
      return { ok: false, why: SANDBOX_WORDS.unreadable }
    }
  }

  const bootFileFor = (name: string, self: { deviceId: string; name: string }, input: SandboxCreateInput): SandboxBootFile => {
    const firstTask = textOf(input.firstTask, SANDBOX_TASK_MAX)
    const model = textOf(input.model, 200) ?? deps.routeDefault()
    return {
      name,
      host: { deviceId: self.deviceId, name: self.name },
      workspace: { name, dir: DEFAULT_DIR },
      ...(model ? { model } : {}),
      agent: { ...DEFAULT_AGENT, ...(firstTask ? { firstTask } : {}) }
    }
  }

  /** The owner's own account mints an own sandbox's code. */
  const ownCode: JoinCodeSource = async () => {
    const minted = await deps.registry.mintSandboxJoinCode().catch((): null => null)
    if (minted === null) return { ok: false, why: 'cookrew.dev did not answer.' }
    return minted.ok ? { ok: true, code: minted.value.code } : { ok: false, why: refusalWords(minted) }
  }

  /** E2B and this computer's account, and room under the cap: what every launch needs first. */
  const ready = async (): Promise<{ sdk: SandboxSdk; self: { deviceId: string; name: string }; running: SandboxListing[] } | { why: string }> => {
    const sdk = await sdkNow()
    if (sdk === null) return { why: SANDBOX_WORDS.notHost }
    const self = deps.self()
    if (self === null) return { why: SANDBOX_WORDS.signedOut }
    const running = await all(sdk).catch(() => null)
    if (running === null) return { why: SANDBOX_WORDS.unreadable }
    if (running.length >= SANDBOX_CAP) return { why: SANDBOX_WORDS.cap(SANDBOX_CAP) }
    return { sdk, self, running }
  }

  const create = (input: SandboxCreateInput): Promise<SandboxAnswer<{ sandboxId: string; name: string }>> =>
    serial(async () => {
      const at = await ready()
      if ('why' in at) return { ok: false, why: at.why }
      const devices = (await deps.registry.devices().catch(() => null)) ?? []
      const taken = [...devices.map((device) => device.name), ...at.running.map((one) => one.metadata.name ?? '')]
      const name = textOf(input.name, SANDBOX_NAME_MAX) ?? nextSandboxName(taken)
      const file = bootFileFor(name, at.self, input)
      return launchVm(at.sdk, { file, metadata: { ...SANDBOX_METADATA, name }, timeoutMs: SANDBOX_LIFETIME_MS, joinCode: ownCode }, said)
    })

  const destroy = async (sandboxId: unknown): Promise<SandboxAnswer<{ removedDevice: boolean }>> => {
    if (typeof sandboxId !== 'string' || !SANDBOX_ID.test(sandboxId)) return { ok: false, why: SANDBOX_WORDS.notOurs }
    const sdk = await sdkNow()
    if (sdk === null) return { ok: false, why: SANDBOX_WORDS.notHost }
    const listed = await own(sdk).catch(() => null)
    if (listed === null) return { ok: false, why: SANDBOX_WORDS.unreadable }
    const listing = listed.find((one) => one.sandboxId === sandboxId)
    if (listing === undefined) return { ok: false, why: SANDBOX_WORDS.notOurs }
    // The kept id; never seen yet, its first sighting now, on the same terms as the list's.
    const state = deps.ledger.deviceOf(sandboxId) === null ? await askState(sdk, sandboxId, readMs) : null
    const deviceId = keptDevice(sandboxId, state === null || state === TIMED_OUT ? undefined : state?.deviceId)
    const handle = await sdk.connect(sandboxId).catch(() => null)
    try {
      if (handle === null) throw new Error('not reachable')
      await handle.kill()
    } catch (error) {
      console.error('[cookrew] a sandbox could not be stopped:', said(error))
      return { ok: false, why: SANDBOX_WORDS.noKill }
    }
    deps.ledger.forget(sandboxId)
    if (deviceId === null) return { ok: true, value: { removedDevice: false } }
    // The registry, not the sandbox, says whose device that is: this host's sandbox, by the name it was given.
    const self = deps.self()
    const devices = await deps.registry.devices().catch(() => null)
    const row = devices?.find((device) => device.id === deviceId)
    const vouched = self !== null && row !== undefined && row.sandbox?.by === self.deviceId && row.name === listing.metadata.name
    if (!vouched) {
      console.error(`[cookrew] sandbox ${sandboxId}: the account does not show its device as this host's sandbox; nothing removed`)
      return { ok: false, why: SANDBOX_WORDS.keptDevice }
    }
    const removed = await deps.registry.removeSandboxDevice(deviceId).catch(() => null)
    return removed?.ok === true ? { ok: true, value: { removedDevice: true } } : { ok: false, why: SANDBOX_WORDS.keptDevice }
  }

  /** True when the microVM reads out a file every template holds, in time. */
  const answers = async (sdk: SandboxSdk, sandboxId: string): Promise<boolean> => {
    const read = await within(readMs, (async () => {
      const handle = await sdk.connect(sandboxId).catch(() => null)
      return handle === null ? null : templateVersion(handle, readMs)
    })())
    return read !== TIMED_OUT && read !== null
  }

  const orders: SandboxOrderVms = {
    capacityLeft: async () => {
      const sdk = await sdkNow()
      const running = sdk === null ? null : await all(sdk).catch(() => null)
      if (running === null) return null
      const pages = await pagesNow()
      return Math.max(0, Math.min(SANDBOX_CAP - running.length, pages === null ? SANDBOX_CAP : vmsFree(pages)))
    },
    capacity: async () => {
      const pages = await pagesNow()
      if (pages === null) return SANDBOX_CAP
      const sdk = await sdkNow()
      const running = sdk === null ? null : await all(sdk).catch(() => null)
      // What the pool holds beside a template build, and no more than what runs plus what is free now.
      return Math.min(SANDBOX_CAP, vmsHeld(pages), running === null ? SANDBOX_CAP : running.length + vmsFree(pages))
    },
    list: async () => {
      const sdk = await sdkNow()
      const running = sdk === null ? null : await all(sdk).catch(() => null)
      return running === null
        ? null
        : running.filter(isOrderVm).map((one) => ({ sandboxId: one.sandboxId, orderId: one.metadata.order, user: one.metadata.user ?? null, registry: one.metadata.registry ?? null, provider: one.metadata.provider ?? null }))
    },
    launch: (order, joinCode, onPhase) =>
      serial(async () => {
        const at = await ready()
        if ('why' in at) return { ok: false, why: at.why }
        const name = textOf(order.name, SANDBOX_NAME_MAX) ?? nextSandboxName([])
        const firstTask = textOf(order.firstTask, SANDBOX_TASK_MAX)
        const file: SandboxBootFile = {
          name,
          host: { deviceId: at.self.deviceId, name: at.self.name },
          workspace: { name: ORDER_WORKSPACE, dir: DEFAULT_DIR },
          agent: { ...DEFAULT_AGENT, ...(firstTask ? { firstTask } : {}) },
          cloud: { orderId: order.orderId, account: order.account }
        }
        const metadata = { ...SANDBOX_METADATA, name, order: order.orderId, user: order.user, registry: order.registry, provider: at.self.deviceId }
        // An older template's Cookrew does not know boot.json `cloud` and would boot as a self-hosted sandbox.
        const check = async (handle: SandboxHandle): Promise<string | null> => {
          const version = await templateVersion(handle, readMs)
          return version !== null && version >= CLOUD_BOOT_TEMPLATE_VERSION ? null : SANDBOX_WORDS.templateOld
        }
        return launchVm(at.sdk, { file, metadata, timeoutMs: order.timeoutMs, joinCode, check, ...(onPhase ? { onPhase } : {}) }, said)
      }),
    state: async (sandboxId) => {
      const sdk = await sdkNow()
      if (sdk === null || !SANDBOX_ID.test(sandboxId)) return null
      const state = await askState(sdk, sandboxId, readMs)
      if (state === TIMED_OUT) return 'no-answer'
      // No state yet: one that cannot read out its template's own version file either is not answering.
      return state !== null || (await answers(sdk, sandboxId)) ? state : 'no-answer'
    },
    kill: async (sandboxId, tags) => {
      if (!SANDBOX_ID.test(sandboxId)) return false
      const sdk = await sdkNow()
      const running = sdk === null ? null : await all(sdk).catch(() => null)
      const listing = running?.find(
        (one) => one.sandboxId === sandboxId && isOrderVm(one) && one.metadata.order === tags.orderId && one.metadata.registry === tags.registry && one.metadata.provider === tags.provider
      )
      if (sdk === null || listing === undefined) return false
      try {
        const handle = await sdk.connect(sandboxId)
        await handle.kill()
        return true
      } catch (error) {
        console.error('[cookrew] an order’s sandbox could not be stopped:', said(error))
        return false
      }
    }
  }

  return { available: () => deps.connection() !== null, list, create, destroy, orders }
}
