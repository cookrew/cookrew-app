// THE ROOM ON A SANDBOX'S CARD AT THE DEVICES STOP (Room UX v5, room-chat/MachineRoomRow.tsx):
// an owned room shows its members and SHARE (the owner alone included), a member's room
// shows OPEN, and a sandbox with no room still offers SHARE. House pattern: renderToStaticMarkup.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MachineRoomRow, roomOfMachine } from '../src/renderer/src/room-chat/MachineRoomRow'
import type { RoomRow } from '../src/shared/room-chat'

const row = (over: Partial<RoomRow> = {}): RoomRow => ({
  deviceId: '2a39e7f3-aaaa',
  roomId: 'r1',
  owner: 'anvztor',
  workspace: 'Room check',
  state: 'open',
  role: 'owner',
  members: [{ username: 'anvztor', role: 'owner' }],
  ...over
})
const paint = (room: RoomRow | null, sandbox = true): string =>
  renderToStaticMarkup(<MachineRoomRow room={room} sandbox={sandbox} onShare={() => undefined} onOpen={() => undefined} />)

describe('a sandbox card’s room row', () => {
  it('the owner, alone in the room: the avatar and SHARE', () => {
    const html = paint(row())
    expect(html).toContain('title="@anvztor (owner)"')
    expect(html).toContain('>SHARE<')
    expect(html).not.toContain('>OPEN<')
  })

  it('the owner with members: every avatar and SHARE', () => {
    const html = paint(row({ members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }] }))
    expect(html.match(/cr-room-ava/g)?.length).toBe(2)
    expect(html).toContain('>SHARE<')
  })

  it('a member: the avatars and OPEN, never SHARE', () => {
    const html = paint(row({ role: 'member', members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }] }))
    expect(html).toContain('>OPEN<')
    expect(html).not.toContain('>SHARE<')
  })

  it('a sandbox with no room still offers SHARE', () => {
    const html = paint(null)
    expect(html).toContain('>SHARE<')
    expect(html).not.toContain('cr-room-ava')
  })

  it('a machine that is no sandbox and has no room draws nothing; an ended room offers nothing', () => {
    expect(paint(null, false)).toBe('')
    expect(paint(row({ state: 'ended' }))).not.toContain('>SHARE<')
  })

  it('finds a machine’s room by its device id, in any case', () => {
    expect(roomOfMachine([row()], '2A39E7F3-AAAA')?.roomId).toBe('r1')
    expect(roomOfMachine([row()], 'other')).toBeNull()
  })
})
