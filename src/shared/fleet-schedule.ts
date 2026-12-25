import { memoryTone, parseMachineGauges, type GaugeTone } from './machine-gauges'

/**
 * THE ACCOUNT'S MACHINES AS ONE POOL (owner 2026-12-25: devices are compute, and every workspace's
 * agents are scheduled as one). A new agent is PLACED: on this machine while it is idle, on another
 * idle machine of the account when it is busy. Kubernetes' scheduler in small: a FILTER says which
 * machines can take it at all, a SCORE orders the ones that can, and one is picked. No queue, no
 * preemption, no rebalancing: an agent stays where it was put.
 *
 *   filter   online and readable, not cordoned, a sandbox only where the policy takes sandboxes,
 *            and able to send its model calls out through the egress machine when one is set
 *   busy     working agents at its seats, its CPU pegged, or its memory hot (shared/machine-gauges.ts)
 *   score    0 to 100: free seats 50, free CPU 30, memory 20
 *   pick     this machine while it is idle; else the idle machine with the best score, one holding
 *            the asker's workspace first; else, every machine busy, the best score (this machine on
 *            a tie). `sandbox prefer` puts idle sandboxes ahead of all of that.
 *
 * Pure: main reads the pool (main/fleet-schedule/pool.ts) and this decides.
 */

export const SANDBOX_MODES = ['never', 'fallback', 'prefer', 'only'] as const
/**
 * never     a sandbox device takes nothing (the default: a sandbox costs money while it runs)
 * fallback  an idle sandbox is taken when no computer is idle
 * prefer    an idle sandbox is taken first, ahead of this machine
 * only      nothing but sandboxes takes a placed agent
 */
export type SandboxMode = (typeof SANDBOX_MODES)[number]

export const PLACEMENTS = ['auto', 'local'] as const
/** auto: the pool decides. local: every new agent stays on the machine that asked, as before. */
export type PlacementMode = (typeof PLACEMENTS)[number]

/** The machine every placed agent's model calls leave through, and the model asked of it. */
export interface EgressPolicy {
  readonly machineId: string
  /** A model id as that machine's own gateway lists it; null = that machine's default route. */
  readonly model: string | null
}

export interface SchedulePolicy {
  readonly placement: PlacementMode
  /** Working agents at or over which a machine is busy; null = by its CPUs (seatsOf). */
  readonly busyAgents: number | null
  /** CPU percent at or over which a machine is busy. */
  readonly busyCpu: number
  readonly sandbox: SandboxMode
  /** Machines that take nothing new, by id. An agent asked onto one by name still goes there. */
  readonly cordoned: readonly string[]
  readonly egress: EgressPolicy | null
}

export const DEFAULT_POLICY: SchedulePolicy = { placement: 'auto', busyAgents: null, busyCpu: 85, sandbox: 'never', cordoned: [], egress: null }

export const BUSY_AGENTS_MAX = 64
const MACHINE_ID = /^[0-9a-f-]{36}$/i
/** A gateway model id: one shell word (shared/model-pick.ts · ROUTE_ID). */
export const EGRESS_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*\/[A-Za-z0-9._:/@+-]+$/

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function parseEgress(raw: unknown): EgressPolicy | null {
  if (!isRow(raw) || typeof raw.machineId !== 'string' || !MACHINE_ID.test(raw.machineId)) return null
  const model = typeof raw.model === 'string' && raw.model.length <= 200 && EGRESS_MODEL.test(raw.model) ? raw.model : null
  return { machineId: raw.machineId.toLowerCase(), model }
}

/** A policy as it was saved, every field checked: a field that cannot be read is its default. */
export function parsePolicy(raw: unknown): SchedulePolicy {
  if (!isRow(raw)) return DEFAULT_POLICY
  const busyAgents = raw.busyAgents
  const busyCpu = raw.busyCpu
  return {
    placement: PLACEMENTS.includes(raw.placement as PlacementMode) ? (raw.placement as PlacementMode) : DEFAULT_POLICY.placement,
    busyAgents: typeof busyAgents === 'number' && Number.isInteger(busyAgents) && busyAgents >= 1 && busyAgents <= BUSY_AGENTS_MAX ? busyAgents : null,
    busyCpu: typeof busyCpu === 'number' && Number.isFinite(busyCpu) && busyCpu >= 10 && busyCpu <= 100 ? busyCpu : DEFAULT_POLICY.busyCpu,
    sandbox: SANDBOX_MODES.includes(raw.sandbox as SandboxMode) ? (raw.sandbox as SandboxMode) : DEFAULT_POLICY.sandbox,
    cordoned: Array.isArray(raw.cordoned)
      ? [...new Set(raw.cordoned.filter((id): id is string => typeof id === 'string' && MACHINE_ID.test(id)).map((id) => id.toLowerCase()))].slice(0, 64)
      : [],
    egress: parseEgress(raw.egress)
  }
}

