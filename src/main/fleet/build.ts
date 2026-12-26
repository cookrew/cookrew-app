// THE FLEET SNAPSHOT, built from already-read inputs. Pure: no fs, no store,
// no clock of its own — the service (service.ts) reads the sources once per
// change and hands them here, which keeps every rule below testable with
// plain objects.
//
// Every workspace is in it, focused or not: a switch never kills an agent, so
// a background workspace's agents are running too. Agents are seated in
// creation order (the canvas's node order) and never re-sorted by status.

import { activeBrowserTab, browserTabs } from '../../shared/model'
import { stripSystemWrappers, type BoardPhase } from '../../shared/board'
import type { AgentTuning } from '../../shared/agent-tuning'
import type { BrowserNodeData, CanvasNode, GitInfo, NoteNodeData, TerminalNodeData, WorkspaceMeta, WorkspaceState } from '../../shared/model'
import type { TerminalActivity, TurnRecord } from '../../shared/turn'
import type {
  AgentPhase,
  Harness,
  FleetAgent,
  FleetAttachment,
  FleetWorkspace,
  PhaseSource,
  WorkspaceTrait
} from '../../shared/fleet'
import { TRAITS_MAX, isWorkspaceTrait } from '../../shared/fleet'
import { slotsAmong } from '../../shared/crew-slots'
import { scrubShapes, type Scrub } from '../scrub'
import type { LastSaid } from './last-said'
import { lastReplyRow, type RestReply } from './rest-reply'
import { hostOf, line, noteTitle, replyLine, statusVerb, taskLine } from './lines'
import { phaseOfSilence, phaseSinceOf, phaseVerdict, saidAtOf } from './phase'
import { sameJson } from './diff'
import { RowMemo, type CanvasShape } from './row-memo'

/** What the builder remembers about an agent between builds: when its phase began. */
export interface PhaseMemory {
  phase: AgentPhase
  source: PhaseSource
  since: number | null
}

export interface FleetInput {
  /** Registry order; the focused one among them. */
  workspaces: ReadonlyArray<{ meta: WorkspaceMeta; state: WorkspaceState }>
  focusedWorkspaceId: string | null
  /** L1: VERIFIED live activities (the board's own `live`), by terminal id. */
  live: ReadonlyMap<string, TerminalActivity>
  /** L2: the probe's phases. */
  probe: ReadonlyMap<string, BoardPhase>
  /** L3: the ledger, terminal id → history, oldest first: all of it, or its newest turns (ledger-tails.ts). */
  ledger: ReadonlyMap<string, readonly TurnRecord[]>
  /** How many turns each agent's whole history holds, where `ledger` gives its newest alone. */
  turnCounts?: ReadonlyMap<string, number>
  tuning: (terminalId: string) => AgentTuning | null
  harnessOf: (node: TerminalNodeData) => Harness
  /** The previous build's memory; absent entries mean "never seen". */
  memory: ReadonlyMap<string, PhaseMemory>
  now: number
  scrub?: Scrub
  /** The workspace's traits (traits.ts), strongest first. Absent = none. */
  traits?: (meta: WorkspaceMeta) => readonly WorkspaceTrait[]
  /** Cards holding live state (a monitor or shell watching, a subagent running), read once per build. */
  stateful?: () => ReadonlySet<string>
  /** Each card's last message, off its transcript (last-said.ts); absent = none known. */
  lastSaid?: ReadonlyMap<string, LastSaid>
  /** Each offline card's newest reply and whether it was read (rest-reply.ts); absent = not read yet. */
  restReply?: ReadonlyMap<string, RestReply>
  /** The rows earlier builds made (row-memo.ts). Absent = every row is made anew. */
  rows?: RowMemo
}

export interface FleetBuild {
  workspaces: FleetWorkspace[]
  memory: Map<string, PhaseMemory>
}

/** 'anthropic/claude-opus-5-5' → 'claude-opus-5-5'. */
export function modelName(model: string | null | undefined): string | null {
  if (typeof model !== 'string') return null
  const bare = model.trim().split('/').pop() ?? ''
  return bare.length > 0 ? bare : null
}

const isAttachment = (node: CanvasNode | undefined): node is NoteNodeData | BrowserNodeData =>
  node !== undefined && (node.kind === 'note' || node.kind === 'browser')

/** Per attachment, the terminals wired to it in connection order; per terminal, its attachments. */
interface Wiring {
  terminalsOf: Map<string, string[]>
  attachmentsOf: Map<string, string[]>
}

/** Connections are undirected {a, b}; order is the canvas's connection order. */
export function wiringOf(state: WorkspaceState): Wiring {
  const byId = new Map(state.nodes.map((node) => [node.id, node]))
  const terminalsOf = new Map<string, string[]>()
  const attachmentsOf = new Map<string, string[]>()
  const push = (map: Map<string, string[]>, key: string, value: string): void => {
    const list = map.get(key) ?? []
    if (!list.includes(value)) map.set(key, [...list, value])
  }
  for (const { a, b } of state.connections) {
    const [x, y] = [byId.get(a), byId.get(b)]
    const pair =
      x?.kind === 'terminal' && isAttachment(y) ? [x, y] : y?.kind === 'terminal' && isAttachment(x) ? [y, x] : null
    if (!pair) continue
    push(terminalsOf, pair[1].id, pair[0].id)
    push(attachmentsOf, pair[0].id, pair[1].id)
  }
  return { terminalsOf, attachmentsOf }
}

