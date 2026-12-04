import { hasOpenTodos, type TodoItem, type TodoList } from '../../shared/agent-todos'
import type { AgentPhase, AgentRow } from './agent-rows'
import { FINISHED_SHOWN_MS, termsOf } from './board-todos'

/**
 * THE BOARD BY TASK (owner 2026-12-04, second pass): the board is not a list
 * of agents with a todo card on top, it is the same information laid out by
 * where each task stands, in progress, to do, done. A task is an item of an
 * agent's own todo list; an agent that keeps none has one task, the prompt
 * it was given. Every task carries the agent that claimed it and one line of
 * what that agent is doing, and every todo is tied to the prompt it serves.
 * Pure: rows and lists in, lanes out.
 */

export type Lane = 'doing' | 'todo' | 'done'
export const LANES: readonly Lane[] = ['doing', 'todo', 'done']

/** The tone of a task's one line: what colour says about the agent. */
export type GistTone = 'working' | 'waiting' | 'failed' | 'done' | 'quiet'

export interface LaneTask {
  readonly key: string
  readonly lane: Lane
  /** The task in a line: a todo's words (what it says while it does it, when doing), or the prompt. */
  readonly text: string
  /** A todo of the agent's own list, or the prompt itself. */
  readonly source: 'todo' | 'prompt'
  readonly row: AgentRow
  /** The prompt this todo serves; null when the task IS the prompt. */
  readonly prompt: string | null
  /** One line of what its agent is doing about it. */
  readonly gist: { readonly text: string; readonly tone: GistTone }
}

export type Lanes = Record<Lane, LaneTask[]>

const BUSY: ReadonlySet<AgentPhase> = new Set<AgentPhase>(['working', 'waiting', 'failed'])
const NEEDS: Record<AgentPhase, number> = { waiting: 0, failed: 1, working: 2, done: 3, offline: 4, quiet: 5 }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The user's prompt, as the board names it: Sous's recap, else the ask, else the brief. */
export function promptOf(row: AgentRow): string | null {
  const said = row.turn?.title ?? row.turn?.ask ?? row.brief ?? null
  return said && said.trim() ? oneLine(said) : null
}

/** What the agent is saying now: its live line, its reply, or its screen. */
function liveLine(row: AgentRow): string | null {
  const said = row.turn?.latest?.text ?? row.turn?.tail ?? null
  return said && said.trim() ? oneLine(said) : null
}

function toneOf(phase: AgentPhase): GistTone {
  switch (phase) {
    case 'working':
    case 'waiting':
    case 'failed':
    case 'done':
      return phase
    default:
      return 'quiet'
  }
}

/** The agent's own line, as the board says it (NEEDS YOU leads a question). */
function agentGist(row: AgentRow): LaneTask['gist'] {
  const said = liveLine(row)
  const tone = toneOf(row.phase)
  if (row.phase === 'waiting') return { text: said && !/^needs (you|your)\b/i.test(said) ? `Needs you · ${said}` : said ?? 'Needs you', tone }
  if (row.phase === 'failed') return { text: row.refused ? `Refused · ${oneLine(row.refused)}` : said ?? 'Failed', tone }
  return { text: said ?? (tone === 'working' ? 'Working' : 'Resting'), tone }
}

/** The list the board reads for an agent: an open one, or one finished a moment ago. */
function listOf(todos: Readonly<Record<string, TodoList>>, id: string, now: number): readonly TodoItem[] {
  const list = todos[id]
  if (!list || list.items.length === 0) return []
  if (!hasOpenTodos(list.items) && now - list.updatedAt > FINISHED_SHOWN_MS) return []
  return list.items
}

function tasksOf(row: AgentRow, items: readonly TodoItem[]): LaneTask[] {
  const prompt = promptOf(row)
  const gist = agentGist(row)
  const busy = BUSY.has(row.phase)
  const doing = items.filter((t) => t.status === 'in_progress')
  const open = hasOpenTodos(items)
  const todo = (t: TodoItem, lane: Lane, line: LaneTask['gist']): LaneTask => ({
    key: `${row.id}:todo:${t.id}:${t.text}`,
    lane,
    text: lane === 'doing' ? t.active ?? t.text : t.text,
    source: 'todo',
    row,
    prompt,
    gist: line,
  })
  const out: LaneTask[] = []
  // What it claimed: each todo in progress, or, keeping none, the prompt it is on.
  for (const t of doing) out.push(todo(t, 'doing', gist))
  // An agent on the board always has a line: one whose prompt was never seen still did something.
  if (doing.length === 0 && (busy || !open)) {
    out.push({
      key: `${row.id}:prompt`,
      lane: busy ? 'doing' : 'done',
      text: prompt ?? (busy ? 'Working' : 'Its last turn'),
      source: 'prompt',
      row,
      prompt: null,
      gist,
    })
  }
  const first = doing[0]
  const waitsOn = first ? `After “${first.text}”` : busy ? 'Queued' : 'Not started'
  for (const t of items) if (t.status === 'pending') out.push(todo(t, 'todo', { text: waitsOn, tone: 'quiet' }))
  const finishedLine: LaneTask['gist'] = open
    ? { text: first ? `Done · now “${first.active ?? first.text}”` : 'Done', tone: 'done' }
    : { ...gist, tone: busy ? gist.tone : 'done' }
  for (const t of items) if (t.status === 'completed') out.push(todo(t, 'done', finishedLine))
  return out
}

const matches = (task: LaneTask, terms: readonly string[]): boolean => {
  const corpus = `${task.text} ${task.prompt ?? ''} ${task.row.name} ${task.row.workspaceName} ${task.gist.text}`.toLowerCase()
  return terms.every((t) => corpus.includes(t))
}

/**
 * Every task the board knows, by lane. In progress, whoever needs you leads;
 * otherwise the newest work first, an agent's tasks kept together in its own
 * order. Searching keeps the tasks that say every word, and every task of an
 * agent the search found by name or by its history (`matched`).
 */
export function taskLanes(
  rows: readonly AgentRow[],
  todos: Readonly<Record<string, TodoList>>,
  options: { query?: string; matched?: ReadonlySet<string>; now?: number } = {},
): Lanes {
  const now = options.now ?? Date.now()
  const terms = termsOf(options.query ?? '')
  const ordered = [...rows].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const lanes: Lanes = { doing: [], todo: [], done: [] }
  for (const row of ordered) {
    const keepAll = terms.length === 0 || options.matched?.has(row.id) === true
    for (const task of tasksOf(row, listOf(todos, row.id, now))) {
      if (keepAll || matches(task, terms)) lanes[task.lane].push(task)
    }
  }
  // Stable: within a rank, the recency order above holds.
  lanes.doing.sort((a, b) => NEEDS[a.row.phase] - NEEDS[b.row.phase])
  return lanes
}

/** Whether a task starts a new run under its prompt (the line that ties the run to the prompt is drawn once). */
export function startsRun(tasks: readonly LaneTask[], i: number): boolean {
  const t = tasks[i]
  if (t.source !== 'todo' || t.prompt === null) return false
  const before = tasks[i - 1]
  return !before || before.row.id !== t.row.id || before.prompt !== t.prompt || before.source !== 'todo'
}
