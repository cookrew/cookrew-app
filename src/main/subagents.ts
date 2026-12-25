// AN AGENT'S SUBAGENTS, READ FROM WHAT CLAUDE WRITES (src/shared/subagents.ts).
//
// The question the card asks is "is my agent waiting on its own subagents?"
// Claude ends its turn while background agents run ("Waiting for 2 background
// agents to finish"), so its session says idle and the card said RESTING.
//
// `finished: true` in a meta.json is not enough to know a subagent is over:
// measured 2026-11-29 on this machine, 117 of 528 never got it (Claude builds
// before the key existed, and subagents whose process died). So a subagent is
//   done     when its meta says finished, its last record is a reply that
//            ended its turn, the main transcript was told it completed, or
//            (a foreground one) the Agent call that started it came back;
//   failed   when the main transcript was told it failed or was killed, or
//            nothing says it ended and no live process can still be running it;
//   running  otherwise: not ended, and its session's claude process is alive
//            and started before it (a background agent dies with its process).
//
// The card shows THIS turn's subagents: every one still running, and the ones
// started since the owner's last prompt. The parsing here is pure; the one
// reader of the files is SubagentReader (subagent-reader.ts).

import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import type { SubagentInfo, SubagentState, WorkflowAgentInfo } from '../shared/subagents'
import type { MonitorEnd, MonitorInfo } from '../shared/monitors'

export type Rec = Record<string, unknown>

export const asRec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null)

/** One line as a record; null for a blank line, one that is not JSON, and JSON that is not an object. */
export function parseLine(line: string): Rec | null {
  if (line.trim().length === 0) return null
  try {
    return asRec(JSON.parse(line))
  } catch {
    // A half-written last line while Claude appends: skip it, the next read has it whole.
    return null
  }
}

export function parseLines(lines: readonly string[]): Rec[] {
  const out: Rec[] = []
  for (const line of lines) {
    const rec = parseLine(line)
    if (rec) out.push(rec)
  }
  return out
}

export const timeOf = (rec: Rec): number | null => {
  const t = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN
  return Number.isFinite(t) ? t : null
}

const contentOf = (rec: Rec): unknown[] => {
  const content = asRec(rec.message)?.content
  return Array.isArray(content) ? content : []
}

export const oneLine = (text: string, max = 140): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** The target a tool call names, in the words the owner would use. */
function toolTarget(name: string, input: Rec | null): string {
  if (!input) return ''
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const v = input[key]
      if (typeof v === 'string' && v.trim().length > 0) return v
    }
    return ''
  }
  if (name === 'Bash') return pick('description', 'command')
  if (name === 'Grep' || name === 'Glob') return pick('pattern')
  if (name === 'WebFetch') return pick('url')
  if (name === 'WebSearch') return pick('query')
  const known = pick('file_path', 'notebook_path', 'path', 'description', 'prompt', 'url', 'query')
  if (known) return known
  const first = Object.values(input).find((v) => typeof v === 'string' && v.trim().length > 0)
  return typeof first === 'string' ? first : ''
}

/** Its newest action: the last tool call or reply text in its newest assistant record that has one. */
export function latestActionOf(recs: readonly Rec[]): string {
  for (let i = recs.length - 1; i >= 0; i--) {
    if (recs[i].type !== 'assistant') continue
    const parts = contentOf(recs[i])
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = asRec(parts[j])
      if (!part) continue
      if (part.type === 'tool_use' && typeof part.name === 'string') {
        // A workflow agent hands its answer back through this tool: its arguments are the answer, not an action.
        if (part.name === 'StructuredOutput') return 'returned its result'
        const target = toolTarget(part.name, asRec(part.input))
        return oneLine(target ? `${part.name} ${target}` : part.name)
      }
      if (part.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0) return oneLine(part.text)
    }
  }
  return ''
}

