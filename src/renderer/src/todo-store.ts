// EACH AGENT'S TODO LIST (src/shared/agent-todos.ts), per card: the board's box
// at the top right counts them, and each change a card pushes drops a line
// under the box (board-todos.ts · todoPushOf).

import { registerScopeState } from './machine-scope'
import { useSyncExternalStore } from 'react'
import { KeyedStore } from './keyed-store'
import type { TodoList } from '../../shared/agent-todos'
import { todoPushOf, type TodoPush } from './board-todos'

export const todoStore = new KeyedStore<TodoList>()

type PushListener = (terminalId: string, push: TodoPush) => void
const pushListeners = new Set<PushListener>()

// One machine's agents' lists.
registerScopeState('agent todos', () => todoStore.clear())

/** A card's list arrived. A change a reader would notice is pushed to the box. */
export function setTodos(terminalId: string, list: TodoList): void {
  const before = todoStore.get(terminalId)
  if (list.items.length === 0) todoStore.delete(terminalId)
  else todoStore.set(terminalId, list)
  const push = todoPushOf(before?.items, list.items)
  if (push) for (const cb of pushListeners) cb(terminalId, push)
}

/** Every card's list at once (a snapshot): nothing in it is news, so nothing is pushed. */
export function replaceTodos(lists: Record<string, TodoList>): void {
  for (const id of Object.keys(todoStore.getSnapshot())) if (!lists[id]?.items.length) todoStore.delete(id)
  for (const [id, list] of Object.entries(lists)) if (list.items.length > 0) todoStore.set(id, list)
}

/** Listen for the lines the box drops (one per change a card pushes). */
export function onTodoPush(cb: PushListener): () => void {
  pushListeners.add(cb)
  return () => pushListeners.delete(cb)
}

const subscribeAll = (cb: () => void): (() => void) => todoStore.subscribeGlobal(cb)
const readAll = (): Record<string, TodoList> => todoStore.getSnapshot()

/** Every card's list. Re-renders when any list moves. */
export function useAllTodos(): Record<string, TodoList> {
  return useSyncExternalStore(subscribeAll, readAll, readAll)
}
