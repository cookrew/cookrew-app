import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SandboxOrder } from '../src/shared/cloud'
import type { RoomView } from '../src/shared/rooms'

// The sheet's chunk pulls in the wall's CSS: not a module a node render can load.
vi.mock('../src/renderer/src/workspace-wall.css', () => ({}))
vi.mock('../src/renderer/src/console/console-owner-room.css', () => ({}))

const { consoleMachineAction, liveOrderOf } = await import('../src/renderer/src/console/ConsoleOwnerRoom')
const { RoomShareSheet } = await import('../src/renderer/src/room-chat/RoomShareSheet')

/**
 * UNDER A SANDBOX'S NAME ON THE CONSOLE, THE DESKTOP'S ROW (owner 2026-12-05):
 * its room's avatars and SHARE, never the bare Remove it carried before; Remove
 * is in the Share sheet's foot. Nothing on a machine that is no sandbox, and
 * nothing on another account's.
 */

const room = (over: Partial<RoomView> = {}): RoomView => ({
  id: 'r'.repeat(22),
  deviceId: 'sbx-1',
  account: 'drej',
  workspace: 'main',
  owner: 'drej',
  members: [
    { username: 'drej', role: 'owner' },
    { username: 'mira', role: 'member' }
  ],
  state: 'open',
  createdAt: 1,
  endsAt: 2,
  lastMessageAt: 0,
  ...over
})

const order = (over: Partial<SandboxOrder> = {}): SandboxOrder => ({ id: 'o1', deviceId: 'sbx-1', state: 'ready', name: 'Sandbox 1', ...over }) as SandboxOrder

const draw = (node: React.ReactNode): string => renderToStaticMarkup(<>{node}</>)

describe('consoleMachineAction', () => {
  const at = (over: Partial<Parameters<typeof consoleMachineAction>[1]> = {}): Parameters<typeof consoleMachineAction>[1] => ({ rooms: [], username: 'drej', orders: [], onShare: () => undefined, ...over })

  it('an own cloud sandbox with no room: SHARE, and no Remove', () => {
    const html = draw(consoleMachineAction({ id: 'sbx-1', sandboxCloud: 'cookrew-cloud' }, at({ orders: [order()] })))
    expect(html).toContain('SHARE')
    expect(html).toContain('Share this sandbox')
    expect(html).not.toContain('Remove')
    expect(html).not.toContain('cr-sandbox-remove')
  })

  it('an own sandbox with its room: the members’ avatars and SHARE', () => {
    const html = draw(consoleMachineAction({ id: 'sbx-1', sandboxOn: 'mac-1' }, at({ rooms: [room()] })))
    expect(html).toContain('data-room-role="owner"')
    expect(html).toContain('@mira')
    expect(html).toContain('Share this room')
  })

  it('a machine with a live order is a sandbox even were its view not to say so', () => {
    expect(draw(consoleMachineAction({ id: 'sbx-1' }, at({ orders: [order()] })))).toContain('SHARE')
    expect(draw(consoleMachineAction({ id: 'sbx-1' }, at({ orders: [order({ state: 'ended' })] })))).toBe('')
  })

  it('nothing on a machine that is no sandbox', () => {
    expect(draw(consoleMachineAction({ id: 'mac-1' }, at()))).toBe('')
  })

  it('nothing on another account’s room, whatever the list carries', () => {
    const theirs = room({ account: 'ada', owner: 'ada', members: [{ username: 'ada', role: 'owner' }, { username: 'drej', role: 'member' }] })
    expect(draw(consoleMachineAction({ id: 'sbx-1', sandboxCloud: 'cookrew-cloud' }, at({ rooms: [theirs], orders: [order()] })))).toBe('')
  })

  it('SHARE names the machine pressed', () => {
    const onShare = vi.fn()
    const node = consoleMachineAction({ id: 'sbx-1', sandboxCloud: 'cookrew-cloud' }, at({ onShare })) as React.ReactElement<{ onShare: () => void }>
    node.props.onShare()
    expect(onShare).toHaveBeenCalledWith('sbx-1')
  })
})

describe('liveOrderOf', () => {
  it('skips ended and failed orders', () => {
    expect(liveOrderOf([order({ state: 'failed' }), order({ id: 'o2', state: 'ending' })], 'sbx-1')?.id).toBe('o2')
    expect(liveOrderOf([order({ state: 'ended' })], 'sbx-1')).toBeUndefined()
  })
})

describe('RoomShareSheet · foot', () => {
  it('draws what it is handed before Close (the console’s Remove); the desktop hands nothing', () => {
    const api = {}
    const withFoot = renderToStaticMarkup(<RoomShareSheet api={api} deviceId="sbx-1" onClose={() => undefined} foot={<button type="button">Remove</button>} />)
    expect(withFoot).toMatch(/Remove<\/button><button[^>]*>Close/)
    const without = renderToStaticMarkup(<RoomShareSheet api={api} deviceId="sbx-1" onClose={() => undefined} />)
    expect(without).not.toContain('Remove')
  })
})
