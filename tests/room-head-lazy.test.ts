// The popover's reply box learns its card's Room line when a reply is SENT, never while a
// page draws (0.7.8 perf gate: every card on a remote boot screen read /api/room).
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A page with a window: card-room.ts holds a windowless render to no room.
;(globalThis as { window?: unknown }).window ??= globalThis
const chatRoom = vi.fn()
let remote = true
vi.mock('../src/renderer/src/api', () => ({
  cookrew: () => ({ chatRoom, ptyInput: vi.fn() }),
  isRemoteMode: () => remote,
  isDemoMode: () => false
}))

const { headBeforeSend, forgetRoomRead } = await import('../src/renderer/src/room-chat/card-room')
const { roomHeadOf, noteRoomHead } = await import('../src/renderer/src/prompt/room-head')

const room = {
  role: 'owner',
  roomId: 'r1',
  deviceId: 'd1',
  owner: 'anvztor',
  workspace: 'main',
  state: 'open',
  members: [
    { username: 'anvztor', role: 'owner' },
    { username: 'pseudoyu', role: 'member' }
  ],
  present: [],
  cardId: 'card-claude',
  agentName: 'Claude'
}

beforeEach(() => {
  chatRoom.mockReset()
  chatRoom.mockResolvedValue({ ok: true, value: { room, messages: [] } })
  remote = true
  forgetRoomRead()
  noteRoomHead('card-claude', null)
  noteRoomHead('card-other', null)
})

describe('a reply box learns its Room line at send, not at render', () => {
  it('reads the room once when a reply goes to the room’s card, and notes its line', async () => {
    await headBeforeSend({ id: 'card-claude', name: 'Claude' })
    expect(chatRoom).toHaveBeenCalledTimes(1)
    expect(roomHeadOf('card-claude')).toMatch(/^Room context: @anvztor is speaking/)
  })

  it('notes no line for a card that is not the room’s, and reuses the read', async () => {
    await headBeforeSend({ id: 'card-claude', name: 'Claude' })
    await headBeforeSend({ id: 'card-other', name: 'Codex' })
    expect(chatRoom).toHaveBeenCalledTimes(1)
    expect(roomHeadOf('card-other')).toBeNull()
  })

  it('asks nothing on a desktop’s own page', async () => {
    remote = false
    await headBeforeSend({ id: 'card-claude', name: 'Claude' })
    expect(chatRoom).not.toHaveBeenCalled()
    expect(roomHeadOf('card-claude')).toBeNull()
  })

  it('sends without a line when the room cannot be read', async () => {
    chatRoom.mockRejectedValue(new Error('offline'))
    await headBeforeSend({ id: 'card-claude', name: 'Claude' })
    expect(roomHeadOf('card-claude')).toBeNull()
  })
})
