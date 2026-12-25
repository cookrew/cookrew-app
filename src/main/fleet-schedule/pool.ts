import {
  busyWhy,
  egressRouteAmong,
  loadOf,
  parsePoolSnapshot,
  place,
  type NodeEgress,
  type PlaceAsk,
  type Placement,
  type PoolSnapshot,
  type ScheduleNode,
  type SchedulePolicy
} from '../../shared/fleet-schedule'
import type { AccountMachine, AccountMachines } from '../../shared/zoom-fleet'
import { catalogOf, type RemoteCall, type RemoteCatalog } from './remote'

/**
 * THE POOL, READ (shared/fleet-schedule.ts decides over it): this machine from its own fleet feed and
 * gauges, every other machine of the account from the feed and the gauges it serves its owner
 * (GET api/fleet, GET api/fleet/gauges), asked with the key this machine holds for it.
 *
 * A machine that does not answer in READ_MS is in the pool with no reading, and takes nothing. With
 * nobody signed in the pool is this machine alone, and says why.
 *
 * THE EGRESS. When the policy names one machine for every placed agent's model calls, each machine
 * is asked which models its own gateway lists: the egress machine reaches its models by their own
 * ids, every other machine by `<the egress machine's name>/<model>`, the Remote magpie provider
 * Cookrew made there (magpie-remote/remotes.ts). A machine that lists no such model cannot send its
 * calls out that way, and is filtered: an agent is never placed where it would spend another door.
 */

/** How long another machine has to say what it holds. */
export const READ_MS = 6_000

export interface PoolDeps {
  /** This machine as the account knows it; `id` null with nobody signed in. */
  self(): { readonly id: string | null; readonly name: string; readonly cpus?: number; readonly sandbox?: boolean }
  /** This machine's fleet snapshot as it serves it (shared/fleet.ts); null before the feed is up. */
  snapshot(): unknown
  /** This machine's gauges; null when they cannot be read. */
  gauges(): Promise<unknown>
  machines(): Promise<AccountMachines>
  /** Another machine's own answer, read with the key held for it; null without one. */
  read(machineId: string, route: 'api/fleet' | 'api/fleet/gauges'): Promise<unknown>
  call: RemoteCall
  /** This machine's gateway: the models it lists and its default; null while it has none. */
  catalog(): RemoteCatalog | null
  /** Why this machine's own switches refuse a route (route/remote-gate.ts); null when they take it. */
  routeRefused?(route: string): string | null
  readonly readMs?: number
}

export interface PoolMachine {
  readonly node: ScheduleNode
  readonly snapshot: PoolSnapshot | null
  readonly appVersion: string | null
}

export interface Pool {
  readonly machines: readonly PoolMachine[]
  /** Why the pool is this machine alone; null when the account's machines were read. */
  readonly alone: string | null
}

/** The id this machine goes by in a pool with nobody signed in. */
export const SELF_ID = '00000000-0000-0000-0000-000000000000'

const ALONE: Record<Exclude<AccountMachines, { ok: true }>['reason'], string> = {
  'signed-out': 'nobody is signed in on this machine (cookrew login), so its other machines are not known',
  unavailable: 'a sandbox is sent work and sends none, so its pool is itself',
  offline: 'cookrew.dev did not answer, so the other machines are not known just now',
  refused: 'cookrew.dev refused the list of machines',
  malformed: 'the list of machines could not be read',
  failed: 'the list of machines could not be asked for'
}

function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

const NOTHING_YET: PoolSnapshot = { machineName: null, appVersion: null, cpus: null, workspaces: [], agents: [] }

const sameName = (workspaces: readonly { readonly name: string }[], name: string | null): boolean =>
  name !== null && workspaces.some((workspace) => workspace.name.trim().toLowerCase() === name.trim().toLowerCase())

async function selfMachine(deps: PoolDeps, workspaceName: string | null): Promise<PoolMachine> {
  const self = deps.self()
  // Before its feed is up this machine runs nothing: read as empty, never as a machine that cannot be read.
  const snapshot = parsePoolSnapshot(deps.snapshot()) ?? NOTHING_YET
  const gauges = await within(deps.gauges(), deps.readMs ?? READ_MS)
  return {
    node: {
      id: (self.id ?? SELF_ID).toLowerCase(),
      name: self.name,
      self: true,
      sandbox: self.sandbox === true,
      online: true,
      load: loadOf(snapshot, gauges),
      cpus: snapshot.cpus ?? self.cpus ?? null,
      sameWorkspace: sameName(snapshot.workspaces, workspaceName)
    },
    snapshot,
    appVersion: snapshot.appVersion
  }
}

async function otherMachine(deps: PoolDeps, machine: AccountMachine, workspaceName: string | null): Promise<PoolMachine> {
  const ms = deps.readMs ?? READ_MS
  const [fleet, gauges] = machine.online
    ? await Promise.all([within(deps.read(machine.id, 'api/fleet'), ms), within(deps.read(machine.id, 'api/fleet/gauges'), ms)])
    : [null, null]
  const snapshot = parsePoolSnapshot(fleet)
  return {
    node: {
      id: machine.id.toLowerCase(),
      name: machine.name,
      self: false,
      sandbox: machine.sandbox !== undefined,
      online: machine.online,
      load: snapshot === null ? null : loadOf(snapshot, gauges),
      cpus: snapshot?.cpus ?? machine.profile?.cpus ?? null,
      sameWorkspace: snapshot !== null ? sameName(snapshot.workspaces, workspaceName) : sameName(machine.workspaces, workspaceName)
    },
    snapshot,
    appVersion: snapshot?.appVersion ?? machine.appVersion
  }
}

