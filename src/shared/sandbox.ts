/**
 * A SANDBOX DEVICE (2026-11-29): a microVM a sandbox-capable host starts from
 * the `cookrew-device` template, holding its own Cookrew that joins the
 * owner's account and uses the host's Magpie.
 *
 * Two halves read this file. The host (main/sandbox-host) writes the boot
 * directory into the sandbox and reads its progress back; the Cookrew inside
 * (main/sandbox-boot.ts) reads the boot directory and writes that progress.
 * The contract with the template is the directory below and these two shapes.
 */

/** Where the host leaves the boot files inside the sandbox (mode 700). */
export const SANDBOX_BOOT_DIR = '/home/user/.cookrew-boot'
/** The join code, one line, mode 600: spent once, then deleted by the sandbox's Cookrew. */
export const BOOT_JOIN_CODE = 'join-code'
export const BOOT_FILE = 'boot.json'
export const BOOT_STATE = 'state.json'
/** The folder a sandbox's workspace opens in, as hosts write it (sandbox-host/host.ts). Never the home folder. */
export const SANDBOX_WORKSPACE_DIR = '/home/user/work/main'
/**
 * The template's version, one number on one line, written by
 * sandbox/template/build.mjs. A host runs a Cookrew Cloud order only in a
 * template at least CLOUD_BOOT_TEMPLATE_VERSION: an older one's Cookrew does
 * not know boot.json `cloud`, and would boot as a self-hosted sandbox.
 */
export const TEMPLATE_VERSION_FILE = '/opt/cookrew-boot/version'
export const CLOUD_BOOT_TEMPLATE_VERSION = 2

export const SANDBOX_STEPS = ['joined', 'magpie', 'workspace', 'agent', 'ready', 'failed'] as const
export type SandboxStep = (typeof SANDBOX_STEPS)[number]

/** What the host asks the sandbox's Cookrew to set up. */
export interface SandboxBootFile {
  readonly name: string
  readonly host: { readonly deviceId: string; readonly name: string }
  readonly workspace: { readonly name: string; readonly dir: string }
  readonly model?: string
  readonly agent?: { readonly preset: string; readonly name: string; readonly firstTask?: string }
  /**
   * A COOKREW CLOUD ORDER (shared/cloud.ts): this sandbox is hosted by a
   * provider of ANOTHER account for the user who ordered it. Its boot skips the
   * host's Magpie and takes official models on its own session instead.
   * Absent on a sandbox the owner's own machine made.
   */
  readonly cloud?: { readonly orderId: string; readonly account: string }
}

/** How far the sandbox's Cookrew got, written after every step. `error` is a sentence for a person, never a secret. */
export interface SandboxBootState {
  readonly step: SandboxStep
  readonly deviceId?: string
  readonly workspaceId?: string
  readonly cardId?: string
  readonly error?: string
  readonly at: number
  /** How long each step of the boot took, in ms, as far as it got (sandbox-boot.ts). */
  readonly took?: BootTook
}

/**
 * A BOOT'S STEP TIMES (2026-12-20), so a sandbox's open time can be read by
 * step and the slow one made faster: from the app's start to the boot's start,
 * the join, Magpie or official models with the model, the workspace, the agent.
 */
export const BOOT_STEPS = ['start', 'join', 'models', 'workspace', 'agent'] as const
export type BootTook = Partial<Record<(typeof BOOT_STEPS)[number], number>>
/** A step time a sandbox may claim: an hour at most, a whole number of ms. */
const BOOT_STEP_MAX_MS = 60 * 60_000

/** A sandbox's step times, every one checked; null when none can be read. Its own claims, kept for counting only. */
export function parseBootTook(raw: unknown): BootTook | null {
  if (!isRow(raw)) return null
  const out: Record<string, number> = {}
  for (const step of BOOT_STEPS) {
    const ms = raw[step]
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= BOOT_STEP_MAX_MS) out[step] = Math.round(ms)
  }
  return Object.keys(out).length > 0 ? (out as BootTook) : null
}