// ── what a machine says about itself, read loosely ──────────────────────────
//
// Another machine's fleet feed (shared/fleet.ts · FleetSnapshot) arrives as JSON from a version this
// one does not choose. Only what placing and addressing need is kept, each field checked.

export interface PoolAgent {
  readonly id: string
  readonly name: string
  readonly phase: string
  readonly harness: string
  readonly task: string | null
  readonly workspaceId: string
  readonly workspaceName: string
}

export interface PoolSnapshot {
  readonly machineName: string | null
  readonly appVersion: string | null
  readonly cpus: number | null
  readonly workspaces: readonly { readonly id: string; readonly name: string; readonly focused: boolean; readonly served: boolean }[]
  readonly agents: readonly PoolAgent[]
}

const word = (value: unknown, max = 200): string | null => (typeof value === 'string' && value.trim() !== '' ? value.slice(0, max) : null)
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** A fleet snapshot cut to what the pool reads; null when it is not one. */
export function parsePoolSnapshot(raw: unknown): PoolSnapshot | null {
  if (!isRow(raw) || !Array.isArray(raw.workspaces)) return null
  const machine = isRow(raw.machine) ? raw.machine : {}
  const profile = isRow(machine.profile) ? machine.profile : {}
  const workspaces: { id: string; name: string; focused: boolean; served: boolean }[] = []
  const agents: PoolAgent[] = []
  for (const entry of raw.workspaces) {
    if (!isRow(entry)) continue
    const id = word(entry.id)
    const name = word(entry.name)
    if (id === null || name === null) continue
    workspaces.push({ id, name, focused: entry.state === 'focused', served: entry.served === true })
    for (const one of Array.isArray(entry.agents) ? entry.agents : []) {
      if (!isRow(one)) continue
      const agentId = word(one.id)
      const agentName = word(one.name)
      if (agentId === null || agentName === null || !AGENT_ID.test(agentId)) continue
      agents.push({ id: agentId, name: agentName, phase: word(one.phase, 20) ?? 'offline', harness: word(one.harness, 40) ?? 'other', task: word(one.task), workspaceId: id, workspaceName: name })
    }
  }
  const cpus = profile.cpus
  return {
    machineName: word(machine.name),
    appVersion: word(machine.appVersion, 40),
    cpus: typeof cpus === 'number' && Number.isFinite(cpus) && cpus >= 1 ? cpus : null,
    workspaces,
    agents
  }
}

export interface NodeLoad {
  readonly agents: number
  /** In a turn right now: the ones that spend the machine. */
  readonly working: number
  /** Stopped on a question for a person: they hold memory, not CPU. */
  readonly waiting: number
  readonly cpuPercent: number | null
  readonly memory: GaugeTone | null
}

/** A machine's load from its fleet snapshot and its gauges (either as it sent it; null gauges = no reading). */
export function loadOf(snapshot: PoolSnapshot, gauges: unknown): NodeLoad {
  const reading = parseMachineGauges(gauges)
  return {
    agents: snapshot.agents.length,
    working: snapshot.agents.filter((agent) => agent.phase === 'thinking').length,
    waiting: snapshot.agents.filter((agent) => agent.phase === 'waiting').length,
    cpuPercent: reading?.cpuPercent ?? null,
    memory: reading?.memory ? memoryTone(reading.memory) : null
  }
}

// ── the pool ────────────────────────────────────────────────────────────────

/** Whether a machine can send its model calls out through the egress machine, and by which route. */
export type NodeEgress = { readonly ok: true; readonly route: string | null } | { readonly ok: false; readonly why: string }

export interface ScheduleNode {
  readonly id: string
  readonly name: string
  /** The machine that is asking. */
  readonly self: boolean
  /** A sandbox device of the account (shared/zoom-fleet.ts · SandboxMark). */
  readonly sandbox: boolean
  readonly online: boolean
  /** Null: its fleet could not be read (no key for it yet, a version with no feed, nothing answered). */
  readonly load: NodeLoad | null
  readonly cpus: number | null
  /** It holds a workspace of the asker's workspace's name. */
  readonly sameWorkspace: boolean
  /** Absent while no egress is set. */
  readonly egress?: NodeEgress
}

/** How many agents a machine works at once before it is busy: the policy's number, else half its CPUs, 2 to 8. */
export function seatsOf(node: Pick<ScheduleNode, 'cpus'>, policy: Pick<SchedulePolicy, 'busyAgents'>): number {
  if (policy.busyAgents !== null) return policy.busyAgents
  return node.cpus === null ? 4 : Math.max(2, Math.min(8, Math.floor(node.cpus / 2)))
}

