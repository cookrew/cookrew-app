import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DevicesCanvas, framePresses, type CanvasMachine } from '../src/renderer/src/zoom/DevicesCanvas'
import { SHARED_WORDS, sharedCanvasMachine, sharedMachineView, type SharedSandbox } from '../src/renderer/src/zoom/shared-sandbox'
import type { MachineView } from '../src/renderer/src/zoom/zoom-model'
import { consoleSharedMachines, ownerActsOn, sharedOfRooms } from '../src/renderer/src/console/console-shared-rooms'
import { SharedSandboxFrames } from '../src/renderer/src/room-chat/SharedSandboxFrames'
import { sharedOfRows } from '../src/renderer/src/room-chat/use-devices-rooms'
import type { RoomView } from '../src/shared/rooms'
import type { RoomRow } from '../src/shared/room-chat'

/**
 * ANOTHER ACCOUNT'S SANDBOX, SHARED WITH THIS ONE (guest @pseudoyu in
 * @anvztor's Room, 2026-12-04): drawn as every machine is, a laptop frame with
 * its workspace and its agents, named as the owner's and shared with you, on
 * the console and the desktop. It is never this account's machine: no Remove,
 * no rename, no launch settings, no end, and no copy that calls it yours.
 */

const SANDBOX = '0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601'
const OWN = '1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516'

const room = (over: Partial<RoomView> = {}): RoomView => ({
  id: 'rm-1',
  deviceId: SANDBOX,
  account: 'anvztor',
  workspace: 'main',
  owner: 'anvztor',
  members: [{ username: 'anvztor', role: 'owner' }, { username: 'pseudoyu', role: 'member' }],
  state: 'open',
  createdAt: 1,
  endsAt: 2e12,
  lastMessageAt: 0,
  ...over
})

const shared: SharedSandbox = { deviceId: SANDBOX, account: 'anvztor', workspace: 'main', state: 'open' }

const ownView = (id: string, name: string): MachineView => ({
  id, name, local: false, online: true, detail: 'live', os: 'linux', workspaces: [], agents: 1, waiting: 0,
  marks: [{ id: `${id}-w`, name: 'W', presets: ['claude'], waiting: false, waitingCount: 0, browsers: 0, notes: 0, deck: [] }]
})
const own = (id: string, name: string): CanvasMachine => ({ view: ownView(id, name), say: null, caption: '1 workspace', standing: 'live', openable: true })
const removeButton = (): React.ReactNode => <button type="button" className="cr-sandbox-remove">Remove</button>

/** Every word a person reads on a shared frame: none of it may say the sandbox is theirs. */
const NOT_YOURS = /\byour (machine|machines|sandbox)\b|Prove it’s you/i

describe('the words for a shared sandbox', () => {
  it('name the owner and say it is shared with you, never yours', () => {
    expect(SHARED_WORDS.name('anvztor')).toBe('@anvztor’s sandbox')
    expect(SHARED_WORDS.caption(null)).toBe('Shared with you')
    expect(SHARED_WORDS.caption(2)).toBe('Shared with you · 2 agents')
    for (const said of [SHARED_WORDS.name('anvztor'), SHARED_WORDS.caption(1), SHARED_WORDS.unseen, SHARED_WORDS.selected('anvztor', 'main')]) {
      expect(said).not.toMatch(NOT_YOURS)
    }
  })
})

describe('sharedMachineView', () => {
  it('draws the room’s workspace with its agents, when this surface can read them', () => {
    const view = sharedMachineView(shared, [
      { id: 'a1', name: 'Reviewer', status: 'working' },
      { id: 'a2', name: 'Writer', status: 'waiting' }
    ])
    expect(view.id).toBe(SANDBOX)
    expect(view.name).toBe('@anvztor’s sandbox')
    expect(view.local).toBe(false)
    expect(view.marks).toHaveLength(1)
    expect(view.marks[0].name).toBe('main')
    expect(view.marks[0].agents?.map((a) => a.name)).toEqual(['Reviewer', 'Writer'])
    expect(view.marks[0].waitingCount).toBe(1)
    expect(view.marks[0].unseen).toBeUndefined()
    expect(view.agents).toBe(2)
  })

  it('says where its agents are when this surface cannot read them, not “no agents”', () => {
    const view = sharedMachineView(shared, null)
    expect(view.marks[0].agents).toBeUndefined()
    expect(view.marks[0].unseen).toBe(SHARED_WORDS.unseen)
    expect(view.agents).toBeNull()
    const html = renderToStaticMarkup(<DevicesCanvas machines={[sharedCanvasMachine(shared, null)]} onEnter={() => undefined} />)
    expect(html).toContain(SHARED_WORDS.unseen)
    expect(html).not.toContain('no agents')
  })
})

