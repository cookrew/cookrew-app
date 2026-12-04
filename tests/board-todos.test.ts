import { describe, expect, it } from 'vitest'
import { markTerms, pushWords, todoPushOf, todoTotals } from '../src/renderer/src/board-todos'
import type { TodoItem, TodoList, TodoStatus } from '../src/shared/agent-todos'

const item = (id: string, text: string, status: TodoStatus, active: string | null = null): TodoItem => ({ id, text, active, status })
const NOW = 1_800_000_000_000

describe('what a change pushes to the box', () => {
  const a = item('1', 'Draft the changelog', 'pending', 'Drafting the changelog')
  const b = item('2', 'Tag 2.4.0', 'pending')

  it('says new todos, by count, naming the first', () => {
    const push = todoPushOf(undefined, [a, b])
    expect(push).toMatchObject({ kind: 'added', count: 2, item: a, done: 0, total: 2 })
    expect(pushWords(push!)).toEqual({ mark: '+2 todos', text: 'Draft the changelog' })
  })

  it('says what it started, in the words it says while doing it', () => {
    const push = todoPushOf([a, b], [{ ...a, status: 'in_progress' }, b])
    expect(push?.kind).toBe('started')
    expect(pushWords(push!)).toEqual({ mark: 'doing', text: 'Drafting the changelog' })
  })

  it('says what it finished and what it moved on to', () => {
    const push = todoPushOf([{ ...a, status: 'in_progress' }, b], [{ ...a, status: 'completed' }, { ...b, status: 'in_progress' }])
    expect(push).toMatchObject({ kind: 'finished', item: { id: '1' }, next: { id: '2' }, done: 1, total: 2 })
  })

  it('says all done when the last one is ticked', () => {
    const push = todoPushOf([{ ...a, status: 'completed' }, { ...b, status: 'in_progress' }], [{ ...a, status: 'completed' }, { ...b, status: 'completed' }])
    expect(push?.kind).toBe('all-done')
  })

  it('pushes nothing when nothing a reader sees moved, or the list emptied', () => {
    expect(todoPushOf([a, b], [a, b])).toBeNull()
    expect(todoPushOf([a, b], [])).toBeNull()
  })

  it('reads a whole-list rewrite (same places, new words) as new todos', () => {
    const push = todoPushOf([a, b], [item('1', 'Something else', 'pending'), b])
    expect(push).toMatchObject({ kind: 'added', count: 1, item: { text: 'Something else' } })
  })
})

describe('the closed box', () => {
  const lists: Record<string, TodoList> = {
    p: { updatedAt: NOW, items: [item('1', 'Draft', 'completed'), item('2', 'Review', 'pending'), item('3', 'Tag', 'pending')] },
    r: { updatedAt: NOW, items: [item('1', 'Read the diff', 'completed'), item('2', 'Flag breaking changes', 'in_progress')] },
    w: { updatedAt: NOW, items: [item('1', 'Old guide', 'completed')] },
  }

  it('counts what is still open, over the agents with something open', () => {
    expect(todoTotals(lists)).toEqual({ open: 3, agents: 2, done: 2, total: 5 })
  })
})

describe('marking the search words', () => {
  it('cuts the line where each word is, case-blind, overlaps merged', () => {
    expect(markTerms('Flag breaking changes', ['break', 'king'])).toEqual([
      { text: 'Flag ', hit: false },
      { text: 'breaking', hit: true },
      { text: ' changes', hit: false },
    ])
    expect(markTerms('abc', [])).toEqual([{ text: 'abc', hit: false }])
  })
})
