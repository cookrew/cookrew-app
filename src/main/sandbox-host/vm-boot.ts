import {
  BOOT_FILE,
  BOOT_JOIN_CODE,
  BOOT_STATE,
  SANDBOX_BOOT_DIR,
  TEMPLATE_VERSION_FILE,
  parseBootState,
  type SandboxAnswer,
  type SandboxBootFile,
  type SandboxBootState
} from '../../shared/sandbox'
import type { SandboxHandle, SandboxSdk } from './sdk'

/**
 * ONE MICROVM, BOOTED, AND ITS STATE READ BACK: the steps an own sandbox
 * (host.ts · create) and a Cookrew Cloud order's (host.ts · orders.launch)
 * share. Where the join code comes from is the caller's: the owner's own
 * account mints one for an own sandbox, the registry mints one for the
 * ORDERING user's account for an order.
 */

export const SANDBOX_TEMPLATE = 'cookrew-device'
export const BOOT_SCRIPT = '/opt/cookrew-boot/start.sh'
/** The most of a state file this host reads: a few short fields fit well under it. */
export const STATE_MAX_BYTES = 4096
/** How long one sandbox is asked for its state before its row says "no answer". */
export const STATE_READ_MS = 3_000

/** A join code for the sandbox about to boot; asked only once its microVM is up. */
export type JoinCodeSource = () => Promise<{ readonly ok: true; readonly code: string } | { readonly ok: false; readonly why: string }>

/**
 * How far a launch got, kept by whoever must find it again after a restart
 * (main/cloud/provider-host.ts). A join code minted for a launch that never
 * finished is never retried here: abandoned codes expire on their own at the
 * registry (10 minutes).
 */
export type LaunchPhase = 'creating' | 'created' | 'code-written' | 'booting' | 'booted'

export const LAUNCH_WORDS = {
  templateOld: 'This server’s sandbox template is too old for cloud sandboxes. Its owner must rebuild it.',
  noCode: (why: string): string => `The account would not give a code for a sandbox: ${why}`,
  noVm: 'The sandbox could not be started on this computer’s E2B.',
  noBoot: 'The sandbox started, but its Cookrew could not be set going. It was removed again.'
} as const

export const bootPath = (file: string): string => `${SANDBOX_BOOT_DIR}/${file}`

/** A short line someone typed: control characters out, trimmed, cut; null when empty. */
export const textOf = (value: unknown, max: number): string | null =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' && value.trim() !== '' ? value.trim().replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : null

export const TIMED_OUT = Symbol('timed out')

/** The work's answer, or TIMED_OUT once `ms` have gone by; the work is not waited for after that. */
export function within<T>(ms: number, work: Promise<T>): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Its state file, read; null when there is none, it is not a plain file, it is too long or it is not a state.
 * Through the files API, its size checked and the read cut at the cap (sdk.ts · readSmall).
 */
async function stateOf(handle: SandboxHandle, ms: number): Promise<SandboxBootState | null> {
  try {
    const text = await handle.readSmall(bootPath(BOOT_STATE), STATE_MAX_BYTES, ms)
    if (text === null || Buffer.byteLength(text) > STATE_MAX_BYTES) return null
    return parseBootState(JSON.parse(text))
  } catch {
    return null
  }
}

/** Connect and read, under one deadline: a sandbox that does not answer is TIMED_OUT. */
export const askState = async (sdk: SandboxSdk, sandboxId: string, ms: number): Promise<SandboxBootState | null | typeof TIMED_OUT> =>
  within(ms, (async () => {
    const handle = await sdk.connect(sandboxId).catch(() => null)
    return handle === null ? null : stateOf(handle, ms)
  })())

/** The boot directory, the code last, then the template's boot script, in the background. */
async function writeBoot(handle: SandboxHandle, file: SandboxBootFile, code: string, phase: (step: LaunchPhase) => void): Promise<void> {
  await handle.run(`mkdir -p ${SANDBOX_BOOT_DIR} && chmod 700 ${SANDBOX_BOOT_DIR}`)
  await handle.writeFile(bootPath(BOOT_FILE), `${JSON.stringify(file, null, 2)}\n`)
  await handle.writeFile(bootPath(BOOT_JOIN_CODE), `${code}\n`)
  await handle.run(`chmod 600 ${bootPath(BOOT_JOIN_CODE)}`)
  phase('code-written')
  phase('booting')
  await handle.run(BOOT_SCRIPT, { background: true })
}

/** The template's version file, read like any file a sandbox holds; null when it has none or it is not a number. */
export async function templateVersion(handle: SandboxHandle, ms: number): Promise<number | null> {
  const text = await handle.readSmall(TEMPLATE_VERSION_FILE, 64, ms).catch(() => null)
  const found = text?.trim().match(/^(\d{1,6})$/)
  return found ? Number(found[1]) : null
}

export interface LaunchSpec {
  readonly file: SandboxBootFile
  readonly metadata: Record<string, string>
  readonly timeoutMs: number
  readonly joinCode: JoinCodeSource
  /** Asked once the microVM is up and before its code: a sentence refuses it (the VM is killed, no code minted). */
  check?(handle: SandboxHandle): Promise<string | null>
  /** Each phase as it is reached (LaunchPhase). */
  onPhase?(phase: LaunchPhase, sandboxId: string | null): void
}

/**
 * The microVM, then its code (a code minted before the VM is up is a live code
 * with nowhere to go), then its boot. Whatever fails after the VM is up kills it:
 * a sandbox that will never join is no use, and it may hold a live code.
 */
export async function launchVm(sdk: SandboxSdk, spec: LaunchSpec, said: (error: unknown) => string): Promise<SandboxAnswer<{ sandboxId: string; name: string }>> {
  let handle: SandboxHandle
  let sandboxId: string | null = null
  const phase = (step: LaunchPhase): void => spec.onPhase?.(step, sandboxId)
  phase('creating')
  try {
    handle = await sdk.create(SANDBOX_TEMPLATE, { timeoutMs: spec.timeoutMs, metadata: spec.metadata })
  } catch (error) {
    console.error('[cookrew] a sandbox could not be created:', said(error))
    return { ok: false, why: LAUNCH_WORDS.noVm }
  }
  sandboxId = handle.sandboxId
  phase('created')
  const refused = spec.check ? await spec.check(handle).catch(() => LAUNCH_WORDS.noVm) : null
  if (refused !== null) {
    await handle.kill().catch(() => undefined)
    return { ok: false, why: refused }
  }
  const minted = await spec.joinCode().catch((): { ok: false; why: string } => ({ ok: false, why: 'cookrew.dev did not answer.' }))
  if (!minted.ok) {
    await handle.kill().catch(() => undefined)
    return { ok: false, why: LAUNCH_WORDS.noCode(minted.why) }
  }
  try {
    await writeBoot(handle, spec.file, minted.code, phase)
  } catch (error) {
    console.error('[cookrew] a sandbox could not be booted:', said(error))
    await handle.kill().catch(() => undefined)
    return { ok: false, why: LAUNCH_WORDS.noBoot }
  }
  phase('booted')
  return { ok: true, value: { sandboxId: handle.sandboxId, name: spec.file.name } }
}
