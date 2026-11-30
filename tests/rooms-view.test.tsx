import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RoomView } from '../src/shared/rooms'
import type { RoomMessage } from '../src/shared/room'
import { SandboxRoomLine } from '../src/renderer/src/room/SandboxRoomLine'
import { invitedList, ShareSheetBody } from '../src/renderer/src/room/ShareSheet'
import { RoomsYoureIn } from '../src/renderer/src/room/RoomsYoureIn'
import { leaveProblemOf, MEMBERS_COPY, MembersPanel } from '../src/renderer/src/room/MembersPanel'
import { ChangesList, RoomHead, RoomMessageRow } from '../src/renderer/src/room/RoomView'
import { RoomsProvider } from '../src/renderer/src/room/RoomsSurface'
import { ageOf, diffFiles, roomNowOf, untilOf } from '../src/renderer/src/room/room-here'
import { createRoomsStore } from '../src/renderer/src/room/rooms-store'
import { desktopRooms, ROOMS_COPY, roomsAnswerOf, roomsSentence, type RoomsTransport } from '../src/renderer/src/room/rooms-transport'
import type { RoomTransport } from '../src/renderer/src/room/room-transport'
import { SandboxesView } from '../src/renderer/src/routing/SandboxesSection'

/**
 * ROOMS, AS BOTH ENDS DRAW THEM (redesign 2026-11-30): the room on its
 * sandbox's card, the Share sheet (its owner's only), Rooms you're in, the
 * room with its authors, Changes and Members, and the store and answers they
 * are drawn from. One set of components: nothing here names a surface.
 */

const SANDBOX = '11111111-2222-4333-8444-555555555555'
const NOW = 1_780_000_000_000
const room = (over: Partial<RoomView> = {}): RoomView => ({
  id: 'room_1',
  deviceId: SANDBOX,
  account: 'anvztor',
  workspace: 'main',
  owner: 'anvztor',
  members: [
    { username: 'anvztor', role: 'owner' },
    { username: 'mira', role: 'member' },
    { username: 'carol', role: 'member' }
  ],
  state: 'open',
  createdAt: 1,
  endsAt: NOW + 21 * 3_600_000 + 60_000,
  lastMessageAt: NOW - 120_000,
  ...over
})
const said = (id: number, text: string, username = 'mira', role: RoomMessage['author']['role'] = 'guest'): RoomMessage => ({ id, at: NOW - 120_000, author: { username, role }, text })
const html = (element: React.ReactElement): string => renderToStaticMarkup(element)
const none = (): void => undefined

describe('the room on its sandbox’s card', () => {
  it('shows its members as faces, the newest line with its author and age, the changes, and Share for the owner', () => {
    const out = html(createElement(SandboxRoomLine, { room: room(), glance: { last: said(3, 'the timezone test is green now'), changes: 4, present: ['mira'], workingFor: null }, canShare: true, now: NOW, onShare: none, onOpen: none }))
    expect(out).toContain('>AN<')
    expect(out).toContain('>MI<')
    expect(out).toContain('3 in the room')
    expect(out).toMatch(/<b>@mira<\/b>: the timezone test is green now/)
    expect(out).toContain('>2m<')
    expect(out).toContain('Changes 4')
    expect(out).toContain('>Share<')
    expect(out).toContain('>Open room<')
    // The one seen in the last minute wears the dot; the others do not.
    expect(out).toMatch(/data-present="true"[^>]*aria-label="@mira, here"/)
    expect(out).not.toMatch(/aria-label="@carol, here"/)
  })

  it('a sandbox with no room asks for its first share, with the same Share', () => {
    const out = html(createElement(SandboxRoomLine, { room: null, glance: null, canShare: true, now: NOW, onShare: none, onOpen: none }))
    expect(out).toContain('Share this workspace to work on it together')
    expect(out).toContain('>Share<')
    expect(out).not.toContain('Open room')
  })

  it('a room handed to someone else keeps Open and loses Share on its sandbox’s card', () => {
    const out = html(createElement(SandboxRoomLine, { room: room({ owner: 'mira' }), glance: null, canShare: false, now: NOW, onShare: none, onOpen: none }))
    expect(out).not.toContain('>Share<')
    expect(out).toContain('>Open room<')
  })

  it('draws a line as text', () => {
    const out = html(createElement(SandboxRoomLine, { room: room(), glance: { last: said(3, '<img src=x onerror=alert(1)>'), changes: null, present: [], workingFor: null }, canShare: false, now: NOW, onShare: none, onOpen: none }))
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(out).not.toContain('<img')
  })
})