/** The context its newest reply used: input + cache reads + cache writes + output, as Claude's agents list counts it. */
export function tokensOf(recs: readonly Rec[]): number {
  for (let i = recs.length - 1; i >= 0; i--) {
    if (recs[i].type !== 'assistant') continue
    const usage = asRec(asRec(recs[i].message)?.usage)
    if (!usage) continue
    const n = (k: string): number => (typeof usage[k] === 'number' ? (usage[k] as number) : 0)
    return n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens') + n('output_tokens')
  }
  return 0
}

/** True when the last record is a reply that ended its turn: nothing more is coming. */
export function endedOnReply(recs: readonly Rec[]): boolean {
  const last = recs[recs.length - 1]
  if (!last || last.type !== 'assistant') return false
  const stop = asRec(last.message)?.stop_reason
  return stop === 'end_turn' && !contentOf(last).some((p) => asRec(p)?.type === 'tool_use')
}

export type Notified = 'completed' | 'failed' | 'killed'

export interface SubagentContext {
  /** When the live claude process holding its session started; null when none is alive. */
  readonly processStartedAt: number | null
  /** What the main transcript was told about it (<task-notification> <status>). */
  readonly notified?: Notified
  /**
   * When its parent last sent it back to work (SendMessage → "Resuming agent").
   * It runs again from there: the reply and the `finished` of the run before
   * are not its end, and any notice the caller passes is of the new run.
   */
  readonly resumedAt?: number
}

/**
 * What one subagent's files say, once parsed: everything but its state, which
 * also depends on the live process and the main transcript and so is decided
 * on every read (stateOf). The reader keeps these, never the lines.
 */
export interface SubagentFacts {
  readonly type: string
  readonly description: string
  readonly background: boolean
  /** The Agent/Task tool call that started it, in its parent's transcript. */
  readonly toolUseId: string | null
  readonly finished: boolean
  readonly ended: boolean
  readonly startedAt: number
  readonly lastAt: number
  readonly tokens: number
  readonly latest: string
}

/** The facts in a meta.json's text and a transcript's lines; null when either cannot be read. */
export function factsOf(metaText: string, lines: readonly string[]): SubagentFacts | null {
  let meta: Rec | null
  try {
    meta = asRec(JSON.parse(metaText))
  } catch {
    return null
  }
  if (!meta) return null
  const recs = parseLines(lines)
  const times = recs.map(timeOf).filter((t): t is number => t !== null)
  if (times.length === 0) return null
  return {
    type: typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : 'subagent',
    description: typeof meta.description === 'string' ? oneLine(meta.description, 200) : '',
    background: meta.requestShape === 'background',
    toolUseId: typeof meta.toolUseId === 'string' ? meta.toolUseId : null,
    finished: meta.finished === true,
    ended: endedOnReply(recs),
    startedAt: times[0],
    lastAt: times[times.length - 1],
    tokens: tokensOf(recs),
    latest: latestActionOf(recs)
  }
}

export function infoOf(id: string, f: SubagentFacts, ctx: SubagentContext): SubagentInfo {
  // Sent back to work (owner, 2026-12-02: a resumed agent read done for ever,
  // so its parent never said it waited on it). This run began at the resume:
  // only a reply written after it ends it, and its clock starts there, as
  // Claude's own agents list counts it.
  const again = ctx.resumedAt
  const startedAt = again === undefined ? f.startedAt : Math.max(f.startedAt, again)
  const finished = again === undefined && f.finished
  const ended = f.ended && (again === undefined || f.lastAt >= again)
  return {
    id,
    type: f.type,
    description: f.description,
    background: f.background,
    state: stateOf(finished, ended, startedAt, ctx),
    startedAt,
    lastAt: f.lastAt,
    tokens: f.tokens,
    latest: f.latest
  }
}

/** One subagent from its meta.json text and its transcript's lines; null when either cannot be read. */
export function subagentOf(id: string, metaText: string, lines: readonly string[], ctx: SubagentContext): SubagentInfo | null {
  const facts = factsOf(metaText, lines)
  return facts ? infoOf(id, facts, ctx) : null
}

export function stateOf(finished: boolean, ended: boolean, startedAt: number, ctx: SubagentContext): SubagentState {
  if (ctx.notified === 'failed' || ctx.notified === 'killed') return 'failed'
  if (finished || ended || ctx.notified === 'completed') return 'done'
  return ctx.processStartedAt !== null && startedAt >= ctx.processStartedAt ? 'running' : 'failed'
}

