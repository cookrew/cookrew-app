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
 */

export const SANDBOX_TEMPLATE = 'cookrew-device'
export const SANDBOX_LIFETIME_MS = 24 * 60 * 60_000
export const SANDBOX_CAP = 4
export const BOOT_SCRIPT = '/opt/cookrew-boot/start.sh'
export const SANDBOX_METADATA = { cookrew: 'device' } as const
const DEFAULT_DIR = '/home/user/work/main'
const DEFAULT_AGENT = { preset: 'Claude Code', name: 'Claude' } as const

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
  /** The account's device names, for the next free "Sandbox N"; null when they cannot be had. */
  deviceNames(): Promise<readonly string[] | null>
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

/** Its state file, read; null when the sandbox has not written one yet or cannot be asked. */
async function stateOf(handle: SandboxHandle): Promise<ReturnType<typeof parseBootState>> {
  try {
    const text = await handle.readFile(bootPath(BOOT_STATE))
    return text === null ? null : parseBootState(JSON.parse(text))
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

  const rowOf = async (sdk: SandboxSdk, listed: SandboxListing): Promise<SandboxRow> => {
    const handle = await sdk.connect(listed.sandboxId).catch(() => null)
    const state = handle === null ? null : await stateOf(handle)
    return {
      sandboxId: listed.sandboxId,
      name: listed.metadata.name ?? listed.sandboxId,
      startedAt: listed.startedAt,
      endAt: listed.endAt,
      step: state?.step ?? null,
      deviceId: state?.deviceId ?? null,
      error: state?.error ?? null
    }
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
      const taken = [...((await deps.registry.deviceNames().catch(() => null)) ?? []), ...running.map((one) => one.metadata.name ?? '')]
      const name = textOf(input.name, SANDBOX_NAME_MAX) ?? nextSandboxName(taken)
      const minted = await deps.registry.mintSandboxJoinCode()
      if (!minted.ok) return { ok: false, why: SANDBOX_WORDS.noCode(refusalWords(minted)) }
      let handle: SandboxHandle
      try {
        handle = await sdk.create(SANDBOX_TEMPLATE, { timeoutMs: SANDBOX_LIFETIME_MS, metadata: { ...SANDBOX_METADATA, name } })
      } catch (error) {
        console.error('[cookrew] a sandbox could not be created:', said(error))
        return { ok: false, why: SANDBOX_WORDS.noVm }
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
    if (!listed.some((one) => one.sandboxId === sandboxId)) return { ok: false, why: SANDBOX_WORDS.notOurs }
    const handle = await sdk.connect(sandboxId).catch(() => null)
    const deviceId = handle === null ? null : ((await stateOf(handle))?.deviceId ?? null)
    try {
      if (handle === null) throw new Error('not reachable')
      await handle.kill()
    } catch (error) {
      console.error('[cookrew] a sandbox could not be stopped:', said(error))
      return { ok: false, why: SANDBOX_WORDS.noKill }
    }
    if (deviceId === null) return { ok: true, value: { removedDevice: false } }
    const removed = await deps.registry.removeSandboxDevice(deviceId).catch(() => null)
    return removed?.ok === true ? { ok: true, value: { removedDevice: true } } : { ok: false, why: SANDBOX_WORDS.keptDevice }
  }

  return { available: () => deps.connection() !== null, list, create, destroy }
}