function attachmentRow(node: NoteNodeData | BrowserNodeData, wired: readonly string[], scrub: Scrub): FleetAttachment {
  const shared = wired.length > 1
  if (node.kind === 'note') return { id: node.id, kind: 'note', title: noteTitle(node, scrub), shared }
  return {
    id: node.id,
    kind: 'browser',
    title: line(node.name, scrub) ?? 'Browser',
    host: hostOf(activeBrowserTab(node).url),
    tabs: browserTabs(node).length,
    shared
  }
}

/** One object, so an agent with no turns has the same history on every build. */
const NO_HISTORY: readonly TurnRecord[] = []

/** Prompts newest first: the in-flight one, then the ledger's — lazily, the walk stops early. */
function* promptsOf(inFlight: string | null, history: readonly TurnRecord[]): Generator<string | null> {
  if (inFlight !== null) yield inFlight
  for (let i = history.length - 1; i >= 0; i -= 1) yield history[i].prompt
}

/** The last message as the row carries it: a prompt on one line (its sender signs its start), a reply's first real line. */
function saidRow(words: LastSaid, scrub: Scrub): Pick<FleetAgent, 'said' | 'saidBy'> {
  const said = words.prompt ? line(stripSystemWrappers(words.text), scrub) : replyLine(words.text, scrub)
  if (said === null) return {}
  return words.prompt ? { said, saidBy: 'prompt' } : { said }
}

function agentRow(
  node: TerminalNodeData,
  attachments: FleetAttachment[],
  input: FleetInput,
  scrub: Scrub,
  rows: RowMemo,
  memory: Map<string, PhaseMemory>,
  stateful: ReadonlySet<string>
): FleetAgent {
  const activity = input.live.get(node.id)
  const history = input.ledger.get(node.id) ?? NO_HISTORY
  const last = history.length > 0 ? history[history.length - 1] : undefined
  const spoken = phaseVerdict(activity, input.probe.get(node.id), history)
  const remembered = input.memory.get(node.id)
  // Silence is not absence: a card holding live state, or one just out of a turn, is not offline (phase.ts).
  const verdict = { ...spoken, phase: phaseOfSilence(spoken.phase, stateful.has(node.id), remembered?.phase) }
  // A probe cannot say when its phase began: keep the moment a change was
  // first seen, and admit ignorance on the very first sight. A phase settled
  // from silence follows the same rule: the ledger's old turn end would date
  // it before the phase it just left.
  const settled = verdict.phase !== spoken.phase
  const fresh = remembered === undefined ? null : remembered.phase === verdict.phase ? remembered.since : input.now
  const since = settled
    ? remembered?.phase === verdict.phase
      ? remembered.since
      : input.now
    : (phaseSinceOf(verdict, activity, history) ?? fresh)
  memory.set(node.id, { phase: verdict.phase, source: verdict.source, since })

  const words = input.lastSaid?.get(node.id)
  const atRest = verdict.phase !== 'thinking' && verdict.phase !== 'waiting'
  const failure = atRest ? words?.failure : undefined
  const said = saidAtOf(verdict, activity, history, words?.at)

  const live = verdict.source === 'live' ? activity : undefined
  const inFlight = live !== undefined && (verdict.phase === 'thinking' || verdict.phase === 'waiting')
  const title = inFlight ? live.title : last?.title
  const prompt = inFlight ? live.prompt : null
  const message = inFlight ? live.glance?.message : (live?.reply ?? last?.reply)
  const status = live && verdict.phase === 'thinking' ? live.glance?.status : null
  const model = modelName(input.tuning(node.id)?.model)
  const turns = Math.max(input.turnCounts?.get(node.id) ?? history.length, activity?.turnCount ?? 0)
  // Said of an offline card alone: any other phase is a turn its views follow for themselves.
  const rest = verdict.phase === 'offline' ? input.restReply?.get(node.id) : undefined
  // EVERY input the row below reads, so the row may be kept: add to one, add to both.
  const key = [node, attachments, history, verdict.phase, verdict.source, since, said, words, title, prompt, message, failure, status, model, turns, rest]
  return rows.agent(node, key, () => ({
    id: node.id,
    name: line(node.name, scrub) ?? node.id,
    harness: input.harnessOf(node),
    model,
    orch: node.orch === true,
    phase: verdict.phase,
    phaseSource: verdict.source,
    phaseSince: since,
    ...(said !== null ? { saidAt: said } : {}),
    ...(words ? saidRow(words, scrub) : {}),
    task: taskLine({ title, brief: node.brief, prompts: promptsOf(prompt, history) }, scrub),
    reply: replyLine(message, scrub) ?? (inFlight && verdict.phase === 'waiting' ? replyLine(last?.reply, scrub) : null),
    ...(failure !== undefined ? { failure } : {}),
    ...(failure !== undefined && words?.goesOnAt !== undefined ? { goesOnAt: words.goesOnAt } : {}),
    ...(atRest && words?.stopped === true ? { stopped: true as const } : {}),
    ...(rest !== undefined ? { lastReply: lastReplyRow(rest) } : {}),
    status: statusVerb(status, scrub),
    turns,
    attachments,
    ...(node.madeBy ? { madeBy: node.madeBy } : {})
  }))
}

