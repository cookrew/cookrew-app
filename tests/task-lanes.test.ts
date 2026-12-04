import { describe, expect, it } from 'vitest'
import { startsRun, taskLanes } from '../src/renderer/src/task-lanes'
import type { AgentPhase, AgentRow } from '../src/renderer/src/agent-rows'
import type { TodoItem, TodoList, TodoStatus } from '../src/shared/agent-todos'

const NOW = 1_800_000_000_000

function row(id: string, phase: AgentPhase, at: number, turn: Partial<NonNullable<AgentRow['turn']>> = {}): AgentRow {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    preset: 'Claude Code',
    role: null,
    orch: false,
    active: true,
    workspaceId: 'w',
    workspaceName: 'Release Room',
    cwd: '~',
    spawnedAt: 0,
    phase,
    turn: { title: null, ask: null, tools: [], latest: null, pendingInput: null, tail: null, ...turn },
    turnCount: 1,
    lastActivityAt: at,
  }
}

const item = (id: string, text: string, status: TodoStatus, active: string | null = null): TodoItem => ({ id, text, active, status })
const list = (...items: TodoItem[]): TodoList => ({ items, updatedAt: NOW - 1000 })
const texts = (tasks: { text: string }[]): string[] => tasks.map((t) => t.text)

describe('the board by task', () => {
  const planner = row('planner', 'working', NOW - 10, {
    title: 'Release notes for v1.4',
    ask: 'Draft the v1.4 release notes',
    latest: { text: 'Editing CHANGELOG.md', tone: 'working' },
  })
  const checker = row('checker', 'done', NOW - 50, { ask: 'Check every link', latest: { text: 'All 12 links resolve', tone: 'done' } })
  const waiter = row('waiter', 'waiting', NOW - 90, { ask: 'Update the guide', latest: { text: 'Needs your input', tone: 'waiting' } })
  const todos = {
    planner: list(
      item('1', 'Collect the PRs', 'completed'),
      item('2', 'Write CHANGELOG.md', 'in_progress', 'Writing CHANGELOG.md'),
      item('3', 'Publish the page', 'pending'),
    ),
  }

  it('lays an agent’s own todos out by status, each with the agent and its line', () => {
    const lanes = taskLanes([planner], todos, { now: NOW })
    expect(texts(lanes.doing)).toEqual(['Writing CHANGELOG.md'])
    expect(lanes.doing[0]).toMatchObject({ source: 'todo', prompt: 'Release notes for v1.4', gist: { text: 'Editing CHANGELOG.md', tone: 'working' } })
    expect(lanes.todo[0]).toMatchObject({ text: 'Publish the page', gist: { text: 'After “Write CHANGELOG.md”' } })
    expect(lanes.done[0]).toMatchObject({ text: 'Collect the PRs', gist: { text: 'Done · now “Writing CHANGELOG.md”', tone: 'done' } })
  })

  it('makes the prompt the task of an agent that keeps no list, in the lane its state says', () => {
    const lanes = taskLanes([checker, waiter], {}, { now: NOW })
    expect(lanes.doing).toEqual([expect.objectContaining({ text: 'Update the guide', source: 'prompt', prompt: null, gist: { text: 'Needs your input', tone: 'waiting' } })])
    expect(lanes.done).toEqual([expect.objectContaining({ text: 'Check every link', gist: { text: 'All 12 links resolve', tone: 'done' } })])
  })

  it('puts whoever needs you first in progress, then the newest work', () => {
    const lanes = taskLanes([planner, waiter], todos, { now: NOW })
    expect(lanes.doing.map((t) => t.row.id)).toEqual(['waiter', 'planner'])
  })

  it('shows every task an agent claimed at once', () => {
    const two = { planner: list(item('1', 'A', 'in_progress'), item('2', 'B', 'in_progress')) }
    expect(texts(taskLanes([planner], two, { now: NOW }).doing)).toEqual(['A', 'B'])
  })

  it('works on its prompt when its list has nothing in progress', () => {
    const lanes = taskLanes([planner], { planner: list(item('1', 'Next', 'pending')) }, { now: NOW })
    expect(lanes.doing).toEqual([expect.objectContaining({ source: 'prompt', text: 'Release notes for v1.4' })])
    expect(lanes.todo[0].gist.text).toBe('Queued')
  })

  it('reads a finished list as done with the reply, and drops it once it is old', () => {
    const idle = { ...planner, phase: 'done' as const, turn: { ...planner.turn!, latest: { text: 'Shipped', tone: 'done' as const } } }
    const finished = { planner: list(item('1', 'A', 'completed')) }
    expect(taskLanes([idle], finished, { now: NOW }).done).toEqual([
      expect.objectContaining({ text: 'Release notes for v1.4', source: 'prompt' }),
      expect.objectContaining({ text: 'A', gist: { text: 'Shipped', tone: 'done' } }),
    ])
    const old = { planner: { ...finished.planner, updatedAt: NOW - 11 * 60_000 } }
    expect(texts(taskLanes([idle], old, { now: NOW }).done)).toEqual(['Release notes for v1.4'])
  })

  it('searches the tasks, and keeps every task of an agent the search found', () => {
    expect(texts(taskLanes([planner, checker], todos, { query: 'publish', now: NOW }).todo)).toEqual(['Publish the page'])
    expect(taskLanes([planner, checker], todos, { query: 'publish', now: NOW }).done).toEqual([])
    const byAgent = taskLanes([planner, checker], todos, { query: 'zzz', matched: new Set(['checker']), now: NOW })
    expect(texts(byAgent.done)).toEqual(['Check every link'])
  })

  it('says the prompt once over a run of its todos', () => {
    const lanes = taskLanes([planner], { planner: list(item('1', 'A', 'pending'), item('2', 'B', 'pending')) }, { now: NOW })
    expect(lanes.todo.map((_, i) => startsRun(lanes.todo, i))).toEqual([true, false])
  })
})
