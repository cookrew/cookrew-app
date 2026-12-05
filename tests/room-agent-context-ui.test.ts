// A SHARED CARD'S PROMPTS, FROM THE OWNER'S OWN PAGE (2026-12-04): the CHAT
// composer and the face popover's "Reply to Claude…" box both end in
// submitLine. On a card whose Room has members the words go with the room's
// context line, in ONE paste and ONE Enter: who is speaking can never be a turn
// of its own. CHAT and the popover show the words, never the context line, and
// a member's turn is said as theirs.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalActivity } from '../src/shared/turn'
import { ROOM_PROMPT_HEAD, roomContextLine, type RoomMessage } from '../src/shared/room'
import { roomTimeline, shownRoomPrompt } from '../src/shared/room-chat'

const ptyInput = vi.fn()
vi.mock('../src/renderer/src/api', () => ({ cookrew: () => ({ ptyInput }) }))

const { activityStore } = await import('../src/renderer/src/activity-thumb-store')
const { draftKey, setDraft, getDraft } = await import('../src/renderer/src/prompt/prompt-draft')
const { resetLinesForTests, submitLine, typeLine, noteLineAgents, CODEX_CLEAR } = await import('../src/renderer/src/prompt/live-line')
const { noteRoomHead, roomHeadOf, roomHeadFor } = await import('../src/renderer/src/prompt/room-head')
const { sendToAgent } = await import('../src/renderer/src/prompt/send')
const { turnViewOf } = await import('../src/renderer/src/turn-view-model')

const ROOM = { workspace: 'main', owner: 'anvztor', members: [{ username: 'anvztor' }, { username: 'pseudoyu' }] }
const HEAD = roomContextLine(ROOM, 'anvztor')
const PASTE = (text: string): string => `\x1b[200~${text}\x1b[201~`

const activity = (over: Partial<TerminalActivity> = {}): TerminalActivity =>
  ({ terminalId: 'a1', agent: true, phase: 'idle', prompt: null, pendingInput: null, lines: [], reply: null, glance: null, title: null, turnCount: 0, turnStartLine: null, ...over }) as TerminalActivity

const writes = (): string[] => ptyInput.mock.calls.map((call) => call[1] as string)

beforeEach(() => {
  ptyInput.mockReset()
  resetLinesForTests()
  noteRoomHead('a1', null)
  activityStore.set('a1', activity())
  setDraft(draftKey('a1'), '')
})

describe('the head a shared card’s prompts carry', () => {
  it('is the owner speaking, for a room with members; none for a room of the owner alone', () => {
    expect(roomHeadFor({ role: 'owner', owner: 'anvztor', workspace: 'main', members: [{ username: 'anvztor', role: 'owner' }, { username: 'pseudoyu', role: 'member' }] })).toBe(HEAD)
    expect(roomHeadFor({ role: 'owner', owner: 'anvztor', workspace: 'main', members: [{ username: 'anvztor', role: 'owner' }] })).toBeNull()
  })
})

describe('a reply to a shared card (submitLine)', () => {
  it('takes back what was typed live, then sends context and words as ONE paste, and Enter alone', () => {
    noteRoomHead('a1', HEAD)
    typeLine('a1', 'Hi')
    expect(writes()).toEqual(['Hi'])
    submitLine('a1', 'Hi')
    expect(writes()).toEqual(['Hi', `\x7f\x7f${PASTE(`${HEAD}\nHi`)}`, '\r'])
    // No write but the last carries an Enter: nothing is submitted before the words are whole.
    expect(writes().slice(0, -1).some((one) => one.includes('\r'))).toBe(false)
    expect(getDraft(draftKey('a1'))).toBe('')
  })

  it('on a Codex card clears its box the Codex way', () => {
    noteRoomHead('a1', HEAD)
    noteLineAgents([{ id: 'a1', rebuild: true }])
    submitLine('a1', 'Hi')
    expect(writes()).toEqual([`${CODEX_CLEAR}${PASTE(`${HEAD}\nHi`)}`, '\r'])
    noteLineAgents([{ id: 'a1', rebuild: false }])
  })

  it('is as before on a card that is no room’s, and a bare Enter stays a bare Enter', () => {
    submitLine('a1', 'Hi')
    expect(writes()).toEqual(['Hi', '\r'])
    ptyInput.mockReset()
    noteRoomHead('a1', HEAD)
    submitLine('a1', '')
    expect(writes()).toEqual(['\r'])
    expect(roomHeadOf('a1')).toBe(HEAD)
  })

  it('"@Claude …" from the prompt box (sendToAgent) carries the head the same way', () => {
    noteRoomHead('a1', HEAD)
    sendToAgent('a1', '你好，pseudoyu在对话内吗')
    expect(writes()).toEqual([PASTE(`${HEAD}\n你好，pseudoyu在对话内吗`), '\r'])
  })
})

const said = (id: number, at: number, username: string, text: string, role: 'owner' | 'guest' = 'guest'): RoomMessage => ({ id, at, author: { username, role }, text })

describe('CHAT and the popover show the words, and whose they are', () => {
  it('a headed turn shows its words alone', () => {
    expect(shownRoomPrompt(`${HEAD}\nis pseudoyu here?`, undefined)).toBe('is pseudoyu here?')
  })

  it('a member’s headed turn is tagged as theirs; the owner’s as the owner’s', () => {
    const member = roomContextLine(ROOM, 'pseudoyu')
    const timeline = roomTimeline(
      [
        { identity: 1, startedAt: 1_000, promptHead: HEAD },
        { identity: 2, startedAt: 2_000, promptHead: member }
      ],
      [said(1, 1_500, 'pseudoyu', 'hello all')],
      { owner: 'anvztor', transcript: true }
    )
    expect(timeline.turns.get(1)?.tag).toBe('@anvztor')
    expect(timeline.turns.get(2)?.tag).toBe('@pseudoyu asked')
    // A chat line is not taken as a headed turn's trigger: it stays a line, signed by its member.
    expect(timeline.after.get(1)?.map((one) => one.author.username)).toEqual(['pseudoyu'])
  })

  it('the popover’s ask is the words, not the context line or the room’s head', () => {
    expect(turnViewOf(activity({ phase: 'replied', prompt: `${HEAD}\nis pseudoyu here?`, reply: 'Yes.' })).ask).toBe('is pseudoyu here?')
    const roomAsk = [ROOM_PROMPT_HEAD, 'Room exchange: 0b6c2d10-1111-4222-8333-944455556666', roomContextLine(ROOM, 'pseudoyu'), '[@pseudoyu] Hi @agent'].join('\n')
    expect(turnViewOf(activity({ phase: 'replied', prompt: roomAsk, reply: 'Hi!' })).ask).toBe('@pseudoyu: Hi @agent')
  })
})