describe('the Share sheet', () => {
  const sheet = (over: Partial<React.ComponentProps<typeof ShareSheetBody>> = {}): string =>
    html(createElement(ShareSheetBody, { room: room(), workspace: 'Sandbox 1', me: 'anvztor', now: NOW, onInvite: none, onCancel: none, ...over }))

  it('is the New device sheet’s shape: SHARE “main”, one people field, what they can and cannot do, the end, INVITE', () => {
    const out = sheet()
    expect(out).toContain('class="cr-ws-new cr-new-sheet"')
    expect(out).toContain('SHARE “main”')
    expect(out).toContain('People (usernames, spaces or commas)')
    expect(out).toMatch(/<dt>They can<\/dt><dd>Chat · ask the agent to change this workspace · see changes<\/dd>/)
    expect(out).toMatch(/<dt>They cannot<\/dt><dd>Open your terminals, reach your other machines, or use your account<\/dd>/)
    expect(out).toContain('The agent works with the sandbox’s files, so only invite people you would show this workspace.')
    expect(out).toContain('The sandbox ends in 21 h; the room ends with it.')
    expect(out).toMatch(/class="cr-ws-create"[^>]*>INVITE</)
    expect(out.match(/<input/g)).toHaveLength(1)
  })

  it('is the owner’s only: a member is drawn nothing', () => {
    expect(sheet({ me: 'mira' })).toBe('')
    expect(sheet({ room: room({ owner: 'mira' }), me: 'anvztor' })).toBe('')
  })

  it('a sandbox with no room yet says how to open one, and cannot invite', () => {
    const out = sheet({ room: null })
    expect(out).toContain('SHARE “Sandbox 1”')
    expect(out).toContain('Share a workspace into this sandbox first')
    expect(out).toMatch(/class="cr-ws-create" disabled=""/)
  })

  it('an ended room cannot invite', () => {
    expect(sheet({ room: room({ state: 'ended' }) })).toContain(ROOMS_COPY.room_ended)
  })

  it('INVITE sends the members it has and the names typed, never the owner, and not past 20', () => {
    expect(invitedList(room(), '@dave, mira anvztor')).toEqual(['mira', 'carol', 'dave'])
    expect(invitedList(room(), Array.from({ length: 18 }, (_, i) => `u${i}`).join(' '))).toHaveLength(20)
    expect(invitedList(room(), Array.from({ length: 19 }, (_, i) => `u${i}`).join(' '))).toBeNull()
  })
})

describe('Rooms you’re in', () => {
  it('lists the rooms on other accounts’ sandboxes: the owner’s face, the workspace and whose, the newest line, Open', () => {
    const theirs = room({ id: 'room_2', account: 'carol', owner: 'carol', members: [{ username: 'carol', role: 'owner' }, { username: 'me', role: 'member' }] })
    const out = html(createElement(RoomsYoureIn, { rooms: [room({ account: 'me', owner: 'me' }), theirs], me: 'me', glances: { room_2: { last: said(9, 'can you check the flaky test?', 'carol'), changes: 0, present: [], workingFor: null } }, now: NOW, onOpen: none }))
    expect(out).toContain('Rooms you’re in')
    expect(out).toContain('>CA<')
    expect(out).toContain('<b>main</b> <small>@carol’s</small>')
    expect(out).toContain('can you check the flaky test?')
    expect(out).toContain('>Open<')
    expect(out.match(/data-room=/g)).toHaveLength(1)
  })

  it('draws nothing when there are none', () => {
    expect(html(createElement(RoomsYoureIn, { rooms: [room({ account: 'me' })], me: 'me', glances: {}, now: NOW, onOpen: none }))).toBe('')
  })
})