/** One sandbox of a host, as its list answers it. */
export interface SandboxRow {
  readonly sandboxId: string
  readonly name: string
  readonly startedAt: number | null
  readonly endAt: number | null
  /** Null while its Cookrew has written nothing yet (still starting). */
  readonly step: SandboxStep | null
  readonly deviceId: string | null
  /** The sandbox's own words, cut to SANDBOX_WORDS_MAX with no control characters. */
  readonly error: string | null
  /** It did not answer the host in time: its step is not known. */
  readonly noAnswer?: true
}

/** The most of a sandbox's own words any screen shows. */
export const SANDBOX_WORDS_MAX = 200

export type SandboxAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string }

/** A sandbox's name and a first task are short lines a person typed. */
export const SANDBOX_NAME_MAX = 60
export const SANDBOX_TASK_MAX = 4000

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
/** A line of text: control characters out (a sandbox writes these, and a screen shows them), trimmed, cut. */
const line = (value: unknown, max = 200): string | null => {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const plain = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return plain === '' ? null : plain.slice(0, max)
}
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const stepOf = (value: unknown): SandboxStep | null => (SANDBOX_STEPS.includes(value as SandboxStep) ? (value as SandboxStep) : null)

/** A boot file as the host wrote it, every field checked; null when it cannot be read. */
export function parseBootFile(raw: unknown): SandboxBootFile | null {
  if (!isRow(raw) || !isRow(raw.host) || !isRow(raw.workspace)) return null
  const name = line(raw.name, SANDBOX_NAME_MAX)
  const hostId = line(raw.host.deviceId, 128)
  const hostName = line(raw.host.name)
  const wsName = line(raw.workspace.name, SANDBOX_NAME_MAX)
  const dir = line(raw.workspace.dir, 400)
  if (!name || !hostId || !hostName || !wsName || !dir || !dir.startsWith('/')) return null
  const model = line(raw.model)
  const agent = isRow(raw.agent) ? agentOf(raw.agent) : null
  // Present but broken is no boot at all (security review M7): a cloud sandbox never falls back to the host's Magpie.
  const cloud = raw.cloud === undefined ? null : isRow(raw.cloud) ? cloudOf(raw.cloud) : null
  if (raw.cloud !== undefined && cloud === null) return null
  return {
    name,
    host: { deviceId: hostId, name: hostName },
    workspace: { name: wsName, dir },
    ...(model ? { model } : {}),
    ...(agent ? { agent } : {}),
    ...(cloud ? { cloud } : {})
  }
}

/** An order id and an account: plain words of at most 64, nothing changed in them (a changed id is another order). */
const exactWord = (value: unknown): string | null =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' && value.length > 0 && value.length <= 64 && !/[\u0000-\u001f\u007f-\u009f\s]/.test(value) ? value : null

function cloudOf(raw: Row): SandboxBootFile['cloud'] | null {
  const orderId = exactWord(raw.orderId)
  const account = exactWord(raw.account)
  return orderId && account ? { orderId, account } : null
}

function agentOf(raw: Row): SandboxBootFile['agent'] | null {
  const preset = line(raw.preset)
  const name = line(raw.name, SANDBOX_NAME_MAX)
  if (!preset || !name) return null
  const firstTask = typeof raw.firstTask === 'string' && raw.firstTask.trim() !== '' ? raw.firstTask.trim().slice(0, SANDBOX_TASK_MAX) : null
  return { preset, name, ...(firstTask ? { firstTask } : {}) }
}

/** A state file as the sandbox wrote it; null when there is none to read. */
export function parseBootState(raw: unknown): SandboxBootState | null {
  if (!isRow(raw)) return null
  const step = stepOf(raw.step)
  const at = time(raw.at)
  if (step === null || at === null) return null
  const deviceId = line(raw.deviceId, 128)
  const workspaceId = line(raw.workspaceId, 128)
  const cardId = line(raw.cardId, 128)
  const error = line(raw.error, SANDBOX_WORDS_MAX)
  const took = parseBootTook(raw.took)
  return {
    step,
    at,
    ...(deviceId ? { deviceId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(cardId ? { cardId } : {}),
    ...(error ? { error } : {}),
    ...(took ? { took } : {})
  }
}