const textOf = (rec: Rec): string => {
  const content = asRec(rec.message)?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((p) => (asRec(p)?.type === 'text' ? String(asRec(p)?.text ?? '') : '')).join('\n')
}

/** A prompt the owner typed (not a tool result, a notification, a scheduled wake or a meta line). */
export function isHumanPrompt(rec: Rec): boolean {
  if (rec.type !== 'user' || rec.isMeta === true || rec.isSidechain === true) return false
  const origin = asRec(rec.origin)
  if (origin) return origin.kind === 'human'
  if (contentOf(rec).some((p) => asRec(p)?.type === 'tool_result')) return false
  const text = textOf(rec).trimStart()
  return text.length > 0 && !text.startsWith('<')
}

export interface MainSignals {
  /** When the owner's last prompt was sent; null when the tail holds none. */
  readonly turnStart: number | null
  /** What a <task-notification> said of a background subagent, by agent id. */
  readonly notified: ReadonlyMap<string, Notified>
  /**
   * How the Agent/Task call that started a FOREGROUND subagent came back, by
   * its tool_use id: its result is its end, an interrupted or failed one
   * included (Esc, an API error), which writes no `finished` and no end_turn.
   * A background launch's immediate result ('async_launched') says nothing.
   */
  readonly returned: ReadonlyMap<string, Notified>
  /** Background activity this session launched, oldest first. */
  readonly monitors: ReadonlyMap<string, MonitorInfo>
  /** Tool calls awaiting a result, carried over when the next JSONL batch comes in. */
  readonly pendingTasks: ReadonlyMap<string, PendingTask>
  /**
   * When a subagent was last sent back to work, by agent id: the result of the
   * SendMessage that resumed it. The notice of its run before is taken back
   * with it, so `notified` only ever speaks of the run that followed.
   */
  readonly resumed: ReadonlyMap<string, number>
}

export interface PendingTask {
  readonly tool: 'Monitor' | 'Bash'
  readonly description: string
  readonly earlyEnd?: { readonly id: string; readonly status: MonitorEnd }
}

export const NO_SIGNALS: MainSignals = { turnStart: null, notified: new Map(), returned: new Map(), monitors: new Map(), pendingTasks: new Map(), resumed: new Map() }

function backgroundTaskOf(call: PendingTask, result: Rec, at: number): MonitorInfo | null {
  const shell = call.tool === 'Bash'
  const id = shell ? result.backgroundTaskId : result.taskId
  if (typeof id !== 'string' || id.length === 0 || result.interrupted === true) return null
  if (!shell && result.timeoutMs === undefined) return null
  return {
    id,
    ...(shell ? { kind: 'shell' as const } : {}),
    description: call.description,
    startedAt: at,
    timeoutMs: !shell && typeof result.timeoutMs === 'number' ? result.timeoutMs : null,
    events: 0,
    lastEvent: null,
    lastAt: at,
    ended: call.earlyEnd?.id === id ? call.earlyEnd.status : null
  }
}

/** The agent a SendMessage result says it resumed; null for any other result, and for a refused one. */
function resumedAgentOf(result: Rec | null): string | null {
  if (!result || result.success === false) return null
  const id = result.resumedAgentId ?? result.revivedAgentId
  return typeof id === 'string' && id.length > 0 ? id : null
}

/** What these main-transcript lines say: where this turn began, and which subagents reported back. */
export function mainSignalsOf(lines: readonly string[], before: MainSignals = NO_SIGNALS): MainSignals {
  return mainSignalsOfRecs(parseLines(lines), before)
}

/**
 * The same, of lines already parsed. A fold from the left: the records of a
 * span taken in pieces, each piece folded onto the one before, say what the
 * whole span folded at once says.
 */
