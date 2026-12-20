// A SHARED CARD'S ROOM FROM THE DESKTOP'S MAIN (main/room/room-chat.ts): whose
// room a sandbox has decides the line (the owner's machine call, a member's
// guest pass), and every word is checked before it leaves.
import { describe, expect, it, vi } from 'vitest'
import { createRoomChat, registerRoomChatIpc, type RoomCallAnswer } from '../src/main/room/room-chat'
import type { GuestClient } from '../src/main/room/guest-client'
import type { RoomView } from '../src/shared/rooms'
import type { ChatEvent } from '../src/shared/room-chat'

const view = (over: Partial<RoomView> = {}): RoomView => ({
  id: 'room1',
  deviceId: 'sand1',
  account: 'anvztor',
  workspace: 'main',
  owner: 'anvztor',
  members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }],
  state: 'open',
  createdAt: 1,
  endsAt: 2,
  lastMessageAt: 0,
  ...over
})

const INFO = { name: 'main', owner: 'anvztor', agent: { name: 'Claude', status: 'idle' }, members: [{ username: 'mira', role: 'member' }], present: ['mira'], cardId: 'c1', state: 'open' }
const MESSAGE = { id: 1, at: 5, author: { username: 'mira', role: 'guest' }, text: 'hi' }

function guestOf(answer: (method: string, route: string, body?: unknown) => RoomCallAnswer): GuestClient & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    call: async (_room, method, route, body) => {
      calls.push(`${method} ${route}`)
      return answer(method, route, body)
    },
    stream: () => () => undefined,
    fetch: async () => null,
    forget: () => undefined
  }
}

const routed = (method: string, route: string): RoomCallAnswer => {
  if (route === 'api/room') return { status: 200, body: INFO }
  if (route.startsWith('api/room/messages') && method === 'GET') return { status: 200, body: { messages: [MESSAGE] } }
  return { status: 201, body: { message: { ...MESSAGE, id: 2 } } }
}

function chatAs(self: string, rooms: RoomView[], guest = guestOf(routed), owner = vi.fn(async (_d: string, method: 'GET' | 'POST', route: string) => routed(method, route))) {
  const events: ChatEvent[] = []
  const chat = createRoomChat({
    rooms: async () => ({ ok: true, value: rooms }),
    share: async (_id, usernames) => ({ ok: true, value: view({ members: [{ username: 'anvztor', role: 'owner' }, ...usernames.map((username) => ({ username, role: 'member' as const }))] }) }),
    leave: async () => ({ ok: true, value: true }),
    self: () => self,
    ownerCall: owner,
    guest,
    push: (event) => events.push(event),
    sleep: () => new Promise(() => undefined)
  })
  return { chat, guest, owner, events }
}

describe('whose room, and which line', () => {
  it('the owner reads its own sandbox over the machine call line', async () => {
    const { chat, owner, guest } = chatAs('anvztor', [view()])
    const read = await chat.room('sand1')
    expect(read.ok && read.value.room.role).toBe('owner')
    expect(read.ok && read.value.room.roomId).toBe('room1')
    expect(read.ok && read.value.messages.map((one) => one.id)).toEqual([1])
    expect(owner).toHaveBeenCalledWith('sand1', 'GET', 'api/room', undefined)
    expect(guest.calls).toEqual([])
  })

  it('a member reads another account’s sandbox as a guest', async () => {
    const { chat, owner, guest } = chatAs('mira', [view()])
    const read = await chat.room('sand1')
    expect(read.ok && read.value.room.role).toBe('member')
    expect(read.ok && read.value.room.present).toEqual(['mira'])
    expect(guest.calls).toEqual(['GET api/room', 'GET api/room/messages?after=0'])
    expect(owner).not.toHaveBeenCalled()
  })

  it('a sandbox whose room this account is not in has none', async () => {
    const { chat } = chatAs('carol', [view()])
    expect(await chat.room('sand1')).toEqual({ ok: false, error: 'no_room' })
    expect(await chat.room('../x')).toEqual({ ok: false, error: 'no_room' })
  })

  it('reads every room this account is in, owned and member, each with its role', async () => {
    const own = view({ id: 'r2', deviceId: 'sand2', account: 'mira', owner: 'mira', workspace: 'Room check', members: [{ username: 'mira', role: 'owner' }] })
    const rooms = vi.fn(async () => ({ ok: true as const, value: [view(), own, view({ id: 'r3', deviceId: 'sand3', account: 'carol', members: [] })] }))
    const chat = createRoomChat({
      rooms,
      share: async () => ({ ok: false, error: 'x' }),
      leave: async () => ({ ok: true, value: true }),
      self: () => 'mira',
      ownerCall: async () => ({ status: 0, body: null }),
      guest: guestOf(routed),
      push: () => undefined,
      now: () => 1_000
    })
    expect(await chat.rooms()).toEqual({
      ok: true,
      value: [
        { deviceId: 'sand1', roomId: 'room1', owner: 'anvztor', workspace: 'main', state: 'open', role: 'member', members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }] },
        // The owner alone: still its room, still its row (the owner's own sandbox card draws it).
        { deviceId: 'sand2', roomId: 'r2', owner: 'mira', workspace: 'Room check', state: 'open', role: 'owner', members: [{ username: 'mira', role: 'owner' }] }
      ]
    })
    // The 30 s freshness holds: a second read within it asks the registry nothing.
    await chat.rooms()
    expect(rooms).toHaveBeenCalledTimes(1)
  })
})