describe('inside a room', () => {
  it('says who said each line, and draws the agent as itself', () => {
    const person = html(createElement(RoomMessageRow, { message: said(1, 'nice. can we ship?', 'carol') }))
    expect(person).toContain('>CA<')
    expect(person).toContain('>carol</b>')
    expect(person).toContain('data-role="person"')
    const agent = html(createElement(RoomMessageRow, { message: said(2, 'done: calc.py lint fixed', 'agent', 'agent') }))
    expect(agent).toContain('data-role="agent"')
    expect(agent).toContain('>◆<')
  })

  it('heads with the workspace, the sandbox and whose, the faces with who is here, Members, and who the agent works for', () => {
    const out = html(createElement(RoomHead, { room: room(), sandbox: 'Sandbox 1', here: { id: 'room_1', workspace: 'main', owner: 'anvztor', state: 'open', members: room().members, present: ['carol'], workingFor: 'carol', agent: { name: 'agent', status: 'answering' } }, onMembers: none, onClose: none }))
    expect(out).toContain('<b>main</b>')
    expect(out).toContain('Sandbox 1 · @anvztor')
    expect(out).toContain('>Members<')
    expect(out).toContain('agent is working for @carol')
    expect(out).toMatch(/aria-label="@carol, here"/)
  })

  it('draws a file path without control or bidi characters, keeping the diff body as text', () => {
    const files = diffFiles('diff --git a/\u001b[31mevil\u202egnp.exe b/safe.py\ndiff --git a/x b/\u202eevil.py\n+<img src=x onerror=alert(1)>')
    expect(files[0].path).toBe('safe.py')
    expect(files[1].path).toBe('evil.py')
    for (const file of files) expect(file.path).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/)
    expect(files[1].lines.join('\n')).toContain('<img src=x onerror=alert(1)>')
    const shown = html(createElement(ChangesList, { files: diffFiles('diff --git a/a b/\u202eevil.py\n+x'), truncated: false }))
    // The path it is filed under is clean; the body stays the diff's own text.
    expect(shown).toContain('<span class="cr-rooms-path">evil.py</span>')
    expect(shown).not.toMatch(/cr-rooms-path">[^<]*[\u202a-\u202e\u2066-\u2069]/)
  })

  it('shows the changes file by file with lines added and taken away', () => {
    const text = ['diff --git a/calc.py b/calc.py', '--- a/calc.py', '+++ b/calc.py', '@@ -1 +1,2 @@', '-x = 1', '+x = 2', '+y = 3', 'diff --git a/test_calc.py b/test_calc.py', '+++ b/test_calc.py', '+def test(): pass'].join('\n')
    const files = diffFiles(text)
    expect(files.map((file) => [file.path, file.added, file.removed])).toEqual([['calc.py', 2, 1], ['test_calc.py', 1, 0]])
    const out = html(createElement(ChangesList, { files, truncated: false }))
    expect(out).toContain('calc.py')
    expect(out).toContain('+2')
    expect(out).toContain(' −1')
    expect(html(createElement(ChangesList, { files: [], truncated: false }))).toContain('Nothing has changed')
  })
})