export function mainSignalsOfRecs(recs: readonly Rec[], before: MainSignals = NO_SIGNALS): MainSignals {
  let turnStart = before.turnStart
  const notified = new Map(before.notified)
  const returned = new Map(before.returned)
  const monitors = new Map(before.monitors)
  const resumed = new Map(before.resumed)
  const pendingTasks = new Map(before.pendingTasks)
  for (const rec of recs) {
    if (rec.type === 'queue-operation' && rec.operation === 'enqueue' && typeof rec.content === 'string') {
      const notice = taskNoticeOf(rec.content)
      if (notice) recordShellNotice(monitors, pendingTasks, notice, timeOf(rec))
      continue
    }
    if (rec.type === 'assistant' && rec.isSidechain !== true) {
      for (const part of contentOf(rec)) {
        const call = asRec(part)
        if (call?.type === 'tool_use' && (call.name === 'Monitor' || call.name === 'Bash') && typeof call.id === 'string') {
          const said = asRec(call.input)?.description
          const description = typeof said === 'string' ? oneLine(said, 160) : ''
          pendingTasks.set(call.id, { tool: call.name, description: description || (call.name === 'Bash' ? 'Shell command' : 'a monitor') })
        }
      }
    }
    if (rec.type !== 'user') continue
    if (isHumanPrompt(rec)) {
      turnStart = timeOf(rec) ?? turnStart
      continue
    }
    const launched = asRec(rec.toolUseResult)
    const again = resumedAgentOf(launched)
    if (again !== null) {
      notified.delete(again)
      resumed.set(again, timeOf(rec) ?? 0)
    }
    for (const part of contentOf(rec)) {
      const result = asRec(part)
      if (result?.type !== 'tool_result' || typeof result.tool_use_id !== 'string') continue
      const id = result.tool_use_id
      const call = pendingTasks.get(id)
      pendingTasks.delete(id)
      if (launched && (call || launched.task_type === 'local_bash') && result.is_error !== true && rec.isSidechain !== true) {
        const at = timeOf(rec)
        if (launched.task_type === 'local_bash' && typeof launched.task_id === 'string') {
          endShell(monitors, launched.task_id, 'stopped', at)
        }
        const task = call ? backgroundTaskOf(call, launched, at ?? 0) : null
        if (task) {
          monitors.set(task.id, task)
          continue
        }
      }
      if (launched?.status !== 'async_launched') returned.set(id, result.is_error === true ? 'failed' : 'completed')
    }
    const text = textOf(rec)
    const notice = taskNoticeOf(text)
    if (!notice) continue
    const { id, status } = notice
    const ended = monitorEndOf(status)
    if (recordShellNotice(monitors, pendingTasks, notice, timeOf(rec))) continue
    const watched = monitors.get(id)
    if (watched) {
      const at = timeOf(rec) ?? watched.lastAt
      // A Monitor's event is news (it starts a turn); its end notice is the only one without one.
      const event = /<event>([\s\S]*?)<\/event>/.exec(text)?.[1]
      // An expiry or a stop arrives as an event of its own ("[Monitor expired after 30m …]"):
      // it is the monitor's end, and it used to leave the card saying `monitoring` for ever.
      const over = event !== undefined && /^\[Monitor (?:expired|stopped|timed out|ended)/i.test(event.trim())
      monitors.set(id, event !== undefined
        ? { ...watched, events: watched.events + 1, lastEvent: oneLine(event, 200), lastAt: at, ...(over ? { ended: 'stopped' as const } : {}) }
        : { ...watched, ended: ended ?? 'stopped', lastAt: at })
      continue
    }
    if (status === 'completed' || status === 'failed' || status === 'killed') notified.set(id, status)
  }
  return { turnStart, notified, returned, monitors, pendingTasks, resumed }
}

interface TaskNotice {
  readonly id: string
  readonly status: string | undefined
  readonly toolUseId: string | undefined
}

function taskNoticeOf(text: string): TaskNotice | null {
  if (!text.includes('<task-notification>')) return null
  const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1]
  return id ? { id, status: /<status>([^<]+)<\/status>/.exec(text)?.[1], toolUseId: /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1] } : null
}

