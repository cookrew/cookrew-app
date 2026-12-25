import {
  BUSY_AGENTS_MAX,
  busyWhy,
  EGRESS_MODEL,
  loadWords,
  nodeNamed,
  ON_AUTO,
  ON_HERE,
  place,
  PLACEMENTS,
  SANDBOX_MODES,
  scoreNode,
  unfitWhy,
  WHY_IDLE_HERE,
  type PlaceAsk,
  type PlacementMode,
  type SandboxMode,
  type SchedulePolicy
} from '../../shared/fleet-schedule'
import { signPrompt } from '../../shared/ask-sender'
import type { CliRequest } from '../../shared/model'
import { placeAgent, readPool, type Pool, type PoolDeps, type PoolMachine } from './pool'
import { cardRouteOf, catalogOf, dispatchOf, dispatchTo, ENDED, makeAgent, replyOf, type RemoteDispatch } from './remote'
import type { PlacedAgent, PlacedStore, PolicyStore } from './stores'

/**
 * `cookrew fleet …`, AND WHAT `cookrew recruit` AND `cookrew ask` DO ACROSS MACHINES
 * (shared/fleet-schedule.ts states the rule; owner 2026-12-25).
 *
 *   cookrew fleet                         every machine of the account as the pool sees it, and where a new agent would go
 *   cookrew fleet agents                  every agent on every machine
 *   cookrew fleet policy [set <key> <v>]  placement auto|local · busy-agents <n>|auto · busy-cpu <percent> · sandbox never|fallback|prefer|only
 *   cookrew fleet cordon|uncordon <machine>
 *   cookrew fleet egress [<machine> [<model>] | off]   one machine every placed agent's model calls leave through
 *   cookrew recruit … --on <machine>|here|auto        where the new agent is made (auto: the pool decides)
 *   cookrew ask "Agent" "…" --on <machine>            an agent of another machine, by name or id
 *
 * An agent made on another machine is that machine's card: it works in that machine's folders and
 * is seen on that machine's canvas. Here it is remembered by its id (stores.ts), so its recruiter
 * can ask it by the name it was told even after that machine named it better.
 */

export const FLEET_USAGE =
  'usage: cookrew fleet [status] | agents | policy [set placement|busy-agents|busy-cpu|sandbox <value>] | cordon <machine> | uncordon <machine> | egress [<machine> [<model>] | off]'

/** How often a dispatch on another machine is asked about while someone waits on it. */
const POLL_MS = 2_000
/** How long an ask waits on another machine before it hands back the dispatch id instead. */
const WAIT_MS = 60 * 60_000
/** How long a report is owed for: a dispatch that has not ended by then is said to be still running. */
const REPORT_MS = 6 * 60 * 60_000
const REPORT_REPLY_MAX = 600
/** Asks remembered for `cookrew dispatch <id>`: the newest. Kept in memory, as a tell is. */
const ASKS_MAX = 500

export interface FleetScheduleDeps extends PoolDeps {
  readonly policy: PolicyStore
  readonly placed: PlacedStore
  /** One message to a card here once it is at rest (socket-server.ts · tellAgent); false when there is nobody to tell. */
  tell?(cardId: string, key: string, text: string): boolean
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly pollMs?: number
  readonly waitMs?: number
  readonly reportMs?: number
}

/** Who asked, as the socket server knows it: a card of this machine, or a plain shell on it. */
export interface FleetCaller {
  /** Null for a plain shell. */
  readonly cardId: string | null
  readonly name: string
  readonly workspaceName: string | null
}

export interface RemoteTarget {
  readonly machineId: string
  readonly machineName: string
  readonly agentId: string
  readonly agentName: string
}

export type RecruitPlace =
  // `news`: the pool looked past this machine and still chose it (every machine busy, no other fit): worth a line to the recruiter.
  | { readonly where: 'here'; readonly route: string | null; readonly why: string; readonly news: boolean }
  | { readonly where: 'there'; readonly machine: PoolMachine; readonly route: string | null; readonly why: string }

