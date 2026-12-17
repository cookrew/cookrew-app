import { describe, expect, it } from 'vitest'
import { chatErrorOf, chatRoomOf, sentMessageOf } from '../src/shared/room-chat'
import { parseRoomAction, type RoomTask } from '../src/shared/room-work'

const start = {
  kind: 'start', requestId: 'room-work-request-001', sourceIds: [2, 3], agentId: 'web-agent',
  instruction: '  Use the two ideas. ', expected: ' Registration page '
}
const task: RoomTask = {
  id: 'work-001', revision: 3, state: 'waiting_review', sourceIds: [2, 3], agentId: 'web-agent',
  agentName: 'Web', requestedBy: 'lin', instruction: 'Use the two ideas.', expected: 'Registration page',
  versions: [{ number: 1, text: '# Registration\nUp to 20 readers', at: 87 }]
}

const wireMessage = { id: 9, at: 99, author: { username: 'lin', role: 'owner' }, text: 'Limit 20', thought: true, replyTo: 2 }

describe('room work wire', () => {
  it('keeps explicit recording separate from task submission, even when the thought mentions an agent', () => {
    expect(parseRoomAction({ kind: 'record', text: '  ask @agent someday ', replyTo: 2, author: 'other' }))
      .toEqual({ kind: 'record', text: 'ask @agent someday', replyTo: 2 })
    expect(parseRoomAction(start)).toEqual({ ...start, instruction: 'Use the two ideas.', expected: 'Registration page' })
  })

  it('rejects oversized payload fields and ambiguous selections', () => {
    for (const patch of [{ sourceIds: [] }, { sourceIds: [2, 2] }, { sourceIds: [-1] }, { sourceIds: [2.5] }, { agentId: '../agent' },
      { requestId: 'short' }, { expected: 'x'.repeat(257) }, { instruction: 'x'.repeat(4001) }]) {
      expect(parseRoomAction({ ...start, ...patch })).toBeNull()
    }
    expect(parseRoomAction({ kind: 'record', text: 'hello', replyTo: 0 })).toBeNull()
    const decide = { kind: 'decide', requestId: start.requestId, taskId: task.id, revision: 3, decision: 'answer' }
    expect(parseRoomAction(decide)).toBeNull()
    expect(parseRoomAction({ ...decide, revision: 0, text: 'only a name' })).toBeNull()
    expect(parseRoomAction({ ...decide, text: 'only a name' })).not.toBeNull()
  })

  it('keeps legacy messages intact and exposes action data in room reads and receipts', () => {
    const { thought: _thought, replyTo: _replyTo, ...legacy } = wireMessage
    expect(sentMessageOf({ message: legacy })).toEqual(legacy)
    expect(sentMessageOf({ message: wireMessage })).toEqual(wireMessage)
    expect(sentMessageOf({ message: { ...legacy, task } })?.task).toEqual(task)
    expect(sentMessageOf({ message: { ...legacy, task: { ...task, sourceIds: [0] } } })?.task).toBeUndefined()
    const room = { name: 'Reading room', owner: 'lin', members: [], workAgents: [{ id: 'web-agent', name: 'Web', status: 'idle' }] }
    expect(chatRoomOf(room, { role: 'owner', roomId: null, deviceId: null })?.workAgents).toEqual(room.workAgents)
  })

  it('distinguishes a denied action and a stale decision from membership removal', () => {
    expect(chatErrorOf(403, { error: 'task_forbidden' })).toBe('task_forbidden')
    expect(chatErrorOf(409, { error: 'revision_conflict' })).toBe('changed')
    expect(chatErrorOf(409, { error: 'not_hosted' })).toBe('failed')
    expect(chatErrorOf(401, null)).toBe('removed')
    expect(chatErrorOf(409, { error: 'room_ended' })).toBe('room_ended')
  })
})
