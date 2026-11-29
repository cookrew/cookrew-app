import type { AccountResult } from '../../shared/account-v2'
import {
  BOOT_FILE,
  BOOT_JOIN_CODE,
  BOOT_STATE,
  SANDBOX_BOOT_DIR,
  SANDBOX_NAME_MAX,
  SANDBOX_TASK_MAX,
  parseBootState,
  type SandboxAnswer,
  type SandboxBootFile,
  type SandboxRow
} from '../../shared/sandbox'
import type { E2bConnection } from './e2b-env'
import type { SandboxLedger } from './ledger'
import type { SandboxHandle, SandboxListing, SandboxSdk } from './sdk'

/**
 * THE HOST HALF OF A SANDBOX DEVICE: make one, list them, take one away.
 *
 * Make: a sandbox join code from the registry (only a proved machine gets
 * one), a microVM from the `cookrew-device` template, the boot directory
 * written into it (the code last), and the template's boot script started in
 * the background. It answers as soon as the boot script is on its way: how far
 * the sandbox's Cookrew got is read back from its state.json by `list`.
 *
 * Only sandboxes this module made are ever listed or taken away: they carry
 * `cookrew: device` in their metadata, and an id without it is refused.
 *
 * WHAT A SANDBOX WRITES IS ITS OWN WORDS (security review, 2026-11-29). Its
 * state.json is read capped, as a regular file only, under a short timeout; the
 * device id it names is kept the first time (ledger.ts) and a later claim is
 * ignored; and no device is removed from the account unless the registry shows
 * it as this host's sandbox, by the name this host gave it.
 */

export const SANDBOX_TEMPLATE = 'cookrew-device'
export const SANDBOX_LIFETIME_MS = 24 * 60 * 60_000
export const SANDBOX_CAP = 4
export const BOOT_SCRIPT = '/opt/cookrew-boot/start.sh'
export const SANDBOX_METADATA = { cookrew: 'device' } as const
const DEFAULT_DIR = '/home/user/work/main'
const DEFAULT_AGENT = { preset: 'Claude Code', name: 'Claude' } as const
/** The most of a state file this host reads: a few short fields fit well under it. */
export const STATE_MAX_BYTES = 4096
/** How long one sandbox is asked for its state before its row says "no answer". */
export const STATE_READ_MS = 3_000

export const SANDBOX_WORDS = {
  notHost: 'This computer cannot make sandboxes: E2B is not set up on it.',
  signedOut: 'Sign in on this computer first.',
  cap: (cap: number): string => `This computer already runs ${cap} sandboxes, the most it runs at once. Remove one first.`,
  notOurs: 'That is not one of this computer’s sandboxes.',
  noCode: (why: string): string => `The account would not give a code for a sandbox: ${why}`,
  noVm: 'The sandbox could not be started on this computer’s E2B.',
  noBoot: 'The sandbox started, but its Cookrew could not be set going. It was removed again.',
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

const SANDBOX_ID = /^[A-Za-z0-9_-]{1,128}$/
const bootPath = (file: string): string => `${SANDBOX_BOOT_DIR}/${file}`
const textOf = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : null

const refusalWords = (result: { reason: string; message?: string }): string =>
  result.message ?? (result.reason === 'offline' ? 'cookrew.dev did not answer.' : result.reason === 'session-expired' ? 'this computer’s session ended; sign in again.' : `it said no (${result.reason}).`)

/** The next "Sandbox N" no device of the account is called yet. */
export function nextSandboxName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()))
  for (let n = 1; ; n += 1) {
    if (!used.has(`sandbox ${n}`)) return `Sandbox ${n}`
  }
}

/**
 * The one read of a sandbox's state file: a regular file and no symlink, and no
 * more than one byte past the cap (so a longer one is seen, and refused). A FIFO
 * swapped in after the test blocks `head`, which the timeout ends.
 */
const STATE_READ = `p=${bootPath(BOOT_STATE)}; if [ -L "$p" ] || [ ! -f "$p" ]; then exit 3; fi; head -c ${STATE_MAX_BYTES + 1} -- "$p"`

const TIMED_OUT = Symbol('timed out')

/** The work's answer, or TIMED_OUT once `ms` have gone by; the work is not waited for after that. */
function within<T>(ms: number, work: Promise<T>): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** Its state file, read; null when there is none, it is not a plain file, it is too long or it is not a state. */
async function stateOf(handle: SandboxHandle, ms: number): Promise<ReturnType<typeof parseBootState>> {
  try {
    const text = await handle.output(STATE_READ, ms)
    if (text === null || Buffer.byteLength(text) > STATE_MAX_BYTES) return null
    return parseBootState(JSON.parse(text))
  } catch {
    return null
  }
}