describe('the Members panel, by who is looking', () => {
  const panel = (me: string, over: Partial<React.ComponentProps<typeof MembersPanel>> = {}): string =>
    html(createElement(MembersPanel, { room: room(), me, onTransfer: none, onRemove: none, onLeave: none, ...over }))

  it('the owner: MAKE OWNER and REMOVE on each other member, and a sentence that it hands the room over instead of leaving', () => {
    const out = panel('anvztor')
    expect(out.match(/MAKE OWNER/g)).toHaveLength(2)
    expect(out.match(/>REMOVE</g)).toHaveLength(2)
    expect(out).not.toContain('LEAVE ROOM')
    expect(out).toContain('hand the room over to a member')
  })

  it('a member: LEAVE ROOM only', () => {
    const out = panel('mira')
    expect(out).toContain('LEAVE ROOM')
    expect(out).not.toContain('MAKE OWNER')
    expect(out).not.toContain('>REMOVE<')
  })

  it('the sandbox’s account, once the room is handed over: no LEAVE, and why', () => {
    const handed = room({ owner: 'mira' })
    const out = panel('anvztor', { room: handed })
    expect(out).not.toContain('LEAVE ROOM')
    expect(out).not.toContain('MAKE OWNER')
    expect(out).toContain('This is your sandbox’s room — end the sandbox instead of leaving.')
    expect(out).not.toContain('hand the room over to a member')
  })

  it('the new owner, who is not the sandbox’s account: hands over instead of leaving', () => {
    const out = panel('mira', { room: room({ owner: 'mira' }) })
    expect(out).not.toContain('LEAVE ROOM')
    expect(out.match(/MAKE OWNER/g)).toHaveLength(2)
    expect(out).toContain('hand the room over to a member')
    expect(out).not.toContain('end the sandbox instead of leaving')
  })

  it('an ordinary member of a handed-over room may still leave', () => {
    const out = panel('carol', { room: room({ owner: 'mira' }) })
    expect(out).toContain('LEAVE ROOM')
    expect(out).not.toContain('end the sandbox instead of leaving')
  })

  it('a leave refused owner_must_transfer says why for the sandbox’s account, and keeps other refusals', () => {
    const handed = room({ owner: 'mira' })
    expect(leaveProblemOf(handed, 'anvztor', ROOMS_COPY.owner_must_transfer)).toBe(MEMBERS_COPY.sandboxStays)
    expect(leaveProblemOf(room(), 'anvztor', ROOMS_COPY.owner_must_transfer)).toBe(ROOMS_COPY.owner_must_transfer)
    expect(leaveProblemOf(handed, 'anvztor', ROOMS_COPY.offline)).toBe(ROOMS_COPY.offline)
    expect(leaveProblemOf(handed, 'carol', null)).toBeNull()
  })

  it('asks before a hand-over and before a removal', () => {
    expect(panel('anvztor', { asking: { kind: 'owner', username: 'carol' } })).toContain('@carol will manage this room')
    expect(panel('anvztor', { asking: { kind: 'remove', username: 'carol' } })).toContain('Remove @carol? They leave the room at once.')
  })

  it('an ended room changes no more, and a refusal is a plain sentence', () => {
    expect(panel('anvztor', { room: room({ state: 'ended' }) })).not.toContain('MAKE OWNER')
    expect(panel('mira', { problem: ROOMS_COPY.owner_must_transfer })).toContain('role="alert">You own this room. Hand it to a member first, or end the sandbox.<')
  })
})