describe('a shared frame on the devices canvas', () => {
  it('is a laptop frame like the account’s own, named as the owner’s, marked shared', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[own(OWN, 'Studio'), sharedCanvasMachine(shared, null)]} onEnter={() => undefined} />)
    expect(html.match(/class="zv-machine zv-other/g)).toHaveLength(2)
    expect(html).toMatch(/class="dc-machine" data-standing="shared" data-shared="true"/)
    expect(html).toContain('aria-label="Open @anvztor’s sandbox"')
    expect(html).toContain('Shared with you')
    expect(html).toContain('<span>main</span>')
  })

  it('never carries an owner’s action, whatever the caller hands it', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[own(OWN, 'Studio'), sharedCanvasMachine(shared, null)]} actionOf={removeButton} onEnter={() => undefined} />)
    // The account's own machine keeps its action; the shared one has none.
    expect(html.match(/>Remove</g)).toHaveLength(1)
    const sharedFrame = html.slice(html.indexOf('data-shared="true"'))
    expect(sharedFrame).not.toMatch(/Remove|Rename|Launch settings|End sandbox/)
    expect(sharedFrame).not.toMatch(NOT_YOURS)
  })

  it('goes to the shared sandbox’s own place, never into it as the account’s machine', () => {
    const entered: string[] = []
    const opened: string[] = []
    const press = { onEnter: (id: string) => void entered.push(id), onShared: (id: string) => void opened.push(id), openingId: null }
    const one = framePresses(sharedCanvasMachine(shared, null), press)
    one.open()
    one.workspace('main')
    expect(entered).toEqual([])
    expect(opened).toEqual([SANDBOX, SANDBOX])
    // The account's own machine still goes in as before.
    framePresses(own(OWN, 'Studio'), press).workspace(`${OWN}-w`)
    expect(entered).toEqual([OWN])
  })

  it('is not the machine the bar goes into: with only a shared one lit, the bar stays put', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[sharedCanvasMachine(shared, null)]} onEnter={() => undefined} />)
    expect(html).toMatch(/aria-label="workspaces" disabled=""/)
  })

  it('the selected one says so', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[sharedCanvasMachine(shared, null, true)]} onEnter={() => undefined} />)
    expect(html).toMatch(/data-shared="true" data-selected="true"/)
  })
})

describe('the console reads its shared sandboxes from the account’s rooms', () => {
  it('another account’s open room is a shared sandbox; this account’s own and ended ones are not', () => {
    const rooms = [room(), room({ id: 'rm-2', deviceId: OWN, account: 'pseudoyu', owner: 'pseudoyu' }), room({ id: 'rm-3', deviceId: '22222222-2222-4222-8222-222222222222', state: 'ended' })]
    expect(sharedOfRooms(rooms, 'pseudoyu')).toEqual([shared])
    // Names compare in any case.
    expect(sharedOfRooms(rooms, 'PseudoYu')).toEqual([shared])
  })

  it('draws each as a shared frame, the selected one marked, none already drawn as the account’s own', () => {
    const drawn = consoleSharedMachines([room()], 'pseudoyu', [], SANDBOX)
    expect(drawn).toHaveLength(1)
    expect(drawn[0].shared).toBe(true)
    expect(drawn[0].selected).toBe(true)
    expect(drawn[0].view.name).toBe('@anvztor’s sandbox')
    expect(drawn[0].say).toBeNull()
    expect(`${drawn[0].caption} ${drawn[0].view.marks[0].unseen}`).not.toMatch(NOT_YOURS)
    expect(consoleSharedMachines([room()], 'pseudoyu', [SANDBOX], null)).toEqual([])
  })

  it('an owner’s act (Remove, End) is never offered on a machine that is another account’s room', () => {
    expect(ownerActsOn(SANDBOX, [room()], 'pseudoyu')).toBe(false)
    expect(ownerActsOn(OWN, [room()], 'pseudoyu')).toBe(true)
    // The owner's own sandbox, its room this account's: its actions stand.
    expect(ownerActsOn(SANDBOX, [room()], 'anvztor')).toBe(true)
  })
})

describe('the desktop draws a member’s rooms as frames, not a line', () => {
  const row = (over: Partial<RoomRow> = {}): RoomRow => ({
    deviceId: SANDBOX, roomId: 'rm-1', owner: 'anvztor', workspace: 'main', state: 'open', role: 'member',
    members: [{ username: 'anvztor', role: 'owner' }, { username: 'pseudoyu', role: 'member' }],
    ...over
  })

  it('a member’s open rooms are its shared sandboxes; its own are not', () => {
    expect(sharedOfRows([row(), row({ deviceId: OWN, role: 'owner', owner: 'pseudoyu' }), row({ deviceId: 'x', state: 'ended' })])).toEqual([shared])
  })

  it('each a laptop frame with its workspace and agents, named as the owner’s, with no action of an owner', () => {
    const html = renderToStaticMarkup(
      <SharedSandboxFrames
        sandboxes={[{ sandbox: shared, agents: [{ id: 'a1', name: 'Reviewer', status: 'working' }] }]}
        places={[{ x: 400, y: 0 }]}
        frame={{ w: 320, h: 220 }}
        agentK={1}
        onOpen={() => undefined}
      />
    )
    expect(html).toContain('class="zv-machine zv-other')
    expect(html).toContain('data-shared="true"')
    expect(html).toContain('@anvztor’s sandbox')
    expect(html).toContain('Shared with you · 1 agent')
    expect(html).toContain('aria-label="Reviewer, working, in main"')
    expect(html).not.toMatch(/Remove|Rename|Launch settings|SHARE|End sandbox/)
    expect(html).not.toMatch(NOT_YOURS)
  })

  it('the stop draws them on the canvas and no longer as a one-line shelf', () => {
    const zoom = readFileSync(path.join(__dirname, '..', 'src/renderer/src/zoom/ZoomView.tsx'), 'utf8')
    expect(zoom).toContain('<SharedSandboxFrames')
    const rooms = readFileSync(path.join(__dirname, '..', 'src/renderer/src/room-chat/use-devices-rooms.tsx'), 'utf8')
    expect(rooms).not.toContain('MemberRoomsShelf')
  })
})