describe('opening a Room costs one sandbox round trip', () => {
  it('asks the room’s info and its messages at once', async () => {
    let messagesAsked: () => void = () => undefined
    const asked = new Promise<void>((resolve) => (messagesAsked = resolve))
    // api/room answers only once the messages were asked: a read that waits for the info first never ends.
    const owner = vi.fn(async (_d: string, method: 'GET' | 'POST', route: string) => {
      if (route === 'api/room') await asked
      else messagesAsked()
      return routed(method, route)
    })
    const { chat } = chatAs('anvztor', [view()], guestOf(routed), owner)
    const read = await chat.room('sand1')
    expect(read.ok && read.value.messages.map((one) => one.id)).toEqual([1])
  })

  it('a read and a watch opened together share one registry read', async () => {
    let answer: (value: { ok: true; value: RoomView[] }) => void = () => undefined
    const rooms = vi.fn(() => new Promise<{ ok: true; value: RoomView[] }>((resolve) => (answer = resolve)))
    const chat = createRoomChat({
      rooms,
      share: async () => ({ ok: false, error: 'x' }),
      leave: async () => ({ ok: true, value: true }),
      self: () => 'anvztor',
      ownerCall: async (_d, method, route) => routed(method, route),
      guest: guestOf(routed),
      push: () => undefined,
      sleep: () => new Promise(() => undefined)
    })
    const reading = chat.room('sand1')
    const watching = chat.watch('sand1', 0)
    answer({ ok: true, value: [view()] })
    expect((await reading).ok).toBe(true)
    expect(await watching).toBe(true)
    expect(rooms).toHaveBeenCalledTimes(1)
  })
})

describe('words into the room', () => {
  it('a line without @agent is a post; with @agent it is an ask — and neither path takes the other’s words', async () => {
    const { chat, guest } = chatAs('mira', [view()])
    expect((await chat.post('sand1', 'nice work')).ok).toBe(true)
    expect((await chat.send('sand1', '@agent open the PR')).ok).toBe(true)
    expect(await chat.post('sand1', '@agent sneak')).toEqual({ ok: false, error: 'bad_text' })
    expect(await chat.send('sand1', 'no mention')).toEqual({ ok: false, error: 'bad_text' })
    expect(await chat.post('sand1', '   ')).toEqual({ ok: false, error: 'bad_text' })
    expect(guest.calls.filter((one) => one.startsWith('POST'))).toEqual(['POST api/room/messages', 'POST api/room/messages'])
  })

  it('a room that ended refuses with room_ended (409 from the sandbox)', async () => {
    const guest = guestOf((method, route) => (method === 'POST' ? { status: 409, body: { error: 'room_ended' } } : routed(method, route)))
    const { chat } = chatAs('mira', [view()], guest)
    expect(await chat.post('sand1', 'still here?')).toEqual({ ok: false, error: 'room_ended' })
  })

  it('a room the registry ended is refused before anything is sent', async () => {
    const { chat, guest } = chatAs('mira', [view({ state: 'ended' })])
    expect(await chat.post('sand1', 'hello')).toEqual({ ok: false, error: 'room_ended' })
    expect(guest.calls).toEqual([])
  })

  it('a removed member hears it', async () => {
    const guest = guestOf(() => ({ status: 401, body: null }))
    const { chat } = chatAs('mira', [view()], guest)
    expect(await chat.room('sand1')).toEqual({ ok: false, error: 'removed' })
  })
})

describe('members', () => {
  it('only the owner changes them; a member leaves', async () => {
    const owner = chatAs('anvztor', [view()])
    expect(await owner.chat.share('sand1', ['mira', '@carol'])).toEqual({ ok: true, value: ['mira', 'carol'] })
    expect(await owner.chat.share('sand1', ['not a name!'])).toEqual({ ok: false, error: 'bad_text' })
    const member = chatAs('mira', [view()])
    expect(await member.chat.share('sand1', ['carol'])).toEqual({ ok: false, error: 'removed' })
    expect(await member.chat.leave('sand1')).toEqual({ ok: true, value: true })
    expect((await owner.chat.leave('sand1')).ok).toBe(false)
  })
})

describe('the watch', () => {
  it('a member’s watch streams, and an end for good is pushed once as a refusal', async () => {
    const held: { heard: (message: never) => void; end: (status: number) => void } = { heard: () => undefined, end: () => undefined }
    const guest: GuestClient = {
      call: async () => ({ status: 200, body: null }),
      fetch: async () => null,
      stream: (_room, _after, onMessage, onEnd) => {
        held.heard = onMessage as never
        held.end = onEnd
        return () => undefined
      },
      forget: () => undefined
    }
    const { chat, events } = chatAs('mira', [view()], guest as never)
    expect(await chat.watch('sand1', 0)).toBe(true)
    held.heard(MESSAGE as never)
    held.end(403)
    expect(events).toEqual([{ deviceId: 'sand1', messages: [MESSAGE] }, { deviceId: 'sand1', error: 'removed' }])
    expect(await chat.watch('sand1', null)).toBe(true)
  })
})

