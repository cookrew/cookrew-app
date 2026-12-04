/**
 * AN AGENT'S TODO LIST (owner 2026-12-04: agents push their todos to the top right).
 * Every harness already keeps one while it works, and writes it to its
 * transcript; nobody has to ask the agent for it:
 *
 * - Claude Code, today: TaskCreate {subject, activeForm} answered by
 *   "Task #N created successfully: …", then TaskUpdate {taskId, status}.
 * - Claude Code, before the task tools: TodoWrite {todos: [{content, status, activeForm}]},
 *   the whole list every time.
 * - Codex: the update_plan function call, {plan: [{step, status}]}, the whole
 *   list every time.
 *
 * One fold reads all three, record by record, so a reader can keep its place
 * in a growing file. The board's box at the top right shows what it says.
 * Pure: the main process, the phone and the demo share it.
 */

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface TodoItem {
  /** The harness's own id (Claude's task number), or the place in a whole-list write. */
  readonly id: string
  /** What is to be done, in one line. */
  readonly text: string
  /** What it says while it does it ("Running the tests"), when the harness gives one. */
  readonly active: string | null
  readonly status: TodoStatus
}

export interface TodoList {
  readonly items: readonly TodoItem[]
  /** When the agent last wrote to it (the record's own time), 0 when it never said. */
  readonly updatedAt: number
}

export interface TodoFold extends TodoList {
  /** Claude's TaskCreate calls still waiting for the result that names their number. */
  readonly creating: ReadonlyMap<string, { readonly text: string; readonly active: string | null }>
}

export const NO_TODOS: TodoFold = { items: [], updatedAt: 0, creating: new Map() }

type Rec = Record<string, unknown>

const asRec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v : null)
const MAX_TEXT = 200

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat
}

export function statusOf(v: unknown): TodoStatus | null {
  if (v === 'pending' || v === 'in_progress' || v === 'completed') return v
  return null
}

const timeOf = (rec: Rec): number => {
  const t = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN
  return Number.isFinite(t) ? t : 0
}

/** A whole-list write (TodoWrite's todos, update_plan's plan): what it lists, in order. */
function wholeList(rows: unknown, textKey: 'content' | 'step'): TodoItem[] | null {
  if (!Array.isArray(rows)) return null
  const items: TodoItem[] = []
  rows.forEach((row, i) => {
    const r = asRec(row)
    const text = str(r?.[textKey])
    const status = statusOf(r?.status)
    if (!r || !text || !status) return
    const active = str(r.activeForm)
    items.push({ id: String(i + 1), text: oneLine(text), active: active ? oneLine(active) : null, status })
  })
  return items
}

/** The text of a tool result, a string or a list of text parts. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => str(asRec(part)?.text) ?? '').join('\n')
}

const CREATED = /Task #(\w+) created/

/** Claude's TaskUpdate: a new status, a new subject, or deleted. */
function updated(items: readonly TodoItem[], input: Rec): TodoItem[] | null {
  const id = str(input.taskId)
  if (!id || !items.some((t) => t.id === id)) return null
  if (input.status === 'deleted') return items.filter((t) => t.id !== id)
  const status = statusOf(input.status)
  const subject = str(input.subject)
  const active = str(input.activeForm)
  if (!status && !subject && !active) return null
  return items.map((t) =>
    t.id === id
      ? { ...t, status: status ?? t.status, text: subject ? oneLine(subject) : t.text, active: active ? oneLine(active) : t.active }
      : t,
  )
}

/** One Claude assistant record's tool calls. */
function foldClaudeCalls(fold: TodoFold, parts: readonly unknown[], at: number): TodoFold {
  let next = fold
  for (const part of parts) {
    const p = asRec(part)
    if (p?.type !== 'tool_use') continue
    const input = asRec(p.input) ?? {}
    if (p.name === 'TodoWrite') {
      const items = wholeList(input.todos, 'content')
      if (items) next = { ...next, items, updatedAt: at }
    } else if (p.name === 'TaskCreate') {
      const subject = str(input.subject)
      const id = str(p.id)
      if (!subject || !id) continue
      const creating = new Map(next.creating)
      const active = str(input.activeForm)
      creating.set(id, { text: oneLine(subject), active: active ? oneLine(active) : null })
      next = { ...next, creating }
    } else if (p.name === 'TaskUpdate') {
      const items = updated(next.items, input)
      if (items) next = { ...next, items, updatedAt: at }
    }
  }
  return next
}