/** Closed-list words only, at most TRAITS_MAX; a lookup that throws is no traits, not a failed build. */
function traitsFor(input: FleetInput, meta: WorkspaceMeta): WorkspaceTrait[] {
  try {
    return (input.traits?.(meta) ?? []).filter(isWorkspaceTrait).slice(0, TRAITS_MAX)
  } catch {
    return []
  }
}

/** What the canvas alone decides, worked out once per version of it (row-memo.ts). */
function canvasShape(state: WorkspaceState, scrub: Scrub, before: CanvasShape | undefined): CanvasShape {
  const wiring = wiringOf(state)
  const byId = new Map(state.nodes.map((node) => [node.id, node]))
  const rowOf = new Map<string, FleetAttachment>()
  const attachment = (id: string): FleetAttachment | null => {
    const node = byId.get(id)
    if (!isAttachment(node)) return null
    const cached = rowOf.get(id)
    if (cached) return cached
    const row = attachmentRow(node, wiring.terminalsOf.get(id) ?? [], scrub)
    rowOf.set(id, row)
    return row
  }
  const terminals = state.nodes.filter((node): node is TerminalNodeData => node.kind === 'terminal')
  const attachmentsOf = new Map(
    terminals.map((node) => {
      const own = (wiring.attachmentsOf.get(node.id) ?? []).flatMap((id) => {
        const row = attachment(id)
        return row ? [{ ...row, owner: (wiring.terminalsOf.get(id) ?? [])[0] === node.id }] : []
      })
      const held = before?.attachmentsOf.get(node.id)
      return [node.id, held && sameJson(held, own) ? held : own]
    })
  )
  // Nodes are kept in creation order: the last browser is the newest.
  const newestNode = state.nodes.findLast((node) => node.kind === 'browser')
  return {
    terminals,
    attachmentsOf,
    loose: state.nodes.flatMap((node) => (isAttachment(node) && !wiring.terminalsOf.has(node.id) ? [attachment(node.id)!] : [])),
    newest: newestNode ? attachment(newestNode.id) : null,
    // Only the swaps of agents still here (a gone one leaves its partner at its own place).
    slots: slotsAmong(state.crewSlots ?? {}, new Set(terminals.map((node) => node.id))),
    notes: state.nodes.filter((node) => node.kind === 'note').length,
    browsers: state.nodes.filter((node) => node.kind === 'browser').length
  }
}

function workspaceRow(
  meta: WorkspaceMeta,
  state: WorkspaceState,
  input: FleetInput,
  scrub: Scrub,
  rows: RowMemo,
  memory: Map<string, PhaseMemory>,
  stateful: ReadonlySet<string>
): FleetWorkspace {
  const shape = rows.shape(meta.id, state, (before) => canvasShape(state, scrub, before))
  const agents = shape.terminals.map((node) =>
    agentRow(node, shape.attachmentsOf.get(node.id) ?? [], input, scrub, rows, memory, stateful)
  )
  const traits = traitsFor(input, meta)
  const focused = meta.id === input.focusedWorkspaceId
  return rows.workspace(meta, [meta, shape, focused, traits.join('\n')], agents, () => ({
    id: meta.id,
    name: line(meta.name, scrub) ?? meta.id,
    icon: meta.icon || null,
    // Only when there are some, so a desktop without them sends what it always did.
    ...(traits.length > 0 ? { traits } : {}),
    state: focused ? 'focused' : 'background',
    // A customer's: another machine's bar must not hold it (phase 6, zoom/remote-hitl.ts).
    ...(meta.served === true ? { served: true as const } : {}),
    agents,
    loose: shape.loose,
    ...(shape.newest ? { newest: shape.newest } : {}),
    ...(Object.keys(shape.slots).length > 0 ? { slots: shape.slots } : {}),
    counts: { agents: shape.terminals.length, notes: shape.notes, browsers: shape.browsers }
  }))
}

/** Read once per build. A provider that throws is no state, not a failed build. */
function statefulOf(input: FleetInput): ReadonlySet<string> {
  try {
    return input.stateful?.() ?? new Set()
  } catch (error) {
    console.error('Fleet state read failed:', error)
    return new Set()
  }
}

export function buildFleet(input: FleetInput): FleetBuild {
  const scrub = input.scrub ?? scrubShapes
  const memory = new Map<string, PhaseMemory>()
  const stateful = statefulOf(input)
  const rows = input.rows ?? new RowMemo()
  rows.open(scrub.version())
  const workspaces = input.workspaces.map(({ meta, state }) => workspaceRow(meta, state, input, scrub, rows, memory, stateful))
  rows.keepOnly(memory, new Set(input.workspaces.map(({ meta }) => meta.id)))
  return { workspaces, memory }
}
