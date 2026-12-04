import { hasOpenTodos, sameTodos, todoProgress, type TodoItem, type TodoList } from '../../shared/agent-todos'

/**
 * THE BOARD'S TODOS (owner 2026-12-04: agents push their todos to the top
 * right). The box counts what is still open; each change a card makes drops a
 * line under the box; the board, open, lists every agent's list above the
 * agents, and its search finds a todo by any word in it. Pure, so the rules
 * are testable without a DOM.
 */

/** What one change to a card's list says, in the line under the box. */
export interface TodoPush {
  readonly kind: 'added' | 'started' | 'finished' | 'all-done'
  /** The item the line names: the first new one, the one started, the one finished. */
  readonly item: TodoItem
  /** After a finished item, the one it moved on to. */
  readonly next: TodoItem | null
  /** How many were added. */
  readonly count: number
  readonly done: number
  readonly total: number
}

const keyOf = (t: TodoItem): string => `${t.id}\u0000${t.text}`

/** The news in a card's new list, or null when nothing a reader sees has moved. */
export function todoPushOf(before: readonly TodoItem[] | undefined, after: readonly TodoItem[]): TodoPush | null {
  if (after.length === 0) return null
  const prev = before ?? []
  if (sameTodos(prev, after)) return null
  const was = new Map(prev.map((t) => [keyOf(t), t.status]))
  const added = after.filter((t) => !was.has(keyOf(t)))
  const finished = after.filter((t) => t.status === 'completed' && was.has(keyOf(t)) && was.get(keyOf(t)) !== 'completed')
  const started = after.filter((t) => t.status === 'in_progress' && was.get(keyOf(t)) !== 'in_progress')
  const { done, total } = todoProgress(after)
  const base = { done, total, next: null, count: added.length }
  if (finished.length > 0 && !hasOpenTodos(after)) return { ...base, kind: 'all-done', item: finished[finished.length - 1] }
  if (added.length > 0) return { ...base, kind: 'added', item: added[0] }
  if (finished.length > 0) return { ...base, kind: 'finished', item: finished[finished.length - 1], next: started[0] ?? null }
  if (started.length > 0) return { ...base, kind: 'started', item: started[0] }
  return null
}

/** Who a list belongs to, as the board names them. */
export interface TodoAgent {
  readonly id: string
  readonly name: string
  readonly preset: string
  readonly workspaceId: string
  readonly workspaceName: string
}

export interface TodoGroup {
  readonly agent: TodoAgent
  /** In the order they are read: doing, then to do, then done. */
  readonly items: readonly TodoItem[]
  readonly done: number
  readonly total: number
  readonly doing: TodoItem | null
  readonly updatedAt: number
  /** Searching: how many of its items matched. */
  readonly hits: number
}

/** A finished list stays on the board this long, so its last tick is seen. */
export const FINISHED_SHOWN_MS = 10 * 60_000

const RANK: Record<TodoItem['status'], number> = { in_progress: 0, pending: 1, completed: 2 }

export const termsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)

const matches = (corpus: string, terms: readonly string[]): boolean => terms.every((t) => corpus.includes(t))

/** Every agent's list for the board: open first by who is doing something, newest first. */
export function todoGroups(
  lists: Readonly<Record<string, TodoList>>,
  agentOf: (id: string) => TodoAgent | null,
  query = '',
  now: number = Date.now(),
): TodoGroup[] {
  const terms = termsOf(query)
  const out: TodoGroup[] = []
  for (const [id, list] of Object.entries(lists)) {
    const agent = agentOf(id)
    if (!agent || list.items.length === 0) continue
    if (!hasOpenTodos(list.items) && now - list.updatedAt > FINISHED_SHOWN_MS) continue
    const who = `${agent.name} ${agent.workspaceName}`.toLowerCase()
    const shown =
      terms.length === 0
        ? list.items
        : list.items.filter((t) => matches(`${t.text} ${t.active ?? ''} ${who}`.toLowerCase(), terms))
    if (shown.length === 0) continue
    const { done, total, doing } = todoProgress(list.items)
    const items = [...shown].sort((a, b) => RANK[a.status] - RANK[b.status])
    out.push({ agent, items, done, total, doing, updatedAt: list.updatedAt, hits: terms.length === 0 ? 0 : shown.length })
  }
  return out.sort((a, b) => Number(b.doing !== null) - Number(a.doing !== null) || b.updatedAt - a.updatedAt)
}

/** What the box says while the board is closed: open items, over how many agents. */
export function todoTotals(lists: Readonly<Record<string, TodoList>>): { open: number; agents: number; done: number; total: number } {
  let open = 0
  let agents = 0
  let done = 0
  let total = 0
  for (const list of Object.values(lists)) {
    if (!hasOpenTodos(list.items)) continue
    const p = todoProgress(list.items)
    agents += 1
    open += p.total - p.done
    done += p.done
    total += p.total
  }
  return { open, agents, done, total }
}

/** A line cut where a search word is, so the board can mark it. */
export function markTerms(text: string, terms: readonly string[]): { text: string; hit: boolean }[] {
  if (terms.length === 0) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  const marked = new Array<boolean>(text.length).fill(false)
  for (const term of terms) {
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + term.length)) {
      marked.fill(true, at, at + term.length)
    }
  }
  const parts: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1]
    if (last && last.hit === marked[i]) parts[parts.length - 1] = { text: last.text + text[i], hit: last.hit }
    else parts.push({ text: text[i], hit: marked[i] })
  }
  return parts
}

/** The line a push drops under the box. */
export function pushWords(push: TodoPush): { mark: string; text: string } {
  switch (push.kind) {
    case 'added':
      return { mark: push.count === 1 ? '+1 todo' : `+${push.count} todos`, text: push.item.text }
    case 'started':
      return { mark: 'doing', text: push.item.active ?? push.item.text }
    case 'finished':
      return { mark: 'done', text: push.item.text }
    case 'all-done':
      return { mark: 'all done', text: push.item.text }
  }
}
