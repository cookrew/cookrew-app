import { describe, expect, it } from 'vitest'
import { NO_TODOS, foldTodoLines, hasOpenTodos, sameTodos, todoListOf, todoProgress } from '../src/shared/agent-todos'

const at = (s: number): string => new Date(Date.UTC(2026, 11, 4, 3, 0, s)).toISOString()
const line = (rec: unknown): string => JSON.stringify(rec)

const claudeCall = (s: number, id: string, name: string, input: unknown): string =>
  line({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
const claudeResult = (s: number, id: string, content: unknown, isError = false): string =>
  line({ type: 'user', timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } })

describe('Claude task tools (TaskCreate / TaskUpdate)', () => {
  it('adds a task once its result names its number, then moves its status', () => {
    const fold = foldTodoLines([
      claudeCall(1, 'tu1', 'TaskCreate', { subject: 'Parse the transcript', description: 'x', activeForm: 'Parsing the transcript' }),
      claudeResult(2, 'tu1', 'Task #1 created successfully: Parse the transcript'),
      claudeCall(3, 'tu2', 'TaskCreate', { subject: 'Draw the board', activeForm: 'Drawing the board' }),
      claudeResult(4, 'tu2', [{ type: 'text', text: 'Task #2 created successfully: Draw the board' }]),
      claudeCall(5, 'tu3', 'TaskUpdate', { taskId: '1', status: 'in_progress' }),
    ])
    expect(fold.items).toEqual([
      { id: '1', text: 'Parse the transcript', active: 'Parsing the transcript', status: 'in_progress' },
      { id: '2', text: 'Draw the board', active: 'Drawing the board', status: 'pending' },
    ])
    expect(fold.updatedAt).toBe(Date.parse(at(5)))
    expect(fold.creating.size).toBe(0)
  })

  it('waits for the result: a call alone adds nothing, a failed one never does', () => {
    const asked = foldTodoLines([claudeCall(1, 'tu1', 'TaskCreate', { subject: 'A' })])
    expect(asked.items).toEqual([])
    const failed = foldTodoLines([claudeResult(2, 'tu1', 'Error: no', true)], asked)
    expect(failed.items).toEqual([])
    expect(failed.creating.size).toBe(0)
  })

  it('keeps its place across reads, renames and deletes', () => {
    const first = foldTodoLines([
      claudeCall(1, 'a', 'TaskCreate', { subject: 'One' }),
      claudeResult(2, 'a', 'Task #1 created successfully: One'),
    ])
    const second = foldTodoLines(
      [
        claudeCall(3, 'b', 'TaskCreate', { subject: 'Two' }),
        claudeResult(4, 'b', 'Task #2 created successfully: Two'),
        claudeCall(5, 'c', 'TaskUpdate', { taskId: '1', subject: 'One, renamed', status: 'completed' }),
        claudeCall(6, 'd', 'TaskUpdate', { taskId: '2', status: 'deleted' }),
        claudeCall(7, 'e', 'TaskUpdate', { taskId: '9', status: 'completed' }),
      ],
      first,
    )
    expect(second.items).toEqual([{ id: '1', text: 'One, renamed', active: null, status: 'completed' }])
    expect(second.updatedAt).toBe(Date.parse(at(6)))
  })

  it("ignores a subagent's own list", () => {
    const fold = foldTodoLines([
      line({ type: 'assistant', isSidechain: true, timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'x', name: 'TodoWrite', input: { todos: [{ content: 'Sub', status: 'pending' }] } }] } }),
    ])
    expect(fold.items).toEqual([])
  })
})

describe('Claude TodoWrite', () => {
  it('replaces the list with each write', () => {
    const fold = foldTodoLines([
      claudeCall(1, 't1', 'TodoWrite', { todos: [{ content: 'A', status: 'pending', activeForm: 'Doing A' }, { content: 'B', status: 'pending' }] }),
      claudeCall(2, 't2', 'TodoWrite', { todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }, { content: 'B', status: 'in_progress' }, { content: 'bad', status: 'nope' }] }),
    ])
    expect(fold.items).toEqual([
      { id: '1', text: 'A', active: 'Doing A', status: 'completed' },
      { id: '2', text: 'B', active: null, status: 'in_progress' },
    ])
  })
})

describe('Codex update_plan', () => {
  const plan = (s: number, steps: unknown): string =>
    line({ type: 'response_item', timestamp: at(s), payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ explanation: 'x', plan: steps }), call_id: 'c' } })

  it('replaces the list with each plan, and survives a torn line', () => {
    const fold = foldTodoLines([
      plan(1, [{ step: 'Read the code', status: 'in_progress' }, { step: 'Write the fix', status: 'pending' }]),
      '{"type":"response_item","pay',
      line({ type: 'response_item', timestamp: at(2), payload: { type: 'function_call', name: 'shell', arguments: '{}' } }),
    ])
    expect(todoListOf(fold)).toEqual({
      items: [
        { id: '1', text: 'Read the code', active: null, status: 'in_progress' },
        { id: '2', text: 'Write the fix', active: null, status: 'pending' },
      ],
      updatedAt: Date.parse(at(1)),
    })
  })

  it('reads the older bare function_call record too', () => {
    const bare = line({ type: 'function_call', id: 'fc_1', name: 'update_plan', arguments: JSON.stringify({ plan: [{ status: 'in_progress', step: 'Create docker bridge network' }] }) })
    expect(foldTodoLines([bare]).items).toEqual([{ id: '1', text: 'Create docker bridge network', active: null, status: 'in_progress' }])
  })

  it('cuts a long step to one line', () => {
    const fold = foldTodoLines([plan(1, [{ step: `a\n${'b'.repeat(400)}`, status: 'pending' }])])
    expect(fold.items[0].text.length).toBe(200)
    expect(fold.items[0].text).not.toContain('\n')
  })
})

describe('reading a list', () => {
  const items = foldTodoLines([
    claudeCall(1, 't', 'TodoWrite', {
      todos: [
        { content: 'A', status: 'completed' },
        { content: 'B', status: 'in_progress' },
        { content: 'C', status: 'pending' },
      ],
    }),
  ]).items

  it('says how far along it is', () => {
    expect(todoProgress(items)).toEqual({ done: 1, total: 3, doing: items[1] })
    expect(hasOpenTodos(items)).toBe(true)
    expect(hasOpenTodos(items.map((t) => ({ ...t, status: 'completed' as const })))).toBe(false)
    expect(hasOpenTodos(NO_TODOS.items)).toBe(false)
  })

  it('compares what a reader sees', () => {
    expect(sameTodos(items, [...items])).toBe(true)
    expect(sameTodos(items, items.map((t, i) => (i === 2 ? { ...t, status: 'in_progress' as const } : t)))).toBe(false)
  })
})
