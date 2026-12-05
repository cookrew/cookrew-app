// A ROOM'S MEMBER ON THE CONSOLE SEES THE DESKTOP'S ROOM (owner 2026-12-05): the very view the
// desktop draws (room-chat/MemberRoomView.tsx), fed the console's own api and store instead of
// the Electron bridge, with the welcome's steps as real presses and never "get the app".
// House pattern: renderToStaticMarkup, no jsdom (the effects are the browser run's,
// tests/console-member-room.e2e.test.ts).
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConsoleRoom } from '../src/renderer/src/console/SelectedSandbox'
import { memberRoomPlace } from '../src/renderer/src/room-chat/member-room-place'
import { createRoomChatStore } from '../src/renderer/src/room-chat/room-chat-store'
import { SHARED_WORDS } from '../src/renderer/src/zoom/shared-sandbox'
import type { MemberRoomRow } from '../src/shared/room-chat'

const ROW: MemberRoomRow = {
  deviceId: 'ae7d6e56-0c05-83af-aeb6-3a05f93f22aa',
  roomId: 'r'.repeat(22),
  owner: 'anvztor',
  workspace: 'main',
  state: 'open',
  role: 'member',
  members: [
    { username: 'anvztor', role: 'owner' },
    { username: 'irisyuan', role: 'member' }
  ]
}

const api = () => ({
  chatRoom: vi.fn(),
  chatPost: vi.fn(),
  chatSend: vi.fn(),
  chatCards: vi.fn(),
  chatLeave: vi.fn()
})

afterEach(() => memberRoomPlace.close())

describe('the console’s member Room', () => {
  it('is the desktop’s member view: the CHAT, its box, the members and the back, for the Room this console opened', () => {
    memberRoomPlace.open(ROW)
    const made = api()
    const html = renderToStaticMarkup(<ConsoleRoom api={made} store={createRoomChatStore(() => made)} />)
    expect(html).toContain('class="cr-room-view"')
    expect(html).toContain('Room · @anvztor’s sandbox')
    expect(html).toContain('aria-label="Message the room"')
    expect(html).toContain('aria-label="Back to devices"')
    expect(html).toContain('title="Members"')
  })

  it('opens on the welcome with the steps as presses (SAY HELLO, NEW NOTE), never a link to get the app', () => {
    memberRoomPlace.open(ROW)
    const made = api()
    const html = renderToStaticMarkup(<ConsoleRoom api={made} store={createRoomChatStore(() => made)} />)
    expect(html).toContain('SAY HELLO')
    expect(html).toContain('data-welcome-step="notes"')
    expect(html).not.toContain('GET THE APP')
    expect(html).not.toContain('Cookrew app')
    expect(html).not.toMatch(/<a [^>]*href="https:\/\/cookrew\.dev\/"/)
  })

  it('draws nothing while no Room is open', () => {
    const made = api()
    expect(renderToStaticMarkup(<ConsoleRoom api={made} store={createRoomChatStore(() => made)} />)).toBe('')
  })

  it('the shared frame no longer sends the member to the app', () => {
    expect(SHARED_WORDS.unseen).not.toMatch(/app/i)
  })
})
