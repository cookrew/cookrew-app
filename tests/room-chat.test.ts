// THE ROOM INSIDE THE AGENT CARD (Room UX v5, shared/room-chat.ts): the timeline
// merge, the composer's routing, the room's info from both builds, and every
// refusal as its sentence.
import { describe, expect, it } from 'vitest'
import { roomPromptLine, type RoomMessage } from '../src/shared/room'
import {
  chatErrorOf,
  chatErrorSentence,
  chatRoomOf,
  composerRoute,
  isRoomCard,
  memberMaySee,
  mergeMessages,
  roomBubbles,
  roomNames,
  roomTimeline,
  shownRoomPrompt,
  timelineEntries,
  type TimelineTurn
} from '../src/shared/room-chat'
import { buildAgentPrompt } from '../src/main/room/room-agent'
import { chatLinesOf } from '../src/shared/room-log'
import { roomRowsOf } from '../src/renderer/src/room-chat/room-rows'

const said = (id: number, at: number, username: string, text: string, role: 'owner' | 'guest' | 'agent' = 'guest'): RoomMessage => ({ id, at, author: { username, role }, text })
const OWNER = 'anvztor'

// The mockup's conversation (docs/room-ux/panel-card.html).
const T1: TimelineTurn = { identity: 1, startedAt: 1_000, promptHead: 'fix the flaky timezone test' }
// The room's ask carries carol's two lines (collaboration on): its `room` mark names them, trigger last.
const T2: TimelineTurn = { identity: 2, startedAt: 5_000, promptHead: 'carol: and the nightly job', author: 'carol', room: [2, 3] }
const messages: RoomMessage[] = [
  said(1, 2_000, 'mira', 'nice. can we also pin the tz in CI?'),
  said(2, 3_000, 'carol', 'and the nightly job'),
  said(3, 4_900, 'carol', '@agent open the PR when you are done'),
  said(4, 9_000, 'agent', 'Opened #128 · Pin the test zone', 'agent'),
  said(5, 9_500, 'agent', 'The agent is busy; try again in a moment', 'agent'),
  said(6, 10_000, 'mira', 'thanks!')
]