function recordShellNotice(tasks: Map<string, MonitorInfo>, pending: Map<string, PendingTask>, notice: TaskNotice, at: number | null): boolean {
  const status = monitorEndOf(notice.status)
  if (endShell(tasks, notice.id, status, at)) return true
  if (status === null || !notice.toolUseId) return false
  const call = pending.get(notice.toolUseId)
  if (call?.tool !== 'Bash') return false
  // Fast jobs can finish before their launch result carries the task id into the transcript.
  if (!call.earlyEnd) pending.set(notice.toolUseId, { ...call, earlyEnd: { id: notice.id, status } })
  return true
}

function endShell(tasks: Map<string, MonitorInfo>, id: string, ended: MonitorEnd | null, at: number | null): boolean {
  const task = tasks.get(id)
  if (task?.kind !== 'shell') return false
  if (ended !== null && task.ended === null) tasks.set(id, { ...task, ended, lastAt: at ?? task.lastAt })
  return true
}

/** Terminal statuses shared by Monitor and Bash notices. */
const monitorEndOf = (status: string | undefined): MonitorEnd | null =>
  status === 'completed' || status === 'stopped' || status === 'failed' || status === 'killed' ? status : null

/** This turn's subagents, oldest first: every one still running, and the ones started since the last prompt. */
export function turnSubagents(all: readonly SubagentInfo[], turnStart: number | null): SubagentInfo[] {
  return all
    .filter((s) => s.state === 'running' || (turnStart !== null && s.startedAt >= turnStart))
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
}

/** Where a session's subagents live: <transcript without .jsonl>/subagents. */
export const subagentsDirOf = (transcript: string): string => path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')

/**
 * The transcript file of one subagent, or of one agent of a workflow run
 * (`<runId>~<agentId>`, under subagents/workflows/<runId>/), or null when the
 * id is not one Claude would write.
 */
export function subagentFileOf(transcript: string, agentId: string): string | null {
  const wf = /^([A-Za-z0-9_-]+)~([A-Za-z0-9_-]+)$/.exec(agentId)
  if (wf) return path.join(subagentsDirOf(transcript), 'workflows', wf[1], `agent-${wf[2]}.jsonl`)
  return /^[A-Za-z0-9_-]+$/.test(agentId) ? path.join(subagentsDirOf(transcript), `agent-${agentId}.jsonl`) : null
}

// ---- WORKFLOW RUNS (owner 2026-11-29: "deep research is not covered yet") ----
// Claude's Workflow tool (/deep-research and friends) runs a script that
// spawns its own agents, and the parent's turn ends on "Waiting for 1 dynamic
// workflow to finish". Claude keeps a run under
//   <session>/subagents/workflows/<runId>/agent-<id>.{meta.json,jsonl}
//   <session>/subagents/workflows/<runId>/journal.jsonl   started / result per agent
//   <session>/workflows/scripts/<name>-<runId>.js          its meta: name, phases
//   <session>/workflows/<runId>.json                       written when it ends: status
// One run is one child of the card, its agents listed by phase.

export interface Journal {
  /** Agents in the order they started, with their label and phase. */
  readonly started: readonly { readonly agentId: string; readonly label: string; readonly phase: string }[]
  readonly finished: ReadonlySet<string>
  readonly failed: ReadonlySet<string>
}

export function journalOf(lines: readonly string[]): Journal {
  const started: { agentId: string; label: string; phase: string }[] = []
  const finished = new Set<string>()
  const failed = new Set<string>()
  for (const rec of parseLines(lines)) {
    const agentId = typeof rec.agentId === 'string' ? rec.agentId : null
    if (!agentId) continue
    if (rec.type === 'started') {
      if (!started.some((a) => a.agentId === agentId)) started.push({ agentId, label: typeof rec.label === 'string' ? rec.label : agentId, phase: typeof rec.phase === 'string' ? rec.phase : '' })
    } else if (typeof rec.type === 'string' && /fail|error|kill|cancel/i.test(rec.type)) failed.add(agentId)
    else if ('result' in rec || rec.type === 'result') finished.add(agentId)
  }
  return { started, finished, failed }
}