/** Why a machine is busy, in a few words; null while it is idle. A machine with no reading is not called busy. */
export function busyWhy(node: ScheduleNode, policy: SchedulePolicy): string | null {
  const load = node.load
  if (load === null) return null
  const seats = seatsOf(node, policy)
  if (load.working >= seats) return `${load.working} of ${seats} agents working`
  if (load.cpuPercent !== null && load.cpuPercent >= policy.busyCpu) return `CPU ${Math.round(load.cpuPercent)}%`
  if (load.memory === 'hot') return 'memory is out'
  return null
}

/** A machine's load in the words a list shows. */
export function loadWords(node: ScheduleNode, policy: SchedulePolicy): string {
  const load = node.load
  if (load === null) return 'no reading'
  const parts = [`${load.working} of ${seatsOf(node, policy)} agents working`]
  if (load.waiting > 0) parts.push(`${load.waiting} waiting on a person`)
  if (load.cpuPercent !== null) parts.push(`CPU ${Math.round(load.cpuPercent)}%`)
  if (load.memory !== null && load.memory !== 'calm') parts.push(load.memory === 'hot' ? 'memory out' : 'memory tight')
  return parts.join(', ')
}

/**
 * Why a machine can take nothing placed by the pool; null when it can. `named` is a machine the
 * caller asked for by name: a cordon and the sandbox rule are the pool's, and do not bind a person's
 * own choice (as a pod with a nodeName skips the scheduler).
 */
export function unfitWhy(node: ScheduleNode, policy: SchedulePolicy, named = false): string | null {
  if (!node.online && !node.self) return 'offline'
  if (node.load === null) return 'its agents could not be read'
  if (node.egress && !node.egress.ok) return node.egress.why
  if (named) return null
  if (policy.cordoned.includes(node.id.toLowerCase())) return 'cordoned'
  if (node.sandbox && policy.sandbox === 'never') return 'a sandbox, and the policy takes none'
  if (!node.sandbox && policy.sandbox === 'only') return 'not a sandbox, and the policy takes only sandboxes'
  return null
}

const MEMORY_SHARE: Record<GaugeTone, number> = { calm: 1, warn: 0.5, hot: 0 }

/** 0 to 100, higher is freer: free seats 50, free CPU 30, memory 20. A gauge with no reading counts as half. */
export function scoreNode(node: ScheduleNode, policy: SchedulePolicy): number {
  const load = node.load
  if (load === null) return 0
  const seats = Math.max(0, 1 - load.working / seatsOf(node, policy))
  const cpu = load.cpuPercent === null ? 0.5 : Math.max(0, 1 - load.cpuPercent / 100)
  const memory = load.memory === null ? 0.5 : MEMORY_SHARE[load.memory]
  return Math.round(seats * 50 + cpu * 30 + memory * 20)
}

/** Where the caller asked for: the pool's choice, the asking machine, or one machine by id. */
export type PlaceAsk = { readonly kind: 'auto' } | { readonly kind: 'here' } | { readonly kind: 'machine'; readonly id: string }

export interface Ranked {
  readonly node: ScheduleNode
  readonly score: number
  /** Null while idle. */
  readonly busy: string | null
}

export interface Unfit {
  readonly node: ScheduleNode
  readonly why: string
}

export type Placement =
  | { readonly ok: true; readonly node: ScheduleNode; readonly score: number; readonly why: string; readonly ranked: readonly Ranked[]; readonly unfit: readonly Unfit[] }
  | { readonly ok: false; readonly why: string; readonly unfit: readonly Unfit[] }

/** Why an idle machine keeps its own new agent: the one placement that is no news to whoever asked. */
export const WHY_IDLE_HERE = 'this machine is idle'

/** Lower is taken first among idle machines. */
function tierOf(node: ScheduleNode, policy: SchedulePolicy): number {
  if (policy.sandbox === 'prefer') return node.sandbox ? 0 : node.self ? 1 : node.sameWorkspace ? 2 : 3
  if (node.self) return 0
  if (node.sandbox) return 3
  return node.sameWorkspace ? 1 : 2
}

const unfitWords = (unfit: readonly Unfit[]): string => unfit.map((one) => `${one.node.name}: ${one.why}`).join('; ')

const named = (node: ScheduleNode): string => (node.self ? 'this machine' : node.name)

