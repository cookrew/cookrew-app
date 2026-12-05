// THE AGENT KNOWS IT IS IN A ROOM, AND WHO IS SPEAKING (owner @anvztor, member
// @pseudoyu, 2026-12-04). The owner asked the room's Claude card "is pseudoyu in
// this conversation?" from his own composer, and it said it was a one-to-one
// session: a prompt typed at the card reached it with no word of the room. Every
// prompt to a shared card now carries one line naming the Room, its members and
// who is speaking — the member's room line and the owner's own words alike.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAgentPrompt } from '../src/main/room/room-agent'
import { createRoomLog } from '../src/main/room/room-log'
import type { RoomMembers } from '../src/main/room/room-members'
import { createRoomService } from '../src/main/room/room-service'
import {
  ROOM_CONTEXT_HEAD,
  ROOM_PROMPT_HEAD,
  roomContextLine,
  roomContextSpeaker,
  withoutRoomContext,
  type RoomAuthor,
  type RoomMember,
  type RoomMessage
} from '../src/shared/room'
import { roomPromptTrigger } from '../src/shared/room-chat'
import { promptHeadOf } from '../src/shared/stream-index'

const OWNER: RoomAuthor = { username: 'anvztor', role: 'owner' }
const MEMBER: RoomAuthor = { username: 'pseudoyu', role: 'guest' }
const ROOM = { workspace: 'main', owner: 'anvztor', members: [{ username: 'pseudoyu' }, { username: 'anvztor' }] }
const msg = (id: number, author: RoomAuthor, text: string): RoomMessage => ({ id, at: id, author, text })

describe('the room context line', () => {
  it('names the Room, its owner first and every member, and who is speaking, on one line', () => {
    const line = roomContextLine(ROOM, 'pseudoyu')
    expect(line).toBe('Room context: @pseudoyu is speaking to you, the agent of the shared Room "main" on @anvztor\'s sandbox. Its members: @anvztor (owner), @pseudoyu.')
    expect(line.startsWith(ROOM_CONTEXT_HEAD)).toBe(true)
    expect(line).not.toMatch(/[\r\n]/)
  })

  it('says who is speaking within the 120 characters a turn’s index keeps of it', () => {
    const line = roomContextLine({ ...ROOM, members: [{ username: 'a'.repeat(64) }] }, 'b'.repeat(64))
    expect(roomContextSpeaker(promptHeadOf(`${line}\nhello`))).toBe('b'.repeat(64))
  })

  it('is read back for who spoke, and taken off a prompt so its words show alone', () => {
    const line = roomContextLine(ROOM, 'anvztor')
    expect(roomContextSpeaker(line)).toBe('anvztor')
    expect(withoutRoomContext(`${line}\n你好，pseudoyu在对话内吗 @Claude`)).toBe('你好，pseudoyu在对话内吗 @Claude')
    expect(withoutRoomContext('plain words')).toBe('plain words')
    expect(roomContextSpeaker('plain words')).toBeNull()
  })

  it('cannot be broken onto a second line by a workspace name or a stray username', () => {
    const line = roomContextLine({ workspace: 'a\nb\u0007"c"', owner: 'anvztor', members: [{ username: 'x\ny' }, { username: 'ok-1' }] }, 'anvztor')
    expect(line).not.toMatch(/[\r\n\u0007]/)
    expect(line).toContain('@ok-1')
    expect(line).not.toContain('x\ny')
  })
})

describe('a member’s room line, as the agent is sent it', () => {
  it('carries the context after the head, naming the member as speaker; the line that asked stays last', () => {
    const history = [msg(1, MEMBER, 'Hi @agent')]
    const prompt = buildAgentPrompt(history, history[0], new Set(), { shared: true, context: ROOM })
    const lines = prompt.split('\n')
    expect(lines[0]).toBe(ROOM_PROMPT_HEAD)
    expect(lines[1]).toBe(roomContextLine(ROOM, 'pseudoyu'))
    expect(lines.at(-1)).toBe('[@pseudoyu] Hi @agent')
    // CHAT still finds the words that asked, and who asked them, in ONE prompt.
    expect(roomPromptTrigger(prompt)).toEqual({ username: 'pseudoyu', text: 'Hi @agent' })
  })
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function service(guests: readonly string[], asked: { prompt: string; asker: RoomAuthor }[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'room-ctx-'))
  dirs.push(dir)
  const list: RoomMember[] = [{ username: 'anvztor', role: 'owner' }, ...guests.map((username) => ({ username, role: 'guest' as const }))]
  const members = {
    members: async () => list,
    confirmWrite: async () => 'in' as const,
    readMark: () => 0
  } as unknown as RoomMembers
  const room = createRoomService({
    log: createRoomLog({ file: path.join(dir, 'chat.jsonl') }),
    members,
    owner: () => 'anvztor',
    about: () => ({ name: 'main', agentName: 'Claude', agentStatus: 'idle', cardId: 'card-1' }),
    ask: async (prompt, asker) => {
      asked.push({ prompt, asker })
      return 'ok'
    },
    diff: async () => ({ text: '', truncated: false }),
    stateKnown: async () => ({ state: 'open' as const }),
    collab: { state: async () => ({ consent: true, hosted: 'verified', on: true, since: 1, by: 'anvztor' }), set: async () => ({ ok: false, status: 404, error: 'x' }) }
  })
  return room
}

describe('the room’s agent, asked by a member', () => {
  it('is told the room and that the member is speaking', async () => {
    const asked: { prompt: string; asker: RoomAuthor }[] = []
    const room = service(['pseudoyu'], asked)
    room.post(MEMBER, '@agent who is in this room?')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await room.agent.idle()
    expect(asked).toHaveLength(1)
    expect(asked[0].prompt.split('\n')[1]).toBe(roomContextLine({ workspace: 'main', owner: 'anvztor', members: [{ username: 'anvztor' }, { username: 'pseudoyu' }] }, 'pseudoyu'))
  })
})

describe('the owner’s own words to the room’s card (phone /input and /ask)', () => {
  it('go with the context, the owner speaking', async () => {
    const room = service(['pseudoyu'])
    const sent = await room.ownerPrompt('card-1', 'is pseudoyu here?')
    expect(sent).toBe(`${roomContextLine({ workspace: 'main', owner: 'anvztor', members: [{ username: 'anvztor' }, { username: 'pseudoyu' }] }, 'anvztor')}\nis pseudoyu here?`)
  })

  it('go as they are to any other card, to a room of the owner alone, or when already headed', async () => {
    expect(await service(['pseudoyu']).ownerPrompt('card-2', 'hello')).toBe('hello')
    expect(await service([]).ownerPrompt('card-1', 'hello')).toBe('hello')
    const headed = `${roomContextLine(ROOM, 'anvztor')}\nhello`
    expect(await service(['pseudoyu']).ownerPrompt('card-1', headed)).toBe(headed)
    const roomAsk = `${ROOM_PROMPT_HEAD}\n[@anvztor] @agent hi`
    expect(await service(['pseudoyu']).ownerPrompt('card-1', roomAsk)).toBe(roomAsk)
  })
})
