import type { CookrewApi } from '../api'
import { parseSandboxRows, type SandboxRow } from '../../../shared/sandbox'

/**
 * THE ACCOUNT'S SANDBOX HOSTS, AS THE DEVICES VIEW SHOWS THEM (2026-11-29): this
 * computer over IPC, every other online machine through the call it already
 * makes on another (shared/remote-machine-calls.ts: api/sandboxes and nothing
 * near it). A machine that answers 404, or nothing, makes no sandboxes and is
 * not shown.
 */

export type SandboxApi = Pick<CookrewApi, 'zoomFleetMachines' | 'sandboxList' | 'sandboxCreate' | 'sandboxDestroy' | 'callMachine' | 'sandboxGuests' | 'sandboxSetGuests'>

export interface SandboxHostView {
  /** The registry's id, or LOCAL_HOST for this computer when no account names it. */
  readonly machineId: string
  readonly name: string
  readonly local: boolean
  readonly rows: readonly SandboxRow[]
  /** It makes sandboxes, but could not list them just now. */
  readonly problem: string | null
}

export const LOCAL_HOST = 'local'

export const SANDBOX_HOST_COPY = {
  head: 'Sandboxes',
  lede: 'Sandbox devices run their own Cookrew in a microVM on this computer and use its Magpie.',
  on: (name: string): string => `On ${name}`,
  none: 'None running.',
  create: 'New sandbox',
  creating: 'Starting…',
  remove: 'Remove',
  removing: 'Removing…',
  task: 'First task (optional)',
  unreadable: 'Its sandboxes could not be read just now.',
  failed: 'That did not work. Try again.',
  noAnswer: 'No answer',
  says: (name: string): string => `${name} says:`
} as const

type Answer = { ok: boolean; why?: unknown; reason?: unknown; value?: unknown } | null | undefined

const whyOf = (answer: Answer): string =>
  answer && typeof answer.why === 'string' && answer.why !== '' ? answer.why : SANDBOX_HOST_COPY.failed

async function localHost(api: SandboxApi, name: string, machineId: string): Promise<SandboxHostView | null> {
  if (!api.sandboxList) return null
  const answer = await api.sandboxList().catch(() => null)
  if (answer === null || answer === undefined) return null
  if (!answer.ok) return 'why' in answer ? { machineId, name, local: true, rows: [], problem: whyOf(answer) } : null
  return { machineId, name, local: true, rows: answer.value, problem: null }
}

async function otherHost(api: SandboxApi, machine: { id: string; name: string }): Promise<SandboxHostView | null> {
  if (!api.callMachine) return null
  const answer = await api.callMachine(machine.id, 'GET', 'api/sandboxes').catch(() => null)
  if (answer === null || answer.status === 0 || answer.status === 404 || !('body' in answer)) return null
  const rows = answer.status === 200 ? parseSandboxRows(answer.body) : null
  if (rows !== null) return { machineId: machine.id, name: machine.name, local: false, rows, problem: null }
  // It answered as a host does (owner-only, E2B down): it is one, its list is not to be had.
  return answer.status === 502 ? { machineId: machine.id, name: machine.name, local: false, rows: [], problem: whyOf(answer.body as Answer) } : null
}

/**
 * Every machine that makes sandboxes: this one first. `only` asks just those
 * machine ids again (the ones found last time), so a machine that makes none
 * is not asked every few seconds.
 */
export async function readSandboxHosts(api: SandboxApi, thisName: string, only?: ReadonlySet<string>): Promise<SandboxHostView[]> {
  const listed = api.zoomFleetMachines ? await api.zoomFleetMachines().catch(() => null) : null
  const machines = listed?.ok ? listed.machines : []
  const current = machines.find((m) => m.current)
  // A sandbox device makes none of its own: it can never be a machine.
  const others = machines.filter((m) => !m.current && m.online && !m.sandbox && (only === undefined || only.has(m.id)))
  const found = await Promise.all([localHost(api, current?.name ?? thisName, current?.id ?? LOCAL_HOST), ...others.map((m) => otherHost(api, m))])
  return found.flatMap((host) => (host ? [host] : []))
}

/** A new sandbox on that host; null when it is on its way, else why not. */
export async function createOn(api: SandboxApi, host: SandboxHostView, input: { firstTask?: string }): Promise<string | null> {
  const body = input.firstTask?.trim() ? { firstTask: input.firstTask.trim() } : {}
  if (host.local) {
    const answer = await api.sandboxCreate?.(body).catch(() => null)
    return answer?.ok ? null : whyOf(answer as Answer)
  }
  const answer = await api.callMachine?.(host.machineId, 'POST', 'api/sandboxes', body).catch(() => null)
  return answer && answer.status === 201 ? null : whyOf(answer && 'body' in answer ? (answer.body as Answer) : null)
}

/** That sandbox taken away, its device off the account; null when done, else why not. */
export async function destroyOn(api: SandboxApi, host: SandboxHostView, sandboxId: string): Promise<string | null> {
  if (host.local) {
    const answer = await api.sandboxDestroy?.(sandboxId).catch(() => null)
    return answer?.ok ? null : whyOf(answer as Answer)
  }
  const answer = await api.callMachine?.(host.machineId, 'POST', `api/sandboxes/${encodeURIComponent(sandboxId)}/destroy`).catch(() => null)
  return answer && answer.status === 200 ? null : whyOf(answer && 'body' in answer ? (answer.body as Answer) : null)
}