/** One Claude user record's tool results: a TaskCreate's answer names its number. */
function foldClaudeResults(fold: TodoFold, parts: readonly unknown[], at: number): TodoFold {
  let next = fold
  for (const part of parts) {
    const p = asRec(part)
    const callId = str(p?.tool_use_id)
    if (p?.type !== 'tool_result' || !callId) continue
    const asked = next.creating.get(callId)
    if (!asked) continue
    const creating = new Map(next.creating)
    creating.delete(callId)
    const number = CREATED.exec(resultText(p.content))?.[1]
    if (p.is_error === true || !number) {
      next = { ...next, creating }
      continue
    }
    const items = [...next.items.filter((t) => t.id !== number), { id: number, text: asked.text, active: asked.active, status: 'pending' as const }]
    next = { ...next, items, creating, updatedAt: at }
  }
  return next
}

/** Codex's update_plan: the arguments are a JSON string. */
function foldCodexPlan(fold: TodoFold, payload: Rec, at: number): TodoFold {
  if (payload.type !== 'function_call' || payload.name !== 'update_plan') return fold
  let args: Rec | null = null
  try {
    args = typeof payload.arguments === 'string' ? asRec(JSON.parse(payload.arguments)) : asRec(payload.arguments)
  } catch {
    return fold
  }
  const items = wholeList(args?.plan, 'step')
  return items ? { ...fold, items, updatedAt: at } : fold
}

/** Folds one transcript record (Claude's or Codex's) into the list. */
export function foldTodoRecord(fold: TodoFold, rec: Rec): TodoFold {
  if (rec.isSidechain === true) return fold
  const at = timeOf(rec)
  if (rec.type === 'response_item') {
    const payload = asRec(rec.payload)
    return payload ? foldCodexPlan(fold, payload, at) : fold
  }
  // Rollouts before late 2025 wrote the call bare, without the response_item envelope.
  if (rec.type === 'function_call') return foldCodexPlan(fold, rec, at)
  const content = asRec(rec.message)?.content
  if (!Array.isArray(content)) return fold
  if (rec.type === 'assistant') return foldClaudeCalls(fold, content, at)
  if (rec.type === 'user') return foldClaudeResults(fold, content, at)
  return fold
}

/** Folds raw JSONL lines; a line that is not a record is skipped. */
export function foldTodoLines(lines: readonly string[], before: TodoFold = NO_TODOS): TodoFold {
  let fold = before
  for (const line of lines) {
    if (line.trim().length === 0) continue
    try {
      const rec = asRec(JSON.parse(line))
      if (rec) fold = foldTodoRecord(fold, rec)
    } catch {
      // A torn last line: the next read has it whole.
    }
  }
  return fold
}

/** The list a reader sees, without the fold's bookkeeping. */
export const todoListOf = (fold: TodoFold): TodoList => ({ items: fold.items, updatedAt: fold.updatedAt })

/** How far along it is. */
export function todoProgress(items: readonly TodoItem[]): { done: number; total: number; doing: TodoItem | null } {
  let done = 0
  let doing: TodoItem | null = null
  for (const t of items) {
    if (t.status === 'completed') done += 1
    else if (t.status === 'in_progress' && doing === null) doing = t
  }
  return { done, total: items.length, doing }
}

/** Still something to do: an empty or finished list is not on the board. */
export const hasOpenTodos = (items: readonly TodoItem[]): boolean => items.some((t) => t.status !== 'completed')

/** Two lists say the same thing: the push is skipped when nothing a reader sees has moved. */
export function sameTodos(a: readonly TodoItem[], b: readonly TodoItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]
      return x.id === y.id && x.text === y.text && x.status === y.status && x.active === y.active
    })
  )
}