describe('what a sandbox says of its room, from either build', () => {
  it('reads the redesign’s answer', () => {
    const now = roomNowOf({ id: 'r', workspace: 'main', owner: 'a', state: 'open', members: [{ username: 'a', role: 'owner' }], present: ['a'], workingFor: 'a', agent: { name: 'Claude', status: 'answering' }, last: said(1, 'hi') })
    expect(now?.here).toMatchObject({ workspace: 'main', present: ['a'], workingFor: 'a' })
    expect(now?.last?.text).toBe('hi')
  })

  it('reads one built before it: its name, and its guests as members', () => {
    const now = roomNowOf({ name: 'Lab', owner: 'a', agent: { name: 'Claude', status: 'idle' }, members: [{ username: 'a', role: 'owner' }, { username: 'b', role: 'guest' }] })
    expect(now?.here).toMatchObject({ workspace: 'Lab', state: 'open', present: [], workingFor: null, members: [{ username: 'a', role: 'owner' }, { username: 'b', role: 'member' }] })
    expect(now?.last).toBeNull()
    expect(roomNowOf('nope')).toBeNull()
  })

  it('caps who is here at 256, and reads it without duplicates', () => {
    const names = [...Array.from({ length: 300 }, (_, i) => `u${i}`), 'u0', 'u1']
    const now = roomNowOf({ id: 'r', workspace: 'main', owner: 'a', state: 'open', members: [{ username: 'a', role: 'owner' }], present: names, agent: {} })
    expect(now?.here.present).toHaveLength(256)
    expect(new Set(now?.here.present).size).toBe(256)
    expect(now?.here.present).toEqual(Array.from({ length: 256 }, (_, i) => `u${i}`))
  })

  it('a page of messages longer than the page size is no page', async () => {
    const { parseRoomMessages, ROOM_PAGE_MAX } = await import('../src/shared/room')
    const one = (id: number): object => ({ id, at: 1, author: { username: 'a', role: 'guest' }, text: 'x' })
    expect(parseRoomMessages({ messages: Array.from({ length: ROOM_PAGE_MAX }, (_, i) => one(i + 1)) })).toHaveLength(ROOM_PAGE_MAX)
    expect(parseRoomMessages({ messages: Array.from({ length: ROOM_PAGE_MAX + 1 }, (_, i) => one(i + 1)) })).toEqual([])
  })

  it('says ages and ends as a card does', () => {
    expect(ageOf(NOW - 10_000, NOW)).toBe('now')
    expect(ageOf(NOW - 120_000, NOW)).toBe('2m')
    expect(ageOf(NOW - 3 * 3_600_000, NOW)).toBe('3h')
    expect(untilOf(NOW + 21 * 3_600_000 + 1, NOW)).toBe('21 h')
    expect(untilOf(NOW - 1, NOW)).toBeNull()
  })
})

const fakeInside = (over: Partial<RoomTransport> = {}): RoomTransport => ({
  key: 'k',
  info: async () => ({ ok: true, value: { here: { id: 'room_1', workspace: 'main', owner: 'me', state: 'open', members: [], present: ['mira'], workingFor: 'mira', agent: { name: 'agent', status: 'idle' } }, last: said(4, 'hello') } }),
  messages: async () => ({ ok: true, value: [] }),
  send: async () => ({ ok: true, value: null }),
  diff: async () => ({ ok: true, value: { text: 'diff --git a/a b/a\n+x', truncated: false } }),
  watch: () => () => undefined,
  ...over
})

describe('the rooms store', () => {
  const transport = (over: Partial<RoomsTransport> = {}): RoomsTransport => ({
    list: async () => ({ ok: true, value: [room({ account: 'me', owner: 'me' }), room({ id: 'room_2', account: 'carol', owner: 'carol' })] }),
    share: async (roomId, usernames) => ({ ok: true, value: room({ id: roomId, account: 'me', owner: 'me', members: [{ username: 'me', role: 'owner' }, ...usernames.map((username) => ({ username, role: 'member' as const }))] }) }),
    transfer: async (roomId, username) => ({ ok: true, value: room({ id: roomId, account: 'me', owner: username }) }),
    leave: async () => ({ ok: true, value: true }),
    inside: () => fakeInside(),
    ...over
  })

  it('lists the rooms it owns and the ones it is in, and glances into each', async () => {
    const store = createRoomsStore(transport(), 'me')
    await store.refresh()
    const state = store.get()
    expect(state.rooms.map((one) => one.id)).toEqual(['room_1', 'room_2'])
    expect(store.roomOn(SANDBOX)?.id).toBe('room_1')
    expect(state.glances.room_1).toEqual({ last: said(4, 'hello'), changes: 1, present: ['mira'], workingFor: 'mira' })
  })

  it('a share, a hand-over and a leave change the list it holds; a refusal is its sentence', async () => {
    const store = createRoomsStore(transport(), 'me')
    await store.refresh()
    expect(await store.share('room_1', ['dave'])).toBeNull()
    expect(store.get().rooms[0].members.map((one) => one.username)).toEqual(['me', 'dave'])
    expect(await store.transfer('room_1', 'dave')).toBeNull()
    expect(store.get().rooms[0].owner).toBe('dave')
    expect(await store.leave('room_2')).toBeNull()
    expect(store.get().rooms.map((one) => one.id)).toEqual(['room_1'])
    const refusing = createRoomsStore(transport({ leave: async () => ({ ok: false, why: ROOMS_COPY.owner_must_transfer }) }), 'me')
    expect(await refusing.leave('room_1')).toBe(ROOMS_COPY.owner_must_transfer)
  })

  it('a list it cannot have is said, and nothing is glanced', async () => {
    const store = createRoomsStore(transport({ list: async () => ({ ok: false, why: ROOMS_COPY.offline }) }), 'me')
    await store.refresh()
    expect(store.get()).toMatchObject({ loaded: true, problem: ROOMS_COPY.offline, rooms: [] })
  })
})