/** The name, description and phases a workflow script declares in its `export const meta = {…}`. */
export function scriptMetaOf(text: string): { name: string | null; description: string | null; phases: string[] } {
  const at = text.indexOf('export const meta')
  if (at < 0) return { name: null, description: null, phases: [] }
  const end = text.indexOf('\n}', at)
  const meta = text.slice(at, end < 0 ? at + 4000 : end)
  const str = (key: string): string | null => new RegExp(`["']?\\b${key}["']?\\s*:\\s*(['"\`])((?:(?!\\1).)*)\\1`).exec(meta)?.[2] ?? null
  const phasesAt = meta.indexOf('phases')
  const phases = phasesAt < 0 ? [] : [...meta.slice(phasesAt).matchAll(/["']?title["']?\s*:\s*(['"`])((?:(?!\1).)*)\1/g)].map((m) => m[2])
  return { name: str('name'), description: str('description'), phases }
}

const RUN_FAILED = /fail|error|kill|cancel|abort/i

export interface RunInputs {
  readonly runId: string
  readonly journal: Journal
  /** Each started agent's facts (factsOf), when its files could be read. */
  readonly facts: ReadonlyMap<string, SubagentFacts>
  /** The run's end record (workflows/<runId>.json), once it exists. */
  readonly ended: { readonly status: string; readonly name?: string; readonly summary?: string } | null
  readonly script: { readonly name: string | null; readonly description: string | null; readonly phases: readonly string[] }
  /** When the run's directory came to be, for a run whose agents have not written yet. */
  readonly bornAt: number
}

/** A workflow run as one child of its card. */
export function workflowRunOf(r: RunInputs, ctx: SubagentContext): SubagentInfo {
  const agentFacts = r.journal.started.map((a) => r.facts.get(a.agentId))
  const starts = agentFacts.flatMap((f) => (f ? [f.startedAt] : []))
  const lasts = agentFacts.flatMap((f) => (f ? [f.lastAt] : []))
  const startedAt = starts.length > 0 ? Math.min(...starts) : r.bornAt
  const state: SubagentState = r.ended
    ? RUN_FAILED.test(r.ended.status) ? 'failed' : 'done'
    : ctx.processStartedAt !== null && startedAt >= ctx.processStartedAt ? 'running' : 'failed'
  const agents: WorkflowAgentInfo[] = r.journal.started.map((a) => {
    const f = r.facts.get(a.agentId)
    const own: SubagentState = r.journal.failed.has(a.agentId) ? 'failed' : r.journal.finished.has(a.agentId) || f?.finished || f?.ended ? 'done' : state === 'running' ? 'running' : state
    return { id: a.agentId, label: a.label, phase: a.phase, state: own, tokens: f?.tokens ?? 0, latest: f?.latest ?? '' }
  })
  const newest = r.journal.started[r.journal.started.length - 1]
  const done = agents.filter((a) => a.state === 'done').length
  const name = r.ended?.name ?? r.script.name ?? 'workflow'
  return {
    id: r.runId,
    type: name,
    description: oneLine(r.ended?.summary ?? r.script.description ?? name, 200),
    background: true,
    state,
    startedAt,
    lastAt: lasts.length > 0 ? Math.max(...lasts) : startedAt,
    tokens: agents.reduce((n, a) => n + a.tokens, 0),
    latest: newest ? `${newest.phase ? `${newest.phase} · ` : ''}${done}/${agents.length} agents done` : 'starting',
    workflow: { phases: r.script.phases, phase: newest?.phase || null, agents }
  }
}

/** The file's last `bytes`, as whole lines. Never throws. */
export async function tail(file: string, bytes: number): Promise<string[]> {
  try {
    const handle = await open(file, 'r')
    try {
      const { size } = await handle.stat()
      const start = Math.max(0, size - bytes)
      const buffer = Buffer.alloc(size - start)
      await handle.read(buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8').split('\n')
      return start > 0 ? lines.slice(1) : lines
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}

export const stamp = async (file: string): Promise<string | null> => {
  try {
    const s = await stat(file)
    return `${s.size}:${s.mtimeMs}`
  } catch {
    return null
  }
}