describe('its IPC', () => {
  it('registers exactly the chat channels', () => {
    const channels: string[] = []
    registerRoomChatIpc((channel) => channels.push(channel), chatAs('mira', [view()]).chat)
    expect(channels).toEqual(['chat:rooms', 'chat:room', 'chat:post', 'chat:send', 'chat:watch', 'chat:share', 'chat:leave', 'chat:collab'])
  })
})

describe('a member taken off the Room is told so, not "no room" (console QA 2026-12-05)', () => {
  /** The relay's own answer to an account that is no longer a guest there: not found, as for anything not theirs. */
  const RELAY_NOT_FOUND: RoomCallAnswer = { status: 404, body: { error: 'not_found', message: 'Not found.' } }

  function removable() {
    let rooms: RoomView[] = [view()]
    let refused = false
    const guest = guestOf((method, route) => (refused ? RELAY_NOT_FOUND : routed(method, route)))
    let streamEnd: ((status: number) => void) | null = null
    guest.stream = (_room, _after, _onMessage, onEnd) => {
      streamEnd = onEnd
      return () => undefined
    }
    const events: ChatEvent[] = []
    let reads = 0
    const chat = createRoomChat({
      rooms: async () => {
        reads += 1
        return { ok: true, value: rooms }
      },
      share: async () => ({ ok: false, error: 'not_owner' }),
      leave: async () => ({ ok: true, value: true }),
      self: () => 'mira',
      ownerCall: vi.fn(),
      guest,
      push: (event) => events.push(event),
      sleep: () => new Promise(() => undefined)
    })
    const remove = (): void => {
      rooms = [view({ members: [{ username: 'anvztor', role: 'owner' }] })]
      refused = true
    }
    return { chat, events, remove, reads: () => reads, endStream: (status: number) => streamEnd?.(status) }
  }

  it('its next read of the Room, and of its cards, says removed', async () => {
    const { chat, remove } = removable()
    expect((await chat.room('sand1')).ok).toBe(true)
    remove()
    expect(await chat.room('sand1', 1)).toEqual({ ok: false, error: 'removed' })
    expect(await chat.reach('sand1', 'GET', 'api/room/cards')).toEqual({ status: 403, body: { error: 'not_member' } })
    expect(await chat.post('sand1', 'still here?')).toEqual({ ok: false, error: 'removed' })
  })

  it('its stream ending on the relay’s refusal says removed', async () => {
    const { chat, events, remove, endStream } = removable()
    expect((await chat.room('sand1')).ok).toBe(true)
    expect(await chat.watch('sand1', 1)).toBe(true)
    remove()
    endStream(404)
    await vi.waitFor(() => expect(events).toContainEqual({ deviceId: 'sand1', error: 'removed' }))
  })

  it('a sandbox that never had this member’s Room is still "no room", and a member still on it keeps the sandbox’s own word', async () => {
    const { chat } = removable()
    expect(await chat.room('other-sandbox')).toEqual({ ok: false, error: 'no_room' })
    const still = chatAs('mira', [view()], guestOf(() => ({ status: 404, body: { error: 'There is no room on this computer.' } })))
    expect(await still.chat.reach('sand1', 'GET', 'api/room/cards')).toEqual({ status: 404, body: { error: 'There is no room on this computer.' } })
  })
})

describe('the member list is the registry’s, not the sandbox’s older copy (room removed leftovers, 2026-12-05)', () => {
  // The sandbox shows a guest list up to a minute old (main/room/room-members.ts · MEMBERS_SHOW_MS): right after a
  // removal it still names the member who is gone. The registry's room is what this client already holds.
  const STALE = { ...INFO, members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'guest' }, { username: 'carol', role: 'guest' }] }
  const answering = (method: string, route: string): RoomCallAnswer => (route === 'api/room' ? { status: 200, body: STALE } : routed(method, route))

  it('the owner, right after taking a member off, reads the list without them', async () => {
    const owner = vi.fn(async (_d: string, method: 'GET' | 'POST', route: string) => answering(method, route))
    const { chat } = chatAs('anvztor', [view({ members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }] })], guestOf(answering), owner)
    const read = await chat.room('sand1')
    expect(read.ok && read.value.room.members).toEqual([
      { username: 'anvztor', role: 'owner' },
      { username: 'mira', role: 'member' }
    ])
  })

  it('a member reads the list the registry gave them, the owner first', async () => {
    const { chat } = chatAs('mira', [view({ members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }] })], guestOf(answering))
    const read = await chat.room('sand1')
    expect(read.ok && read.value.room.members.map((one) => one.username)).toEqual(['anvztor', 'mira'])
  })
})
