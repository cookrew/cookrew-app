import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoomHost, type RoomHostDeps } from '../src/main/room/room-host'
import { BOOT_FILE, BOOT_STATE } from '../src/shared/sandbox'
import { writeRoomTarget } from '../src/main/room/room-target'

/**
 * THE ROOM EXISTS ON A SANDBOX DEVICE ONLY (S6): where the template started
 * Cookrew with a boot directory. Its agent is the card the boot made, looked
 * up at each ask; `@agent` reaches it with who asked.
 */

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'room-host-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const deps = (over: Partial<RoomHostDeps> = {}): RoomHostDeps => ({
  bootDir: dir,
  cookrewDir: path.join(dir, 'home'),
  account: () => ({ username: 'drej', deviceId: '11111111-2222-4333-8444-555555555555' }),
  guestsOf: async () => ['mira'],
  verifyGuest: async () => null,
  cardNamed: () => null,
  ask: async () => 'ok',
  cardStatus: () => 'idle',
  cardExists: () => true,
  ...over
})

const boot = (): void =>
  writeFileSync(path.join(dir, BOOT_FILE), JSON.stringify({ name: 'Lab', host: { deviceId: 'h1', name: 'Solis' }, workspace: { name: 'Lab', dir: path.join(dir, 'ws') }, agent: { preset: 'claude', name: 'Claude' } }))