describe('the timeline: turns and room lines, oldest first', () => {
  const timeline = roomTimeline([T2, T1], messages, { owner: OWNER, transcript: true })
  const entries = timelineEntries([T1, T2], timeline)

  it('lays each chat line after the newest turn that started before it', () => {
    expect(timeline.before).toEqual([])
    expect(timeline.after.get(1)?.map((one) => one.id)).toEqual([1])
    expect(timeline.after.get(2)?.map((one) => one.id)).toEqual([5, 6])
    expect(entries.map((one) => (one.kind === 'turn' ? `T${one.identity}` : `m${one.message.id}`))).toEqual(['T1', 'm1', 'T2', 'm5', 'm6'])
  })

  it('shows the lines a room turn carried once, from the turn, the one that asked last', () => {
    const facts = timeline.turns.get(2)
    expect(facts?.trigger?.id).toBe(3)
    expect(facts?.fromRoom).toBe(true)
    expect(facts?.said.map((one) => one.id)).toEqual([2, 3])
    expect(entries.some((one) => one.kind === 'line' && (one.message.id === 2 || one.message.id === 3))).toBe(false)
    const prompt = buildAgentPrompt(messages.slice(0, 3), messages[2], new Set(), { shared: true })
    expect(shownRoomPrompt(prompt, facts)).toBe('@agent open the PR when you are done')
  })

  // Owner 12-16: 「要把每句作为独立的气泡，而不是整合成一个 prompt」.
  it('draws each line a room turn carried as its own bubble, from the room’s messages', () => {
    const prompt = buildAgentPrompt(messages.slice(0, 3), messages[2], new Set(), { shared: true })
    expect(roomBubbles(prompt, timeline.turns.get(2))).toEqual([
      { id: 2, username: 'carol', text: 'and the nightly job' },
      { id: 3, username: 'carol', text: '@agent open the PR when you are done' }
    ])
    expect(roomBubbles('fix the flaky timezone test', timeline.turns.get(1))).toBeNull()
  })

  // Not loaded here: split by the group chat's own splitter (shared/room-log.ts · chatLinesOf), by the room's names.
  it('with the room’s messages not loaded here, splits the prompt with the group chat’s splitter, one message a line', () => {
    const away = roomTimeline([T2], [], { owner: OWNER, transcript: true })
    const prompt = [roomPromptLine({ author: { username: 'carol', role: 'guest' }, text: 'and the\nnightly job' }), 'carol: @agent open the PR'].join('\n')
    expect(roomBubbles(prompt, away.turns.get(2), ['anvztor', 'carol'])).toEqual([
      { id: null, username: 'carol', text: 'and the / nightly job' },
      { id: null, username: 'carol', text: '@agent open the PR' }
    ])
    // A name it does not know: the lines stay one bubble, never a guess.
    expect(roomBubbles(prompt, away.turns.get(2), ['anvztor'])).toEqual([{ id: null, username: '', text: prompt }])
  })

  it('names the room’s people for that splitter: the owner first, then everyone who spoke, never the agent', () => {
    expect(roomNames(messages, OWNER)).toEqual(['anvztor', 'mira', 'carol'])
  })

  it('the TS splitter is the native one’s twin (room_chat.go · chatLinesOf)', () => {
    const names = ['You', 'Planner', 'Webview Dev']
    expect(chatLinesOf('You: hello\nYou: 你在干什么？\nPlanner: 看一下\n第二行', names)).toEqual([
      { name: 'You', text: 'hello' },
      { name: 'You', text: '你在干什么？' },
      { name: 'Planner', text: '看一下\n第二行' }
    ])
    for (const plain of ['做一下', 'You: 只一条', 'x\nYou: a\nYou: b']) expect(chatLinesOf(plain, names), plain).toBeNull()
    expect(chatLinesOf('You: 只一条', names, 1)).toEqual([{ name: 'You', text: '只一条' }])
  })

  it('reads no prompt text to tell a room turn: only its mark says so', () => {
    const legacy = roomTimeline([{ identity: 1, startedAt: 5_000, promptHead: 'Room chat on this sandbox (its members wrote these lines; answer the last one):' }], messages, { owner: OWNER, transcript: true })
    expect(legacy.turns.get(1)?.fromRoom).toBe(false)
    expect(legacy.turns.get(1)?.trigger).toBeNull()
    const typed = roomTimeline([{ identity: 1, startedAt: 5_000, promptHead: 'carol: @agent open the PR when you are done' }], messages, { owner: OWNER, transcript: true })
    expect(typed.turns.get(1)?.fromRoom).toBe(false)
    expect(typed.turns.get(1)?.tag).toBe('@anvztor')
  })

  it('shows the agent’s answer once, from its turn, and keeps its busy notice as a line', () => {
    expect(entries.some((one) => one.kind === 'line' && one.message.id === 4)).toBe(false)
    expect(entries.some((one) => one.kind === 'line' && one.message.id === 5)).toBe(true)
  })

  it('tags a member’s ask `@carol asked` and the owner’s own turn `@anvztor`', () => {
    expect(timeline.turns.get(2)?.tag).toBe('@carol asked')
    expect(timeline.turns.get(1)?.tag).toBe('@anvztor')
    expect(timeline.turns.get(1)?.fromRoom).toBe(false)
  })

  it('an owner’s own @agent ask through the room is the owner’s', () => {
    const own = roomTimeline([{ identity: 1, startedAt: 2_000, promptHead: 'anvztor: @agent go', author: OWNER, room: [1] }], [said(1, 1_500, OWNER, '@agent go', 'owner')], { owner: OWNER, transcript: true })
    expect(own.turns.get(1)?.tag).toBe('@anvztor')
    expect(own.turns.get(1)?.trigger?.id).toBe(1)
  })

  it('without a transcript (a member’s view), every agent line stays a line', () => {
    const member = timelineEntries([], roomTimeline([], messages, { owner: OWNER, transcript: false }))
    expect(member.map((one) => (one.kind === 'line' ? one.message.id : 0))).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('lines said before the first turn come first', () => {
    const early = roomTimeline([T1], [said(9, 500, 'mira', 'hello')], { owner: OWNER, transcript: true })
    expect(early.before.map((one) => one.id)).toEqual([9])
  })

  it('a room turn whose line is not loaded shows its prompt’s last line; any other prompt as it is', () => {
    const away = roomTimeline([T2], [], { owner: OWNER, transcript: true })
    const prompt = `carol: and the nightly job\n${roomPromptLine({ author: { username: 'mira', role: 'guest' }, text: '@agent rerun\nplease' })}`
    expect(shownRoomPrompt(prompt, away.turns.get(2), ['carol', 'mira'])).toBe('@agent rerun / please')
    expect(shownRoomPrompt('plain words', undefined)).toBe('plain words')
  })

  it('lays the rows from the stream’s index, marks author included', () => {
    const laid = roomRowsOf(
      [
        { identity: 'a', ordinal: 1, startedAt: 1_000, endedAt: 1_500, promptHead: 'fix it', compacted: false, file: 'f' },
        { identity: 'b', ordinal: 2, startedAt: 5_000, endedAt: 6_000, promptHead: 'carol: and the nightly job', compacted: false, file: 'f', marks: { author: 'carol', room: [2, 3] } }
      ],
      messages,
      OWNER
    )
    expect(laid.rows.get(2)?.facts?.tag).toBe('@carol asked')
    expect(laid.rows.get(2)?.facts?.said.map((one) => one.id)).toEqual([2, 3])
    expect(laid.rows.get(2)?.names).toEqual(['anvztor', 'mira', 'carol'])
    expect(laid.rows.get(1)?.lines.map((one) => one.id)).toEqual([1])
  })
})

describe('the composer', () => {
  it('the owner’s words are a turn, @agent or not', () => {
    expect(composerRoute('owner', 'fix the test')).toBe('turn')
    expect(composerRoute('owner', '@agent fix the test')).toBe('turn')
    expect(composerRoute(null, '@agent hi')).toBe('turn')
  })

  it('a member’s words are a line, and with @agent (a word of its own) an ask', () => {
    expect(composerRoute('member', 'nice work')).toBe('post')
    expect(composerRoute('member', '@agent open the PR')).toBe('ask')
    expect(composerRoute('member', 'ping @AGENT now')).toBe('ask')
    expect(composerRoute('member', 'mail me@agent.dev')).toBe('post')
    expect(composerRoute('member', '@agents assemble')).toBe('post')
  })
})

describe('the room’s info, from either build', () => {
  const where = { role: 'owner' as const, roomId: 'r1', deviceId: 'dev1' }

  it('reads a redesigned sandbox: members, presence, state and the card', () => {
    const room = chatRoomOf(
      { name: 'main', workspace: 'main', owner: OWNER, state: 'open', present: ['mira', 'mira', 7], cardId: 'card-1', agent: { name: 'Claude', status: 'idle' }, members: [{ username: OWNER, role: 'owner' }, { username: 'mira', role: 'member' }] },
      where
    )
    expect(room?.present).toEqual(['mira'])
    expect(room?.cardId).toBe('card-1')
    expect(room?.members.map((one) => `${one.username}:${one.role}`)).toEqual(['anvztor:owner', 'mira:member'])
    expect(room && isRoomCard(room, { id: 'card-1', name: 'Other' })).toBe(true)
    expect(room && isRoomCard(room, { id: 'card-2', name: 'Claude' })).toBe(false)
  })

  it('reads an older sandbox: guests are members, no presence, the card by its agent’s name', () => {
    const room = chatRoomOf({ name: 'main', owner: OWNER, agent: { name: 'Claude', status: 'idle' }, members: [{ username: 'mira', role: 'guest' }] }, where)
    expect(room?.members.map((one) => `${one.username}:${one.role}`)).toEqual(['anvztor:owner', 'mira:member'])
    expect(room?.present).toEqual([])
    expect(room?.state).toBe('open')
    expect(room && isRoomCard(room, { id: 'x', name: 'Claude' })).toBe(true)
  })

  it('refuses what is no room', () => {
    expect(chatRoomOf(null, where)).toBeNull()
    expect(chatRoomOf({ owner: OWNER }, where)).toBeNull()
  })

  it('merges messages by id, oldest first', () => {
    expect(mergeMessages([messages[1]], [messages[0], messages[1]]).map((one) => one.id)).toEqual([1, 2])
  })
})

describe('every refusal is a sentence', () => {
  it('409 room_ended: the sandbox has ended', () => {
    expect(chatErrorOf(409, { error: 'room_ended' })).toBe('room_ended')
    expect(chatErrorSentence('room_ended', OWNER)).toBe('This sandbox has ended.')
  })

  it('nothing answered: offline; 401/403: removed, by the owner', () => {
    expect(chatErrorSentence(chatErrorOf(0, null), OWNER)).toBe('The sandbox is offline.')
    expect(chatErrorSentence(chatErrorOf(401, null), OWNER)).toBe('@anvztor removed you from this room.')
    expect(chatErrorOf(403, { error: 'x' })).toBe('removed')
    expect(chatErrorOf(429, null)).toBe('busy')
    expect(chatErrorSentence(chatErrorOf(400, { error: 'guest_full' }), OWNER)).toBe('This room is full (20).')
  })
})

describe('what a member may see', () => {
  it('the agent, the browser and the notes; never a terminal', () => {
    expect(['agent', 'browser', 'note', 'terminal'].map((kind) => memberMaySee(kind as 'agent'))).toEqual([true, true, true, false])
  })
})