describe('the desktop’s transport and its sentences', () => {
  it('is absent on a bridge without the rooms channels', () => {
    expect(desktopRooms({})).toBeNull()
  })

  it('goes into a room of its own account as its machine, and into another’s as a guest', () => {
    const rooms = desktopRooms({ roomsList: async () => ({ ok: true, value: [] }), roomsShare: async () => ({ ok: false, error: 'x' }), roomsTransfer: async () => ({ ok: false, error: 'x' }), roomsLeave: async () => ({ ok: true, value: true }) })
    expect(rooms?.inside(room({ account: 'me', owner: 'mira' }), 'me').key).toBe(`owner/${SANDBOX}`)
    expect(rooms?.inside(room({ account: 'carol', owner: 'me' }), 'me').key).toBe(`guest/carol/${SANDBOX}`)
  })

  it('says every refusal in plain words, never the registry’s', () => {
    expect(roomsSentence({ ok: false, error: 'unknown_user', usernames: ['zed', 'qa'] })).toBe('Nobody on cookrew.dev is called @zed, @qa.')
    expect(roomsSentence({ ok: false, error: 'not_owner' })).toBe(ROOMS_COPY.not_owner)
    expect(roomsSentence({ ok: false, reason: 'not_owner' })).toBe(ROOMS_COPY.notHere)
    expect(roomsSentence({ ok: false, error: 'session-expired' })).toBe(ROOMS_COPY.signedOut)
    expect(roomsSentence({ ok: false, error: 'something_new' })).toBe(ROOMS_COPY.failed)
    expect(roomsAnswerOf(null)).toEqual({ ok: false, why: ROOMS_COPY.failed })
  })
})

describe('one set of components, and the old entries gone', () => {
  it('the rooms surface renders its children untouched before a sign-in', () => {
    expect(html(createElement(RoomsProvider, { transport: null, me: null, children: createElement('i', null, 'x') }))).toBe('<i>x</i>')
  })

  it('no rooms component reaches the desktop’s bridge itself', () => {
    const dir = path.join(__dirname, '..', 'src', 'renderer', 'src', 'room')
    for (const file of ['RoomsSurface.tsx', 'SandboxRoomLine.tsx', 'ShareSheet.tsx', 'RoomsYoureIn.tsx', 'MembersPanel.tsx', 'RoomView.tsx', 'RoomAvatars.tsx', 'rooms-store.ts', 'rooms-transport.ts', 'room-here.ts']) {
      expect(readFileSync(path.join(dir, file), 'utf8'), file).not.toMatch(/^import (?!type\b)[^\n]*from '\.\.\/api'/m)
    }
  })

  it('Launch settings draws no Guests and no Shared with me', () => {
    const out = html(
      createElement(SandboxesView, {
        hosts: [{ machineId: 'here', name: 'Solis-Core', local: true, problem: null, rows: [{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready', deviceId: SANDBOX, error: null }] }],
        api: { callMachine: async () => ({ status: 200, body: null }) },
        onChanged: none
      })
    )
    expect(out).toContain('Sandbox 1')
    expect(out).not.toContain('Guests')
    expect(out).not.toContain('Open room')
    const guide = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'routing', 'DevicesGuide.tsx'), 'utf8')
    expect(guide).not.toMatch(/SharedWithMe|Shared with me/)
  })
})
