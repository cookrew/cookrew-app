// THE ROOM'S FACES IN THE CARD (Room UX v5): a row of CHAT with who asked and
// the lines after it, the header's members with presence, the share sheet for
// the owner and for a member, and the member's box routing. House pattern:
// renderToStaticMarkup, no jsdom.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptRow } from '../src/renderer/src/TranscriptRow'
import { RoomMembers } from '../src/renderer/src/room-chat/CardRoomTools'
import { RoomShareSheet } from '../src/renderer/src/room-chat/RoomShareSheet'
import { sendAsMember } from '../src/renderer/src/room-chat/MemberRoomView'
import { createRoomChatStore } from '../src/renderer/src/room-chat/room-chat-store'
import type { RoomMessage } from '../src/shared/room'
import type { ChatRoomNow } from '../src/shared/room-chat'
import type { TraceBlock } from '../src/shared/trace-blocks'

const room = (over: Partial<ChatRoomNow> = {}): ChatRoomNow => ({
  role: 'owner',
  roomId: 'r1',
  deviceId: 'sand1',
  owner: 'anvztor',
  workspace: 'main',
  state: 'open',
  members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }, { username: 'carol', role: 'member' }],
  present: ['mira'],
  cardId: 'c1',
  agentName: 'Claude',
  collab: false,
  ...over
})
const line = (id: number, username: string, text: string, role: 'guest' | 'agent' = 'guest'): RoomMessage => ({ id, at: id, author: { username, role }, text })
const block = (prompt: string): TraceBlock => ({ id: 'b', index: 2, prompt, reply: 'Opened #128', activity: [], startedAt: 1, endedAt: 2 }) as TraceBlock

describe('a row of a shared card’s CHAT', () => {
  const html = renderToStaticMarkup(
    <TranscriptRow
      id={2}
      block={block('carol: and the nightly job\ncarol: @agent open the PR')}
      active={false}
      placeholderHeight={undefined}
      titleMode="precise"
      translated={null}
      room={{
        facts: { tag: '@carol asked', trigger: line(3, 'carol', '@agent open the PR'), fromRoom: true, said: [line(2, 'carol', 'and the nightly job'), line(3, 'carol', '@agent open the PR')], lines: 2 },
        names: ['anvztor', 'carol', 'mira'],
        lines: [line(5, 'mira', 'thanks!'), line(6, 'agent', 'The agent is busy; try again in a moment', 'agent')]
      }}
    />
  )

  it('says who asked beside the prompt, and shows the room’s words, not the prompt’s line form', () => {
    expect(html).toContain('@carol asked')
    expect(html).toContain('@agent open the PR')
    expect(html).not.toContain('carol: ')
  })

  // Owner 12-16: 「要把每句作为独立的气泡，而不是整合成一个 prompt」.
  it('draws each line the room turn carried as its own bubble, in order, the one that asked last', () => {
    const bubbles = [...html.matchAll(/class="ctx-block-prompt cr-room-said"[^>]*data-room-message="(\d+)">([\s\S]*?)<\/div>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, '')])
    expect(bubbles).toEqual([
      ['2', 'CA@carol' + 'and the nightly job'],
      ['3', 'CA@carol asked' + '@agent open the PR']
    ])
  })

  it('keeps the agent’s reply as today, and draws the room’s lines after it', () => {
    expect(html).toContain('Opened #128')
    expect(html.indexOf('Opened #128')).toBeLessThan(html.indexOf('thanks!'))
    expect(html).toMatch(/class="ctx-block-prompt cr-room-line"[^>]*data-room-message="5"/)
    expect(html).toContain('@mira')
    expect(html).toContain('>MI<')
    expect(html).toMatch(/class="ctx-chat-agent cr-room-agent"/)
  })

  it('a card that is no room’s draws as before', () => {
    const plain = renderToStaticMarkup(<TranscriptRow id={1} block={block('fix it')} active={false} placeholderHeight={undefined} titleMode="precise" translated={null} />)
    expect(plain).not.toContain('cr-room')
    expect(plain).toContain('fix it')
  })
})