/**
 * Each machine's way out through the egress machine. One read of a gateway per machine that has a
 * reading, the egress machine's first: its default is the model when the policy names none.
 */
async function withEgress(deps: PoolDeps, machines: readonly PoolMachine[], policy: SchedulePolicy): Promise<PoolMachine[]> {
  const egress = policy.egress
  if (egress === null) return [...machines]
  const all = (verdict: NodeEgress): PoolMachine[] => machines.map((machine) => ({ ...machine, node: { ...machine.node, egress: verdict } }))
  const exit = machines.find((machine) => machine.node.id === egress.machineId) ?? null
  if (exit === null) return all({ ok: false, why: 'the egress machine is no longer one of this account (cookrew fleet egress off, or name another)' })
  const ms = deps.readMs ?? READ_MS
  const catalog = (machine: PoolMachine): Promise<RemoteCatalog | null> =>
    machine.node.self ? Promise.resolve(deps.catalog()) : machine.node.load === null ? Promise.resolve(null) : within(catalogOf(deps.call, machine.node.id), ms)
  const exitCatalog = await catalog(exit)
  if (exitCatalog === null) return all({ ok: false, why: `the egress machine (${exit.node.name}) did not say which models it serves` })
  const model = egress.model ?? exitCatalog.defaultModel
  if (model !== null && !exitCatalog.models.includes(model)) return all({ ok: false, why: `the egress machine (${exit.node.name}) lists no model ${model}` })
  return Promise.all(
    machines.map(async (machine) => {
      const verdict = async (): Promise<NodeEgress> => {
        if (machine === exit) return { ok: true, route: model }
        if (model === null) return { ok: false, why: `the egress machine (${exit.node.name}) has no default model; name one: cookrew fleet egress "${exit.node.name}" <model>` }
        if (machine.node.load === null) return { ok: false, why: 'its agents could not be read' }
        const own = await catalog(machine)
        if (own === null) return { ok: false, why: 'it did not say which models it serves' }
        const route = egressRouteAmong(own.models, exit.node.name, model)
        if (route === null) return { ok: false, why: `its gateway does not reach ${model} on ${exit.node.name} (Routing › Your other computers connects it)` }
        const refused = machine.node.self ? (deps.routeRefused?.(route) ?? null) : null
        return refused === null ? { ok: true, route } : { ok: false, why: refused }
      }
      return { ...machine, node: { ...machine.node, egress: await verdict() } }
    })
  )
}

/** Every machine of the account as the pool sees it now, this machine first. */
export async function readPool(deps: PoolDeps, policy: SchedulePolicy, workspaceName: string | null = null): Promise<Pool> {
  const [self, account] = await Promise.all([selfMachine(deps, workspaceName), deps.machines().catch((): AccountMachines => ({ ok: false, reason: 'failed' }))])
  if (!account.ok) return { machines: await withEgress(deps, [self], policy), alone: ALONE[account.reason] }
  const others = await Promise.all(account.machines.filter((machine) => !machine.current && machine.id.toLowerCase() !== self.node.id).map((machine) => otherMachine(deps, machine, workspaceName)))
  return { machines: await withEgress(deps, [self, ...others], policy), alone: null }
}

export interface Placed {
  readonly placement: Placement
  /** The whole pool when it was read; this machine alone when it was taken without asking the others. */
  readonly pool: Pool
}

/**
 * One machine for one new agent. THIS MACHINE FIRST, WITHOUT A WORD TO THE OTHERS: while it is idle
 * and the policy would take it, nothing is read off the network, so a recruit on an idle machine
 * costs what it always did. Only a busy machine (or a policy that looks elsewhere first) reads the pool.
 */
export async function placeAgent(deps: PoolDeps, policy: SchedulePolicy, ask: PlaceAsk, workspaceName: string | null = null): Promise<Placed> {
  const selfFirst = ask.kind === 'here' || (ask.kind === 'auto' && (policy.placement === 'local' || (policy.sandbox !== 'prefer' && policy.sandbox !== 'only')))
  // An egress on another machine is read off that machine: the whole pool, then.
  const selfAlone = policy.egress === null || policy.egress.machineId === (deps.self().id ?? SELF_ID).toLowerCase()
  if (selfFirst && selfAlone) {
    const self = await selfMachine(deps, workspaceName)
    const [alone] = await withEgress(deps, [self], policy)
    const placement = place([alone.node], policy, ask)
    const settled = ask.kind === 'here' || policy.placement === 'local' || (placement.ok && busyWhy(alone.node, policy) === null)
    if (settled) return { placement, pool: { machines: [alone], alone: null } }
  }
  const pool = await readPool(deps, policy, workspaceName)
  return { placement: place(pool.machines.map((machine) => machine.node), policy, ask), pool }
}
