// AN ALMA CARD'S SUBAGENTS (Alma's Task tool, `alma thread spawn`).
//
// Alma keeps every task in ~/.config/alma/tasks/tasks.json: its prompt, its
// subagent type, status ('completed' | 'failed' | while it runs, anything
// else), and parentThreadId, which is the thread a Cookrew card is bound to
// (almaThreadId). Its tool calls are lines in tasks/logs/<taskId>.jsonl:
//   {"role":"tool","content":"✅ #2 Bash {…args}\n→ {…result}"}   (❌ when it failed)
// The card's children are its thread's tasks; a task's transcript is one
// exchange built from its prompt, those lines and its result (almaBlockOf).

import { homedir } from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import type { SubagentInfo, SubagentState } from '../shared/subagents'
import type { TraceBlock, TraceToolCall } from '../shared/trace-blocks'
import { asRec, oneLine, parseLines, stamp, tail, type Rec } from './subagents'

export const defaultAlmaTasksDir = (): string => path.join(homedir(), '.config', 'alma', 'tasks')

/** A task that has not ended and has not moved for this long is not running any more. */
export const ALMA_STALL_MS = 30 * 60_000
const LOG_BYTES = 256 * 1024

export interface AlmaTask {
  readonly id: string
  readonly parentThreadId: string | null
  readonly description: string
  readonly prompt: string
  readonly type: string
  readonly status: string
  readonly background: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly result: string
  readonly error: string | null
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const ms = (v: unknown): number => {
  const t = Date.parse(str(v))
  return Number.isFinite(t) ? t : 0
}

export function almaTasksOf(text: string): AlmaTask[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return []
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(asRec(raw)?.tasks) ? (asRec(raw)?.tasks as unknown[]) : []
  return list.flatMap((item): AlmaTask[] => {
    const t = asRec(item)
    if (!t || typeof t.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(t.id)) return []
    const result = asRec(t.result)
    return [
      {
        id: t.id,
        parentThreadId: typeof t.parentThreadId === 'string' ? t.parentThreadId : null,
        description: str(t.description),
        prompt: str(t.prompt),
        type: str(t.agentProfileName) || str(t.subagentType) || 'task',
        status: str(t.status) || 'running',
        background: t.runInBackground === true,
        createdAt: ms(t.createdAt),
        updatedAt: ms(t.updatedAt) || ms(t.createdAt),
        result: str(result?.result),
        error: str(result?.error) || str(t.error) || null
      }
    ]
  })
}

export function almaStateOf(task: AlmaTask, now: number): SubagentState {
  if (task.status === 'completed') return 'done'
  if (/fail|error|cancel|abort|kill/i.test(task.status)) return 'failed'
  return now - task.updatedAt < ALMA_STALL_MS ? 'running' : 'failed'
}

/** One tool line of a task's log: `✅ #2 Bash {args}\n→ {result}`. */
export function almaToolOf(content: string): (TraceToolCall & { failed: boolean }) | null {
  const m = /^(✅|❌)\s*#\d+\s+(\S+)\s*([\s\S]*)$/.exec(content)
  if (!m) return null
  const [head, ...rest] = m[3].split('\n→ ')
  return { tool: m[2], args: head.trim().slice(0, 400), result: rest.join('\n→ ').trim().slice(0, 600), failed: m[1] === '❌' }
}

const toolsOf = (lines: readonly string[]): (TraceToolCall & { failed: boolean })[] =>
  parseLines(lines).flatMap((r: Rec) => (r.role === 'tool' && typeof r.content === 'string' ? [almaToolOf(r.content)].filter((t): t is TraceToolCall & { failed: boolean } => t !== null) : []))

export function almaInfoOf(task: AlmaTask, lines: readonly string[], now: number): SubagentInfo {
  const tools = toolsOf(lines)
  const last = tools[tools.length - 1]
  const state = almaStateOf(task, now)
  return {
    id: task.id,
    type: task.type,
    description: oneLine(task.description || task.prompt, 200),
    background: task.background,
    state,
    startedAt: task.createdAt,
    lastAt: task.updatedAt,
    tokens: 0,
    latest: state !== 'running' && (task.result || task.error) ? oneLine(task.error ?? task.result) : last ? oneLine(`${last.tool} ${last.args}`) : ''
  }
}

/** A task as one exchange for the chat view: its prompt, its tool calls, its result. */
export function almaBlockOf(task: AlmaTask, lines: readonly string[], now: number): TraceBlock {
  const state = almaStateOf(task, now)
  return {
    id: `alma-task-${task.id}`,
    index: 1,
    prompt: task.prompt || task.description,
    reply: task.result || (task.error ? `Stopped: ${task.error}` : ''),
    activity: toolsOf(lines).map(({ failed: _failed, ...call }) => call),
    startedAt: task.createdAt,
    endedAt: task.updatedAt,
    final: state !== 'running',
    ...(state === 'failed' ? { outcome: 'failed' as const } : {})
  }
}

export class AlmaTaskReader {
  private tasks: { key: string; tasks: AlmaTask[] } | null = null
  private readonly logs = new Map<string, { key: string; lines: string[] }>()

  constructor(private readonly dir: string = defaultAlmaTasksDir()) {}

  /** The file whose changes move a card's tasks: watched for a task transcript (latest-watch). */
  get tasksFile(): string {
    return path.join(this.dir, 'tasks.json')
  }

  async read(threadId: string, now: number = Date.now()): Promise<SubagentInfo[]> {
    const mine = (await this.all()).filter((t) => t.parentThreadId === threadId)
    const out: SubagentInfo[] = []
    for (const t of mine) out.push(almaInfoOf(t, await this.logOf(t.id), now))
    return out.sort((a, b) => a.startedAt - b.startedAt)
  }

  async block(taskId: string, now: number = Date.now()): Promise<TraceBlock | null> {
    const task = (await this.all()).find((t) => t.id === taskId)
    return task ? almaBlockOf(task, await this.logOf(task.id), now) : null
  }

  private async all(): Promise<AlmaTask[]> {
    const key = await stamp(this.tasksFile)
    if (key === null) return []
    if (this.tasks?.key === key) return this.tasks.tasks
    const tasks = almaTasksOf(await readFile(this.tasksFile, 'utf8').catch(() => '[]'))
    this.tasks = { key, tasks }
    return tasks
  }

  private async logOf(taskId: string): Promise<string[]> {
    const file = path.join(this.dir, 'logs', `${taskId}.jsonl`)
    const key = await stamp(file)
    if (key === null) return []
    const hit = this.logs.get(file)
    if (hit && hit.key === key) return hit.lines
    const lines = await tail(file, LOG_BYTES)
    this.logs.set(file, { key, lines })
    return lines
  }
}