describe('the members in the head', () => {
  it('an initial avatar each, a dot on whoever is present', () => {
    const html = renderToStaticMarkup(<RoomMembers room={room()} />)
    expect(html.match(/cr-room-ava/g)?.length).toBe(3)
    expect(html).toMatch(/cr-room-ava present"[^>]*title="@mira · here now"/)
    expect(html).toContain('title="@anvztor (owner)"')
    expect(html).not.toMatch(/title="@carol · here now"/)
  })
})

describe('the share sheet', () => {
  const api = { chatRoom: vi.fn(), chatShare: vi.fn(), chatLeave: vi.fn() }

  it('the owner: People, INVITE, the two sentences, members with REMOVE, the link’s row', () => {
    const html = renderToStaticMarkup(<RoomShareSheet api={api} deviceId="sand1" onClose={() => undefined} initial={room()} />)
    expect(html).toContain('SHARE THIS ROOM')
    expect(html).toContain('aria-label="People"')
    expect(html).toContain('INVITE')
    expect(html.match(/REMOVE/g)?.length).toBe(2)
    expect(html).toContain('They can: chat in the room, read and write its notes, and watch its browsers; use a browser you let them use.')
    // Who may use each browser is the owner's, in the owner's sheet.
    expect(html).toContain('aria-label="Who can use each browser"')
    // The trust boundary as it is enforced: only the owner asks the agent, and members read its answers.
    expect(html).toContain('They cannot ask the agent (only you do)')
    expect(html).toContain('it can read every file in this sandbox')
    expect(html).not.toContain('take files out')
    // The link's row replaced the placeholder: a label and its create button while no link is minted.
    expect(html).toContain('Invite link')
    expect(html).toContain('CREATE A LINK')
    expect(html).not.toContain('>Leave<')
  })

  it('a member: the same members, nothing to change, and Leave', () => {
    const html = renderToStaticMarkup(<RoomShareSheet api={api} deviceId="sand1" onClose={() => undefined} initial={room({ role: 'member' })} />)
    expect(html).toContain('IN THIS ROOM')
    expect(html).toContain('@mira')
    expect(html).not.toContain('REMOVE')
    expect(html).not.toContain('INVITE')
    expect(html).not.toContain('data-invite-link')
    // A member grants nobody anything.
    expect(html).not.toContain('Who can use each browser')
    expect(html).toContain('>Leave<')
  })

  it('an ended room says so and offers no changes', () => {
    const html = renderToStaticMarkup(<RoomShareSheet api={api} deviceId="sand1" onClose={() => undefined} initial={room({ state: 'ended' })} />)
    expect(html).toContain('This sandbox has ended.')
    expect(html).not.toContain('REMOVE')
  })
})

describe('a member’s box', () => {
  it('a line goes to chatPost, an @agent line to chatSend', async () => {
    const api = { chatPost: vi.fn(async () => ({ ok: true as const, value: line(1, 'mira', 'x') })), chatSend: vi.fn(async () => ({ ok: true as const, value: line(2, 'mira', 'y') })) }
    await sendAsMember(api, 'sand1', 'nice')
    await sendAsMember(api, 'sand1', '@agent rerun')
    expect(api.chatPost).toHaveBeenCalledWith('sand1', 'nice')
    expect(api.chatSend).toHaveBeenCalledWith('sand1', '@agent rerun')
  })

  it('a room that ended refuses, and the refusal comes back for its sentence', async () => {
    const api = { chatPost: vi.fn(async () => ({ ok: false as const, error: 'room_ended' as const })) }
    expect(await sendAsMember(api, 'sand1', 'hello?')).toEqual({ ok: false, error: 'room_ended' })
    expect(await sendAsMember({}, 'sand1', 'hello?')).toEqual({ ok: false, error: 'failed' })
  })
})

describe('the room store', () => {
  const timers = () => {
    const ticks: (() => void)[] = []
    return { ticks, every: (fn: () => void) => (ticks.push(fn), () => undefined) }
  }
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('a machine with no room is asked once and not again', async () => {
    const chatRoom = vi.fn(async () => ({ ok: false as const, error: 'no_room' as const }))
    const store = createRoomChatStore(() => ({ chatRoom }), timers())
    const off = store.subscribe('here:1', null, () => undefined)
    await flush()
    expect(store.get('here:1')).toEqual({ kind: 'none' })
    off()
    store.subscribe('here:1', null, () => undefined)
    expect(chatRoom).toHaveBeenCalledTimes(1)
  })

  it('a room is read, then asked only for what is new; an ended room says so', async () => {
    const chatRoom = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: { room: room(), messages: [line(1, 'mira', 'a')] } })
      .mockResolvedValueOnce({ ok: true, value: { room: room({ state: 'ended' }), messages: [line(2, 'carol', 'b')] } })
    const t = timers()
    const store = createRoomChatStore(() => ({ chatRoom }), t)
    store.subscribe('here:1', null, () => undefined)
    await flush()
    t.ticks[0]()
    await flush()
    expect(chatRoom).toHaveBeenLastCalledWith(null, 1)
    const state = store.get('here:1')
    expect(state.kind === 'ready' && state.messages.map((one) => one.id)).toEqual([1, 2])
    expect(state.kind === 'ready' && state.error).toBe('room_ended')
  })
})
