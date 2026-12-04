// THE DEMO'S TODO LISTS. The demo has no transcripts of its own, so a script
// (the site fixture, a test, the console) hands it transcript LINES, in the
// harness's own format, and they go through the same fold the main process
// uses (shared/agent-todos.ts): what the board shows is what the parser read.
//
//   window.__demoTodoLines('rr-planner', [jsonl, …])   // append to its transcript
//   window.__demoTodoReset()                           // every list gone
import { NO_TODOS, foldTodoLines, sameTodos, todoListOf, type TodoFold, type TodoList } from '../../shared/agent-todos'
import type { CookrewApi } from './api'

type Row = { terminalId: string; todos: TodoList }

export function demoTodos(): Pick<CookrewApi, 'listTodos' | 'onTerminalTodos' | 'onTodosSnapshot'> {
  const folds = new Map<string, TodoFold>()
  const rowListeners = new Set<(row: Row) => void>()
  const allListeners = new Set<(lists: Record<string, TodoList>) => void>()
  const lists = (): Record<string, TodoList> => Object.fromEntries([...folds].map(([id, f]) => [id, todoListOf(f)]))

  if (typeof window !== 'undefined') {
    const hooks = window as unknown as {
      __demoTodoLines?: (terminalId: string, lines: readonly string[]) => void
      __demoTodoReset?: () => void
    }
    hooks.__demoTodoLines = (terminalId, lines) => {
      const before = folds.get(terminalId) ?? NO_TODOS
      const after = foldTodoLines(lines, before)
      folds.set(terminalId, after)
      if (sameTodos(before.items, after.items)) return
      const row = { terminalId, todos: todoListOf(after) }
      for (const cb of rowListeners) cb(row)
    }
    hooks.__demoTodoReset = () => {
      folds.clear()
      for (const cb of allListeners) cb({})
    }
  }

  return {
    listTodos: () => Promise.resolve(lists()),
    onTerminalTodos: (cb) => {
      rowListeners.add(cb)
      return () => rowListeners.delete(cb)
    },
    onTodosSnapshot: (cb) => {
      allListeners.add(cb)
      return () => allListeners.delete(cb)
    },
  }
}