// The room lives on a sandbox device, which is Linux (the template is Ubuntu): its host never runs on Windows.
describe.skipIf(process.platform === 'win32')('the room host', () => {
  it('is nothing without a boot directory or a boot file', () => {
    expect(createRoomHost(deps({ bootDir: undefined }))).toBeNull()
    expect(createRoomHost(deps({ bootDir: 'relative/dir' }))).toBeNull()
    expect(createRoomHost(deps())).toBeNull()
  })

  it('names the room and its agent from the boot, and asks the card the boot made', async () => {
    boot()
    const ask = vi.fn(async () => 'Hello from the agent.')
    const door = createRoomHost(deps({ ask }))
    expect(door).not.toBeNull()
    expect(await door?.service.info()).toEqual({ name: 'Lab', owner: 'drej', agent: { name: 'Claude', status: 'starting' }, members: [{ username: 'drej', role: 'owner' }, { username: 'mira', role: 'guest' }], workspace: 'Lab', state: 'open', present: [], workingFor: null, last: null, cardId: null, workAgents: [], collab: { on: false, hosted: 'not_hosted' } })
    // The device row is where the registry says the room has ended.
    const endedDoor = createRoomHost(deps({ ask, stateOf: async () => 'ended' }))
    expect((await endedDoor?.service.info())?.state).toBe('ended')
    writeFileSync(path.join(dir, BOOT_STATE), JSON.stringify({ step: 'ready', cardId: 'card-1', at: 1 }))
    // The room names its card once the boot made it: that card's CHAT is the room's (shared/room.ts · RoomInfo.cardId).
    expect((await door?.service.info())?.cardId).toBe('card-1')
    // Its card is the one agent a task may go to while no canvas names more (room-work.ts).
    expect((await door?.service.info())?.workAgents).toEqual([{ id: 'card-1', name: 'Claude', status: 'idle' }])
    // A member's @agent asks nothing (only the owner commands the agent); the owner's does.
    door?.service.post({ username: 'mira', role: 'guest' }, '@agent hi')
    await door?.service.agent.idle()
    expect(ask).not.toHaveBeenCalled()
    door?.service.post({ username: 'drej', role: 'owner' }, '@agent hi')
    await door?.service.agent.idle()
    // The room's lines alone, and the ids of the messages they are, with the dispatch.
    expect(ask).toHaveBeenCalledWith('card-1', 'drej: @agent hi', { username: 'drej', role: 'owner' }, { shared: false, said: [3] })
    expect(door?.service.messages(0).at(-1)).toMatchObject({ author: { role: 'agent' }, text: 'Hello from the agent.' })
  })

  // Found end to end 2026-11-29: a guest asked about the shared code, and the boot's card (in another folder) answered.
  it('talks to the newest shared workspace’s card once there is one, and back to the boot’s when that card is gone', async () => {
    boot()
    writeFileSync(path.join(dir, BOOT_STATE), JSON.stringify({ step: 'ready', cardId: 'card-1', at: 1 }))
    const live = new Set(['card-1', 'share-card'])
    const ask = vi.fn(async () => 'ok')
    const door = createRoomHost(deps({ ask, cardExists: (id) => live.has(id) }))
    writeRoomTarget(path.join(dir, 'home', 'room', 'target.json'), { cardId: 'share-card', dir: path.join(dir, 'shared') })
    door?.service.post({ username: 'drej', role: 'owner' }, '@agent one')
    await door?.service.agent.idle()
    expect(ask).toHaveBeenLastCalledWith('share-card', expect.any(String), expect.anything(), expect.anything())
    live.delete('share-card')
    door?.service.post({ username: 'drej', role: 'owner' }, '@agent two')
    await door?.service.agent.idle()
    expect(ask).toHaveBeenLastCalledWith('card-1', expect.any(String), expect.anything(), expect.anything())
  })

  it('finds the boot’s card by name only in the boot’s own workspace, and only when it is the one card of that name', async () => {
    boot()
    const cardNamed = vi.fn((name: string, workspaceId: string) => (name === 'Claude' && workspaceId === 'ws-boot' ? 'card-in-boot-ws' : null))
    const door = createRoomHost(deps({ cardNamed }))
    // No workspace written down yet: no name is looked up anywhere.
    expect((await door?.service.info())?.cardId).toBeNull()
    expect(cardNamed).not.toHaveBeenCalled()
    writeFileSync(path.join(dir, BOOT_STATE), JSON.stringify({ step: 'workspace', workspaceId: 'ws-boot', at: 1 }))
    expect((await door?.service.info())?.cardId).toBe('card-in-boot-ws')
    expect(cardNamed).toHaveBeenLastCalledWith('Claude', 'ws-boot')
    // The boot named its card: the id is the card, and no name is asked again.
    cardNamed.mockClear()
    writeFileSync(path.join(dir, BOOT_STATE), JSON.stringify({ step: 'ready', workspaceId: 'ws-boot', cardId: 'card-1', at: 2 }))
    expect((await door?.service.info())?.cardId).toBe('card-1')
    expect(cardNamed).not.toHaveBeenCalled()
  })

  it('says the room’s state as the registry said it, or why not: missing (a row with none) or unreachable', async () => {
    boot()
    expect(await createRoomHost(deps())?.service.stateKnown()).toEqual({ unknown: 'missing' })
    expect(await createRoomHost(deps({ stateOf: async () => null }))?.service.stateKnown()).toEqual({ unknown: 'missing' })
    const down = createRoomHost(deps({ stateOf: async () => { throw new Error('registry unreachable') } }))
    expect(await down?.service.stateKnown()).toEqual({ unknown: 'unreachable' })
    // The owner's own reading of an unknown state is open, as it always was (an older registry has no state).
    expect(await down?.service.state()).toBe('open')
    expect(await createRoomHost(deps({ stateOf: async () => 'open' }))?.service.stateKnown()).toEqual({ state: 'open' })
    expect(await createRoomHost(deps({ stateOf: async () => 'ended' }))?.service.stateKnown()).toEqual({ state: 'ended' })
  })

  it('keeps a definite state through a short outage (60 s), and then says unreachable', async () => {
    boot()
    vi.useFakeTimers()
    try {
      let up = true
      const door = createRoomHost(deps({ stateOf: async () => { if (!up) throw new Error('down'); return 'open' } }))
      expect(await door?.service.stateKnown()).toEqual({ state: 'open' })
      up = false
      vi.advanceTimersByTime(31_000)
      expect(await door?.service.stateKnown()).toEqual({ state: 'open' })
      vi.advanceTimersByTime(30_000)
      expect(await door?.service.stateKnown()).toEqual({ unknown: 'unreachable' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds a hanging registry state lookup and ignores its late answer', async () => {
    boot()
    vi.useFakeTimers()
    try {
      let complete: (value: 'open') => void = () => undefined
      const stateOf = vi.fn<NonNullable<RoomHostDeps['stateOf']>>()
        .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
        .mockResolvedValue('ended')
      const door = createRoomHost(deps({ stateOf }))!
      const answered = vi.fn()
      void door.service.stateKnown().then(answered)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(answered).toHaveBeenCalledWith({ unknown: 'unreachable' })
      expect(stateOf.mock.calls[0][1]?.aborted).toBe(true)
      complete('open')
      expect(await door.service.stateKnown()).toEqual({ state: 'ended' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not use a cached open state for a commit check that times out', async () => {
    boot()
    vi.useFakeTimers()
    try {
      const stateOf = vi.fn<NonNullable<RoomHostDeps['stateOf']>>()
        .mockResolvedValueOnce('open')
        .mockImplementation(() => new Promise(() => undefined))
      const door = createRoomHost(deps({ stateOf }))!
      expect(await door.service.stateKnown()).toEqual({ state: 'open' })
      const fresh = door.service.stateKnown({ refresh: true })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await fresh).toEqual({ unknown: 'unreachable' })
    } finally {
      vi.useRealTimers()
    }
  })


  it('a commit check shares a state read started after its body arrived, and never one started before', async () => {
    boot()
    let answer: 'open' | 'ended' = 'open'
    let release: () => void = () => undefined
    const stateOf = vi.fn<NonNullable<RoomHostDeps['stateOf']>>()
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve('open'))))
      .mockImplementation(async () => answer)
    const door = createRoomHost(deps({ stateOf }))!
    // Started before the body arrived: in flight, and says open.
    const early = door.service.stateKnown()
    const after = door.service.stateMark()
    answer = 'ended'
    const [a, b] = [door.service.stateKnown({ refresh: true, after }), door.service.stateKnown({ refresh: true, after })]
    release()
    await early
    expect(await a).toEqual({ state: 'ended' })
    expect(await b).toEqual({ state: 'ended' })
    // One read for the early caller, ONE shared by both commit checks.
    expect(stateOf).toHaveBeenCalledTimes(2)
  })

})
