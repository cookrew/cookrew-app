// A MEMBER TAKEN OFF A ROOM, OR A ROOM ENDED (prod QA 0.7.9): the view kept the members it last read in its head,
// the removed member's own avatar among them, and a browser card still said "You can use this browser." Closed,
// the view shows no list the registry would not give this account, and nothing on a card offers a use.
// House pattern: renderToStaticMarkup, no jsdom.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemberBrowserCard } from '../src/renderer/src/room-chat/MemberCards'
import { memberHeadOf } from '../src/renderer/src/room-chat/MemberRoomView'
import type { MemberCard } from '../src/shared/room-cards'
import type { ChatRoomNow } from '../src/shared/room-chat'

const room: ChatRoomNow = {
  role: 'member',
  roomId: 'r1',
  deviceId: 'sb-1',
  owner: 'anvztor',
  workspace: 'main',
  state: 'open',
  members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }],
  present: ['mira'],
  cardId: 'c1',
  agentName: 'Claude',
  collab: false
}
const browser = (operable: boolean): Extract<MemberCard, { kind: 'browser' }> =>
  ({ kind: 'browser', id: 'b1', name: 'Docs', url: 'https://example.com/', title: 'Example', creator: 'anvztor', operable }) as Extract<MemberCard, { kind: 'browser' }>

describe('the head of a member’s Room', () => {
  it('shows the room’s members while the member is in it, and after it ended', () => {
    expect(memberHeadOf(room, null)).toBe(room)
    expect(memberHeadOf(room, 'offline')).toBe(room)
    expect(memberHeadOf({ ...room, state: 'ended' }, 'room_ended')?.members).toHaveLength(2)
  })

  it('shows no list once the member was taken off it: the registry gives them none', () => {
    expect(memberHeadOf(room, 'removed')).toBeNull()
    expect(memberHeadOf(null, null)).toBeNull()
  })
})

describe('a browser card in a closed room', () => {
  for (const operable of [true, false]) {
    it(`says nothing of who may use it (${operable ? 'granted' : 'view only'})`, () => {
      const html = renderToStaticMarkup(<MemberBrowserCard api={{}} deviceId="sb-1" owner="anvztor" cards={[]} closed card={browser(operable)} />)
      expect(html).not.toContain('You can use this browser')
      expect(html).not.toContain('can let you use it')
      expect(html).not.toMatch(/<input|<form/)
      expect(html).toContain('No live picture: this room is closed.')
    })
  }

  it('while open, still says it', () => {
    expect(renderToStaticMarkup(<MemberBrowserCard api={{}} deviceId="sb-1" owner="anvztor" cards={[]} closed={false} card={browser(true)} />)).toContain('You can use this browser')
    expect(renderToStaticMarkup(<MemberBrowserCard api={{}} deviceId="sb-1" owner="anvztor" cards={[]} closed={false} card={browser(false)} />)).toContain('View only: @anvztor can let you use it.')
  })
})