/** One machine for one new agent, and why; or why none can take it. */
export function place(nodes: readonly ScheduleNode[], policy: SchedulePolicy, ask: PlaceAsk = { kind: 'auto' }): Placement {
  const self = nodes.find((node) => node.self) ?? null
  if (ask.kind !== 'auto' || policy.placement === 'local') {
    const wanted = ask.kind === 'machine' ? (nodes.find((node) => node.id.toLowerCase() === ask.id.toLowerCase()) ?? null) : self
    if (wanted === null) return { ok: false, why: ask.kind === 'machine' ? 'That machine is not one of this account.' : 'This machine could not be read.', unfit: [] }
    const why = unfitWhy(wanted, policy, true)
    if (why !== null) return { ok: false, why: `${wanted.self ? 'This machine' : wanted.name} cannot take it: ${why}.`, unfit: [{ node: wanted, why }] }
    const busy = busyWhy(wanted, policy)
    const reason = ask.kind === 'auto' ? 'placement is local' : 'asked for by name'
    return { ok: true, node: wanted, score: scoreNode(wanted, policy), why: busy === null ? reason : `${reason}; it is busy (${busy})`, ranked: [{ node: wanted, score: scoreNode(wanted, policy), busy }], unfit: [] }
  }

  const unfit: Unfit[] = []
  const ranked: Ranked[] = []
  for (const node of nodes) {
    const why = unfitWhy(node, policy)
    if (why !== null) unfit.push({ node, why })
    else ranked.push({ node, score: scoreNode(node, policy), busy: busyWhy(node, policy) })
  }
  if (ranked.length === 0) {
    return { ok: false, why: `None of the ${nodes.length} machine${nodes.length === 1 ? '' : 's'} of this account can take it (${unfitWords(unfit)}).`, unfit }
  }
  // Idle first, then by tier, then the freer one; this machine on a tie, then by name so the order is one order.
  ranked.sort(
    (a, b) =>
      Number(a.busy !== null) - Number(b.busy !== null) ||
      (a.busy === null ? tierOf(a.node, policy) - tierOf(b.node, policy) : 0) ||
      b.score - a.score ||
      Number(b.node.self) - Number(a.node.self) ||
      a.node.name.localeCompare(b.node.name)
  )
  const [first] = ranked
  const selfRank = self === null ? null : (ranked.find((one) => one.node.self) ?? null)
  let why: string
  if (first.busy !== null) why = `every machine is busy; ${named(first.node)} is the least loaded (${first.busy})`
  else if (first.node.self) why = WHY_IDLE_HERE
  else if (selfRank?.busy) why = `this machine is busy (${selfRank.busy}); ${first.node.name} is idle`
  else if (selfRank === null) why = `this machine takes nothing (${unfit.find((one) => one.node.self)?.why ?? 'not in the pool'}); ${first.node.name} is idle`
  else why = `${first.node.name} is an idle sandbox, and the policy prefers sandboxes`
  return { ok: true, node: first.node, score: first.score, why, ranked, unfit }
}

// ── a machine by the name a person types ────────────────────────────────────

/** `--on` words that mean the asking machine and the pool's own choice. */
export const ON_HERE = ['here', 'local', 'this']
export const ON_AUTO = ['auto', 'any']

/**
 * A machine by its name (any case), its id, or the start of either when only one fits
 * (main/ftp/ftp-door.ts · machineNamed reads a name the same way). Throws a sentence.
 */
export function nodeNamed<T extends { readonly id: string; readonly name: string }>(nodes: readonly T[], typed: string): T {
  const wanted = typed.trim().toLowerCase()
  const exact = nodes.filter((node) => node.name.toLowerCase() === wanted || node.id.toLowerCase() === wanted)
  if (exact.length === 1) return exact[0]
  const starts = exact.length > 1 ? exact : nodes.filter((node) => node.name.toLowerCase().startsWith(wanted) || node.id.toLowerCase().startsWith(wanted))
  if (wanted !== '' && starts.length === 1) return starts[0]
  const names = nodes.map((node) => node.name).join(', ') || 'none'
  throw new Error(
    wanted !== '' && starts.length > 1
      ? `"${typed}" fits more than one machine: ${starts.map((node) => `${node.name} (${node.id.slice(0, 8)})`).join(', ')}. Say more of its name, or its id.`
      : `No machine of this account is called "${typed}". Machines: ${names}.`
  )
}

/**
 * The id a machine's gateway gives another machine's Magpie: its name as a provider id
 * (main/magpie-remote/remotes.ts · providerIdFor makes it; a second machine of one name gets `-2`).
 */
export function egressProviderBase(machineName: string): string {
  const base =
    machineName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'remote'
  return base === 'group' ? 'group-computer' : base
}

/**
 * The route a machine reaches `model` of the egress machine by, among the models its own gateway
 * lists: `<provider>/<model>`, the provider being the egress machine's name. Null when it lists none,
 * or more than one that could be it (two machines of one name): never a guess.
 */
export function egressRouteAmong(catalog: readonly string[], egressName: string, model: string): string | null {
  const base = egressProviderBase(egressName)
  const exact = `${base}/${model}`
  if (catalog.includes(exact)) return exact
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const numbered = new RegExp(`^${escaped}-\\d{1,3}/`)
  const fits = catalog.filter((id) => numbered.test(id) && id.slice(id.indexOf('/') + 1) === model)
  return fits.length === 1 ? fits[0] : null
}