export interface FleetSchedule {
  cmd(request: CliRequest, caller: FleetCaller): Promise<string>
  /** Where a recruit goes. `localOnly`: why it can only be made here (a folder, a command or a role of this machine); null otherwise. */
  placeRecruit(input: { on: string | undefined; localOnly: string | null; caller: FleetCaller }): Promise<RecruitPlace>
  /** Makes the agent on that machine; the lines the recruiter reads. */
  recruitThere(input: { machine: PoolMachine; route: string | null; why: string; name: string; autoName: boolean; preset: string; prompt: string; caller: FleetCaller }): Promise<string>
  /** An agent of another machine by its name or id; null when no machine has one. Throws when more than one fits. */
  findAgent(input: { name: string; on: string | undefined; caller: FleetCaller }): Promise<RemoteTarget | null>
  ask(input: { target: RemoteTarget; text: string; wait: boolean; report: boolean; caller: FleetCaller }): Promise<string>
  /** A dispatch this machine sent to another one, in `cookrew dispatch`'s words; null when it is not one of those. */
  dispatch(dispatchId: string): Promise<string | null>
  /** The agents a card here placed on other machines. */
  placedBy(cardId: string): readonly PlacedAgent[]
}

interface SentAsk extends RemoteTarget {
  readonly dispatchId: string
  readonly at: number
}

const sleepFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

const onHere = (typed: string): boolean => ON_HERE.includes(typed.trim().toLowerCase())
const onAuto = (typed: string): boolean => ON_AUTO.includes(typed.trim().toLowerCase())

function policyWords(policy: SchedulePolicy, pool: Pool | null): string {
  const nameOf = (id: string): string => pool?.machines.find((machine) => machine.node.id === id)?.node.name ?? id.slice(0, 8)
  const busy = policy.busyAgents === null ? 'half its CPUs in working agents (2 to 8)' : `${policy.busyAgents} working agent${policy.busyAgents === 1 ? '' : 's'}`
  const parts = [
    `placement ${policy.placement}`,
    `busy at ${busy} or CPU ${policy.busyCpu}%`,
    `sandbox ${policy.sandbox}`,
    `egress ${policy.egress === null ? 'none (each machine its own models)' : `${nameOf(policy.egress.machineId)}${policy.egress.model ? ` · ${policy.egress.model}` : ' · its default model'}`}`
  ]
  if (policy.cordoned.length > 0) parts.push(`cordoned: ${policy.cordoned.map(nameOf).join(', ')}`)
  return parts.join(' · ')
}

function machineLine(machine: PoolMachine, policy: SchedulePolicy, chosen: boolean): string {
  const { node } = machine
  const tags = [node.self ? 'this machine' : null, node.sandbox ? 'sandbox' : null].filter(Boolean).join(', ')
  const head = `${chosen ? '*' : ' '} ${node.name}${tags ? ` (${tags})` : ''}`
  // Placement local is this machine and no other: a cordon and the sandbox rule are the pool's, and the pool is off.
  const local = policy.placement === 'local'
  const unfit = local && !node.self ? 'placement is local' : unfitWhy(node, policy, local)
  if (unfit !== null) return `${head} — takes nothing: ${unfit}`
  const busy = busyWhy(node, policy)
  const egress = node.egress?.ok ? ` · models by ${node.egress.route ?? 'its default'}` : ''
  return `${head} — ${busy === null ? 'idle' : 'busy'} · ${loadWords(node, policy)} · score ${scoreNode(node, policy)}${egress}`
}