export function createSandboxHost(deps: SandboxHostDeps): SandboxHost {
  /** An SDK error's words for the log, with the API key cut out should it ever be in them. */
  const said = (error: unknown): string => {
    const words = error instanceof Error ? error.message : 'unknown'
    const key = deps.connection()?.apiKey
    return key ? words.split(key).join('[key]') : words
  }
  /** One create at a time: two at once would both pass the cap. */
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

  const ours = (sdk: SandboxSdk): Promise<SandboxListing[]> => sdk.list({ ...SANDBOX_METADATA })
  const readMs = deps.readTimeoutMs ?? STATE_READ_MS

  /** The id this host keeps for the sandbox: the first one it named; a later, different claim is logged and ignored. */
  const keptDevice = (sandboxId: string, claimed: string | undefined): string | null => {
    if (claimed === undefined) return deps.ledger.deviceOf(sandboxId)
    const kept = deps.ledger.record(sandboxId, claimed)
    if (kept !== claimed) console.error(`[cookrew] sandbox ${sandboxId} now names another device than the one it joined as; ignored`)
    return kept
  }

  /** Connect and read, under one deadline: a sandbox that does not answer is a row that says so. */
  const askState = async (sdk: SandboxSdk, sandboxId: string): Promise<ReturnType<typeof parseBootState> | typeof TIMED_OUT> =>
    within(readMs, (async () => {
      const handle = await sdk.connect(sandboxId).catch(() => null)
      return handle === null ? null : stateOf(handle, readMs)
    })())

  const rowOf = async (sdk: SandboxSdk, listed: SandboxListing): Promise<SandboxRow> => {
    const state = await askState(sdk, listed.sandboxId)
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
      const listed = await ours(sdk)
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

  /** The boot directory, the code last, then the template's boot script, in the background. */
  const boot = async (handle: SandboxHandle, file: SandboxBootFile, code: string): Promise<void> => {
    await handle.run(`mkdir -p ${SANDBOX_BOOT_DIR} && chmod 700 ${SANDBOX_BOOT_DIR}`)
    await handle.writeFile(bootPath(BOOT_FILE), `${JSON.stringify(file, null, 2)}\n`)
    await handle.writeFile(bootPath(BOOT_JOIN_CODE), `${code}\n`)
    await handle.run(`chmod 600 ${bootPath(BOOT_JOIN_CODE)}`)
    await handle.run(BOOT_SCRIPT, { background: true })
  }

  const create = (input: SandboxCreateInput): Promise<SandboxAnswer<{ sandboxId: string; name: string }>> =>
    serial(async () => {
      const sdk = await sdkNow()
      if (sdk === null) return { ok: false, why: SANDBOX_WORDS.notHost }
      const self = deps.self()
      if (self === null) return { ok: false, why: SANDBOX_WORDS.signedOut }
      const running = await ours(sdk).catch(() => null)
      if (running === null) return { ok: false, why: SANDBOX_WORDS.unreadable }
      if (running.length >= SANDBOX_CAP) return { ok: false, why: SANDBOX_WORDS.cap(SANDBOX_CAP) }
      const devices = (await deps.registry.devices().catch(() => null)) ?? []
      const taken = [...devices.map((device) => device.name), ...running.map((one) => one.metadata.name ?? '')]
      const name = textOf(input.name, SANDBOX_NAME_MAX) ?? nextSandboxName(taken)
      let handle: SandboxHandle
      try {
        handle = await sdk.create(SANDBOX_TEMPLATE, { timeoutMs: SANDBOX_LIFETIME_MS, metadata: { ...SANDBOX_METADATA, name } })
      } catch (error) {
        console.error('[cookrew] a sandbox could not be created:', said(error))
        return { ok: false, why: SANDBOX_WORDS.noVm }
      }
      // Minted only once the microVM is up: a code with nowhere to go is a live code for nobody.
      const minted = await deps.registry.mintSandboxJoinCode().catch((): null => null)
      if (minted === null || !minted.ok) {
        await handle.kill().catch(() => undefined)
        return { ok: false, why: SANDBOX_WORDS.noCode(minted === null ? 'cookrew.dev did not answer.' : refusalWords(minted)) }
      }
      try {
        await boot(handle, bootFileFor(name, self, input), minted.value.code)
      } catch (error) {
        // A sandbox that will never join is no use, and it holds a live code: it goes.
        console.error('[cookrew] a sandbox could not be booted:', said(error))
        await handle.kill().catch(() => undefined)
        return { ok: false, why: SANDBOX_WORDS.noBoot }
      }
      return { ok: true, value: { sandboxId: handle.sandboxId, name } }
    })

  const destroy = async (sandboxId: unknown): Promise<SandboxAnswer<{ removedDevice: boolean }>> => {
    if (typeof sandboxId !== 'string' || !SANDBOX_ID.test(sandboxId)) return { ok: false, why: SANDBOX_WORDS.notOurs }
    const sdk = await sdkNow()
    if (sdk === null) return { ok: false, why: SANDBOX_WORDS.notHost }
    const listed = await ours(sdk).catch(() => null)
    if (listed === null) return { ok: false, why: SANDBOX_WORDS.unreadable }
    const listing = listed.find((one) => one.sandboxId === sandboxId)
    if (listing === undefined) return { ok: false, why: SANDBOX_WORDS.notOurs }
    // The kept id; never seen yet, its first sighting now, on the same terms as the list's.
    const state = deps.ledger.deviceOf(sandboxId) === null ? await askState(sdk, sandboxId) : null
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

  return { available: () => deps.connection() !== null, list, create, destroy }
}