export function createFleetSchedule(deps: FleetScheduleDeps): FleetSchedule {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? sleepFor
  const asks = new Map<string, SentAsk>()

  /** Who the words are from, as the agent on the other machine reads it: the card and its machine. */
  const sender = (caller: FleetCaller): string => `${caller.name} on ${deps.self().name}`

  const remember = (ask: SentAsk): void => {
    asks.set(ask.dispatchId, ask)
    while (asks.size > ASKS_MAX) asks.delete(asks.keys().next().value as string)
  }

  // ── cookrew fleet ──

  async function status(caller: FleetCaller): Promise<string> {
    const policy = deps.policy.read()
    const pool = await readPool(deps, policy, caller.workspaceName)
    const placement = place(pool.machines.map((machine) => machine.node), policy)
    const chosenId = placement.ok ? placement.node.id : null
    const lines = [`The account's machines, as one pool (${pool.machines.length}):`, ...pool.machines.map((machine) => machineLine(machine, policy, machine.node.id === chosenId))]
    if (pool.alone !== null) lines.push(`Only this machine: ${pool.alone}.`)
    lines.push(
      placement.ok ? `A new agent goes to: ${placement.node.self ? 'this machine' : placement.node.name} (${placement.why}).` : `A new agent goes nowhere: ${placement.why}`,
      `Policy: ${policyWords(policy, pool)}`
    )
    return lines.join('\n')
  }

  async function agents(caller: FleetCaller): Promise<string> {
    const policy = deps.policy.read()
    const pool = await readPool(deps, policy, caller.workspaceName)
    const mine = new Set(deps.placed.list().map((one) => `${one.machineId}/${one.agentId}`))
    const lines: string[] = []
    for (const machine of pool.machines) {
      const { node, snapshot } = machine
      lines.push(`${node.name}${node.self ? ' (this machine)' : ''}${node.sandbox ? ' (sandbox)' : ''}:`)
      if (snapshot === null) {
        lines.push(`  ${node.online ? 'its agents could not be read' : 'offline'}`)
        continue
      }
      if (snapshot.agents.length === 0) lines.push('  no agents')
      for (const workspace of snapshot.workspaces) {
        const held = snapshot.agents.filter((agent) => agent.workspaceId === workspace.id)
        if (held.length === 0) continue
        lines.push(`  ${workspace.name}`)
        for (const agent of held) {
          const placedHere = mine.has(`${node.id}/${agent.id}`) ? ' · placed from this machine' : ''
          lines.push(`    - "${agent.name}" (${agent.harness}) ${agent.phase}${agent.task ? ` — ${agent.task}` : ''}${placedHere}`)
        }
      }
    }
    if (pool.alone !== null) lines.push(`Only this machine: ${pool.alone}.`)
    lines.push('Ask one on another machine with: cookrew ask "<name>" "…" --on "<machine>"')
    return lines.join('\n')
  }

  function setPolicy(key: string | undefined, value: string | undefined): string {
    const policy = deps.policy.read()
    if (key === undefined || value === undefined) throw new Error(FLEET_USAGE)
    let next: SchedulePolicy
    switch (key) {
      case 'placement':
        if (!PLACEMENTS.includes(value as PlacementMode)) throw new Error(`placement is one of: ${PLACEMENTS.join(', ')}.`)
        next = { ...policy, placement: value as PlacementMode }
        break
      case 'sandbox':
        if (!SANDBOX_MODES.includes(value as SandboxMode)) throw new Error(`sandbox is one of: ${SANDBOX_MODES.join(', ')}.`)
        next = { ...policy, sandbox: value as SandboxMode }
        break
      case 'busy-agents': {
        const count = value === 'auto' ? null : Number(value)
        if (count !== null && (!Number.isInteger(count) || count < 1 || count > BUSY_AGENTS_MAX)) throw new Error(`busy-agents is a whole number from 1 to ${BUSY_AGENTS_MAX}, or auto (half a machine's CPUs).`)
        next = { ...policy, busyAgents: count }
        break
      }
      case 'busy-cpu': {
        const percent = Number(value)
        if (!Number.isFinite(percent) || percent < 10 || percent > 100) throw new Error('busy-cpu is a percent from 10 to 100.')
        next = { ...policy, busyCpu: percent }
        break
      }
      default:
        throw new Error(`No policy setting is called "${key}". Settings: placement, busy-agents, busy-cpu, sandbox.`)
    }
    deps.policy.write(next)
    return `Saved. Policy: ${policyWords(next, null)}`
  }

  async function cordon(typed: string | undefined, on: boolean, caller: FleetCaller): Promise<string> {
    if (typed === undefined) throw new Error(FLEET_USAGE)
    const policy = deps.policy.read()
    const pool = await readPool(deps, { ...policy, egress: null }, caller.workspaceName)
    const node = nodeNamed(pool.machines.map((machine) => machine.node), onHere(typed) ? (pool.machines.find((machine) => machine.node.self)?.node.name ?? typed) : typed)
    const cordoned = policy.cordoned.filter((id) => id !== node.id)
    deps.policy.write({ ...policy, cordoned: on ? [...cordoned, node.id] : cordoned })
    return on
      ? `${node.name} is cordoned: the pool places nothing new on it. Its agents go on, and an agent asked onto it by name (--on) still goes there. Undo: cookrew fleet uncordon "${node.name}"`
      : `${node.name} takes new agents again.`
  }

  async function egress(args: readonly string[], caller: FleetCaller): Promise<string> {
    const policy = deps.policy.read()
    const [typed, model] = args
    if (args.length > 2) throw new Error(FLEET_USAGE)
    if (typed !== undefined && typed.toLowerCase() === 'off') {
      deps.policy.write({ ...policy, egress: null })
      return 'Egress is off: each machine uses its own models again.'
    }
    if (typed === undefined) {
      if (policy.egress === null) return 'No egress machine is set: each machine uses its own models. Set one: cookrew fleet egress "<machine>" [<model>]'
      return egressView(policy, caller)
    }
    if (model !== undefined && (model.length > 200 || !EGRESS_MODEL.test(model))) {
      throw new Error(`"${model}" is not a model id. Give it as that machine's gateway lists it, such as claude/claude-opus-5-5.`)
    }
    const pool = await readPool(deps, { ...policy, egress: null }, caller.workspaceName)
    const self = pool.machines.find((machine) => machine.node.self)
    const node = nodeNamed(pool.machines.map((machine) => machine.node), onHere(typed) && self ? self.node.name : typed)
    const catalog = node.self ? deps.catalog() : node.load === null ? null : await catalogOf(deps.call, node.id)
    if (catalog === null) throw new Error(`${node.name} did not say which models it serves (it is offline, or has no model gateway running). Nothing was changed.`)
    if (model !== undefined && !catalog.models.includes(model)) {
      throw new Error(`${node.name} lists no model ${model}. Nothing was changed. It lists: ${catalog.models.slice(0, 12).join(', ') || 'none'}${catalog.models.length > 12 ? ', …' : ''}`)
    }
    const next: SchedulePolicy = { ...policy, egress: { machineId: node.id, model: model ?? null } }
    deps.policy.write(next)
    return egressView(next, caller)
  }

  async function egressView(policy: SchedulePolicy, caller: FleetCaller): Promise<string> {
    const pool = await readPool(deps, policy, caller.workspaceName)
    const exit = pool.machines.find((machine) => machine.node.id === policy.egress?.machineId)
    const lines = [`Egress: every agent the pool places sends its model calls out through ${exit?.node.name ?? 'a machine that is gone'}${policy.egress?.model ? ` (${policy.egress.model})` : ' (its default model)'}.`]
    for (const { node } of pool.machines) {
      const verdict = node.egress
      const says = verdict === undefined ? 'not read' : verdict.ok ? `by ${verdict.route ?? 'its default route'}` : `cannot: ${verdict.why}`
      lines.push(`  ${node.name}${node.self ? ' (this machine)' : ''} — ${says}`)
    }
    lines.push('A machine that cannot is left out of the pool while the egress is set. Turn it off: cookrew fleet egress off')
    return lines.join('\n')
  }

  // ── placing ──

  async function placeRecruit(input: { on: string | undefined; localOnly: string | null; caller: FleetCaller }): Promise<RecruitPlace> {
    const policy = deps.policy.read()
    const typed = input.on?.trim()
    if (typed !== undefined && typed === '') throw new Error('--on needs a machine: its name, here, or auto.')
    let ask: PlaceAsk
    if (typed === undefined || onAuto(typed)) ask = input.localOnly === null ? { kind: 'auto' } : { kind: 'here' }
    else if (onHere(typed)) ask = { kind: 'here' }
    else {
      const pool = await readPool(deps, { ...policy, egress: null }, input.caller.workspaceName)
      const node = nodeNamed(pool.machines.map((machine) => machine.node), typed)
      if (!node.self && input.localOnly !== null) throw new Error(`${input.localOnly}, so this agent can only be made on this machine: leave out --on. Nothing was created.`)
      ask = node.self ? { kind: 'here' } : { kind: 'machine', id: node.id }
    }
    const { placement, pool } = await placeAgent(deps, policy, ask, input.caller.workspaceName)
    if (!placement.ok) throw new Error(`${placement.why} Nothing was created. See: cookrew fleet`)
    const route = placement.node.egress?.ok ? placement.node.egress.route : null
    if (placement.node.self) return { where: 'here', route, why: placement.why, news: ask.kind === 'auto' && policy.placement === 'auto' && placement.why !== WHY_IDLE_HERE }
    const machine = pool.machines.find((one) => one.node.id === placement.node.id)
    if (!machine) throw new Error('The machine chosen is no longer in the pool. Nothing was created.')
    return { where: 'there', machine, route, why: placement.why }
  }

  async function recruitThere(input: { machine: PoolMachine; route: string | null; why: string; name: string; autoName: boolean; preset: string; prompt: string; caller: FleetCaller }): Promise<string> {
    const { node, snapshot } = input.machine
    const made = await makeAgent(deps.call, node.id, node.name, {
      name: input.name,
      preset: input.preset,
      autoName: input.autoName,
      ...(input.prompt ? { prompt: signPrompt(sender(input.caller), input.prompt) } : {}),
      ...(input.route !== null ? { route: input.route } : {})
    })
    deps.placed.add({ agentId: made.id, machineId: node.id, machineName: node.name, name: made.name, by: input.caller.cardId, at: now() })
    const workspace = snapshot?.workspaces.find((one) => one.focused)?.name
    const lines = [`Recruited "${made.name}" (${input.preset}) on ${node.name}${workspace ? `, in its workspace "${workspace}"` : ''}: ${input.why}.`]
    lines.push('It is that machine’s card: it works in that machine’s folders, not this one’s, and is not wired to you.')
    if (input.prompt) lines.push('Its first prompt was handed to that machine, which types it once the agent is ready.')
    if (input.route !== null) {
      // What that machine really gave it: a model its gateway dropped meanwhile would leave the card on another door.
      const got = await cardRouteOf(deps.call, node.id, made.id)
      lines.push(got === input.route ? `Models: ${got} (the egress).` : `ITS MODELS DO NOT GO THROUGH THE EGRESS: it was asked onto ${input.route} and is on ${got ?? 'a route that could not be read'}. Look before it works: cookrew fleet egress`)
    }
    lines.push(`Ask it: cookrew ask "${made.name}" "…" --on "${node.name}"   ·   See it: cookrew fleet agents`)
    return lines.join('\n')
  }

  // ── asking ──

  async function findAgent(input: { name: string; on: string | undefined; caller: FleetCaller }): Promise<RemoteTarget | null> {
    const wanted = input.name.trim().toLowerCase()
    if (wanted === '') return null
    const pool = await readPool(deps, { ...deps.policy.read(), egress: null }, input.caller.workspaceName)
    const others = pool.machines.filter((machine) => !machine.node.self)
    const typed = input.on?.trim()
    if (typed !== undefined && onHere(typed)) return null
    const scope = typed === undefined || onAuto(typed) ? others : [pool.machines.find((machine) => machine.node.id === nodeNamed(pool.machines.map((one) => one.node), typed).id) as PoolMachine]
    if (scope.some((machine) => machine.node.self)) return null
    // The name its recruiter was told, for an agent that machine has renamed since: by its id, which does not change.
    const told = deps.placed
      .list()
      .filter((one) => one.name.trim().toLowerCase() === wanted && (input.caller.cardId === null || one.by === null || one.by === input.caller.cardId))
      .map((one) => `${one.machineId}/${one.agentId}`)
    const hits: RemoteTarget[] = []
    const unread: string[] = []
    for (const machine of scope) {
      if (machine.snapshot === null) {
        unread.push(machine.node.name)
        continue
      }
      for (const agent of machine.snapshot.agents) {
        const fits = agent.name.trim().toLowerCase() === wanted || agent.id.toLowerCase() === wanted || told.includes(`${machine.node.id}/${agent.id}`)
        if (fits) hits.push({ machineId: machine.node.id, machineName: machine.node.name, agentId: agent.id, agentName: agent.name })
      }
    }
    if (hits.length > 1) {
      throw new Error(
        `More than one agent is "${input.name}" on your other machines: ${hits.map((hit) => `"${hit.agentName}" on ${hit.machineName} (${hit.agentId.slice(0, 8)})`).join(', ')}. ` +
          'Nothing was sent. Name the machine (--on "<machine>"), or ask it by its id.'
      )
    }
    if (hits.length === 0 && typed !== undefined && !onAuto(typed)) {
      const machine = scope[0]
      const names = machine.snapshot?.agents.map((agent) => `"${agent.name}"`).join(', ')
      throw new Error(
        machine.snapshot === null
          ? `${machine.node.name} ${machine.node.online ? 'did not say which agents it has' : 'is offline'}. Nothing was sent.`
          : `No agent on ${machine.node.name} is called "${input.name}". Its agents: ${names || 'none'}. Nothing was sent.`
      )
    }
    return hits[0] ?? null
  }

  const which = (ask: SentAsk): string => `"${ask.agentName}" on ${ask.machineName}`

  function ended(ask: SentAsk, found: RemoteDispatch, reply: string | null): string {
    if (found.state === 'done') return reply !== null && reply.trim() !== '' ? reply : `${which(ask)} has answered, but its reply could not be read from here. See it on that machine.`
    const why = found.error ? `: ${found.error}` : ''
    return found.state === 'failed' ? `Your ask to ${which(ask)} failed${why}.` : `How your ask to ${which(ask)} ended is unknown${why}. It may have been done all the same.`
  }

  /** Asked about until it ends or `ms` is up; null when it had not ended by then. */
  async function untilEnded(ask: SentAsk, ms: number): Promise<{ found: RemoteDispatch; reply: string | null } | null> {
    const until = now() + ms
    for (;;) {
      const found = await dispatchOf(deps.call, ask.machineId, ask.dispatchId)
      if (ENDED.includes(found.state)) {
        const reply = found.state === 'done' && found.turnIndex !== null ? await replyOf(deps.call, ask.machineId, ask.agentId, found.turnIndex) : null
        return { found, reply }
      }
      if (now() >= until) return null
      await sleep(deps.pollMs ?? POLL_MS)
    }
  }

  function reportWhenEnded(ask: SentAsk, cardId: string): void {
    const key = `fleet:${ask.dispatchId}`
    const head = `You asked to be told: ${which(ask)} (dispatch ${ask.dispatchId.slice(0, 8)})`
    void untilEnded(ask, deps.reportMs ?? REPORT_MS)
      .then((end) => {
        if (end === null) return deps.tell?.(cardId, key, `${head} is still working after ${Math.round((deps.reportMs ?? REPORT_MS) / 3_600_000)} hours. Look: cookrew dispatch ${ask.dispatchId}`)
        if (end.found.state !== 'done') return deps.tell?.(cardId, key, `${head}: ${ended(ask, end.found, null)} Look before you ask again: cookrew fleet agents`)
        const reply = end.reply?.trim() ?? ''
        if (reply === '') return deps.tell?.(cardId, key, `${head} has answered. Read it with: cookrew dispatch ${ask.dispatchId}`)
        const start = Array.from(reply).slice(0, REPORT_REPLY_MAX).join('')
        return deps.tell?.(cardId, key, start.length < reply.length ? `${head} has answered. It begins:\n${start}…\n(the rest: cookrew dispatch ${ask.dispatchId})` : `${head} has answered:\n${reply}`)
      })
      .catch((error: unknown) => console.error('A report of an ask on another machine failed:', error))
  }

  async function ask(input: { target: RemoteTarget; text: string; wait: boolean; report: boolean; caller: FleetCaller }): Promise<string> {
    const { target } = input
    if (input.report && input.caller.cardId === null) throw new Error('--report tells the agent that asked; a plain shell has none to tell. Leave it out and use: cookrew dispatch <id>')
    const dispatchId = await dispatchTo(deps.call, target.machineId, { id: target.agentId, name: target.agentName, machineName: target.machineName }, signPrompt(sender(input.caller), input.text))
    const sent: SentAsk = { ...target, dispatchId, at: now() }
    remember(sent)
    if (!input.wait) {
      if (input.report && input.caller.cardId !== null) reportWhenEnded(sent, input.caller.cardId)
      return `${dispatchId}\n(started on ${target.machineName} — ${input.report ? 'you get a message when it ends; no need to wait or look' : `await it with: cookrew dispatch ${dispatchId}`})`
    }
    const end = await untilEnded(sent, deps.waitMs ?? WAIT_MS)
    if (end === null) return `${which(sent)} is still working. Its answer is read with: cookrew dispatch ${dispatchId}`
    if (end.found.state !== 'done') throw new Error(ended(sent, end.found, null))
    return ended(sent, end.found, end.reply)
  }

  async function dispatch(dispatchId: string): Promise<string | null> {
    const sent = asks.get(dispatchId)
    if (!sent) return null
    const found = await dispatchOf(deps.call, sent.machineId, dispatchId)
    if (found.state === 'failed' || found.state === 'interrupted') throw new Error(ended(sent, found, null))
    const head = `${found.agentName ?? sent.agentName} on ${sent.machineName}: ${found.state === 'unknown' ? `not known just now (${found.error ?? 'no answer'})` : found.state}`
    if (found.state !== 'done') return found.turnIndex === null ? head : `${head} · turn ${found.turnIndex}`
    const reply = found.turnIndex === null ? null : await replyOf(deps.call, sent.machineId, sent.agentId, found.turnIndex)
    return `${head}${found.turnIndex === null ? '' : ` · turn ${found.turnIndex}`}\n${ended(sent, found, reply)}`
  }

  return {
    cmd: async (request, caller) => {
      const [verb = 'status', ...rest] = request.args
      switch (verb) {
        case 'status':
          if (rest.length > 0) throw new Error(FLEET_USAGE)
          return status(caller)
        case 'agents':
          if (rest.length > 0) throw new Error(FLEET_USAGE)
          return agents(caller)
        case 'policy':
          if (rest.length === 0 || (rest.length === 1 && rest[0] === 'show')) return `Policy: ${policyWords(deps.policy.read(), null)}`
          if (rest[0] !== 'set' || rest.length !== 3) throw new Error(FLEET_USAGE)
          return setPolicy(rest[1], rest[2])
        case 'cordon':
        case 'uncordon':
          if (rest.length !== 1) throw new Error(FLEET_USAGE)
          return cordon(rest[0], verb === 'cordon', caller)
        case 'egress':
          return egress(rest, caller)
        default:
          throw new Error(FLEET_USAGE)
      }
    },
    placeRecruit,
    recruitThere,
    findAgent,
    ask,
    dispatch,
    placedBy: (cardId) => deps.placed.list().filter((one) => one.by === cardId)
  }
}
