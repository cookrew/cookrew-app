// THE ACCOUNT'S COMPUTERS CONNECT BY THEMSELVES (auto-connect.ts, L548): online, allowed, not yet connected and
// not stopped by hand → the same connect as "Use its Magpie"; offline is left alone until it is back; a
// computer whose six words wait is not dialled; a manual stop is remembered.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_RETRY_MS,
  createAutoConnect,
  DECLINED_FILE,
  DECLINED_NOTE,
  desktopsUnreadWords,
  fileDeclined,
  memoryDeclined,
  WORDS_NOTE,
  type AutoConnectDeps,
  type AutoDesktop
} from '../src/main/magpie-remote/auto-connect'
import { afterPeerAnswer } from '../src/main/magpie-remote/blocked'
import { NO_MAGPIE_HERE, type ConnectAnswer } from '../src/main/magpie-remote/remotes'

const SELF = 'deviceA0000000000000000000000001'
const B = 'deviceB0000000000000000000000002'
const C = 'deviceC0000000000000000000000003'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magpie-auto-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function harness(over: Partial<AutoConnectDeps> = {}, rows: AutoDesktop[] = [{ id: B, name: 'Solis', online: true }]) {
  const state = { rows, on: true, magpie: true, held: new Set<string>(), allowed: new Set<string>([B, C]), at: 0, asked: [] as string[], answer: { ok: true, providerId: 'solis' } as ConnectAnswer }
  const auto = createAutoConnect({
    switchedOn: () => state.on,
    magpieHere: () => state.magpie,
    selfId: () => SELF,
    desktops: async () => state.rows,
    held: (peer) => state.held.has(peer),
    allowed: (peer) => state.allowed.has(peer),
    declined: memoryDeclined(),
    connect: async (peer) => {
      state.asked.push(peer)
      if (state.answer.ok) state.held.add(peer)
      return state.answer
    },
    now: () => state.at,
    log: () => undefined,
    ...over
  })
  return { auto, state }
}

describe('connecting the account’s computers by themselves', () => {
  it('connects an online computer that is not connected yet, once', async () => {
    const { auto, state } = harness()
    await auto.nudge('start')
    await auto.nudge('poll')
    expect(state.asked).toEqual([B])
  })

  it('leaves alone this computer, an offline one, a sandbox and one already connected', async () => {
    const { auto, state } = harness({}, [
      { id: SELF, name: 'Here', online: true },
      { id: B, name: 'Solis', online: false },
      { id: C, name: 'Box', online: true, sandbox: true },
      { id: 'deviceD0000000000000000000000004', name: 'Held', online: true }
    ])
    state.held.add('deviceD0000000000000000000000004')
    state.allowed.add('deviceD0000000000000000000000004')
    await auto.nudge('start')
    expect(state.asked).toEqual([])
  })

  it('connects nothing while Magpie remote is off, and connects once it is on', async () => {
    const { auto, state } = harness()
    state.on = false
    await auto.nudge('start')
    expect(state.asked).toEqual([])
    state.on = true
    await auto.nudge('switched on')
    expect(state.asked).toEqual([B])
  })

  it('asks nothing while this computer has no Magpie, says so, and connects on the first pass after it is installed', async () => {
    const { auto, state } = harness()
    state.magpie = false
    for (let minute = 0; minute < 60; minute++) {
      state.at = minute * 60_000
      await auto.nudge('poll')
    }
    expect(state.asked).toEqual([])
    expect(auto.note(B)).toBe(NO_MAGPIE_HERE)
    state.magpie = true
    await auto.nudge('poll')
    expect(state.asked).toEqual([B])
    expect(auto.note(B)).toBeNull()
  })

  it('never dials a computer whose words wait; says so, and connects it once they are compared', async () => {
    const { auto, state } = harness()
    state.allowed.delete(B)
    await auto.nudge('start')
    expect(state.asked).toEqual([])
    expect(auto.note(B)).toBe(WORDS_NOTE)
    state.allowed.add(B)
    await auto.nudge('words compared')
    expect(state.asked).toEqual([B])
    expect(auto.note(B)).toBeNull()
  })

  it('never connects a computer stopped by hand, and says why', async () => {
    const declined = memoryDeclined()
    declined.add(B)
    const { auto, state } = harness({ declined })
    await auto.nudge('start')
    expect(state.asked).toEqual([])
    expect(auto.note(B)).toBe(DECLINED_NOTE)
  })

  it('waits after a refusal instead of asking every minute, and asks at once when the computer comes back online', async () => {
    const { auto, state } = harness()
    state.answer = { ok: false, why: 'Magpie is not installed on that computer.' }
    await auto.nudge('start')
    await auto.nudge('poll')
    expect(state.asked).toEqual([B])
    expect(auto.note(B)).toBe('Magpie is not installed on that computer.')
    state.at = AUTO_RETRY_MS + 1
    await auto.nudge('poll')
    expect(state.asked).toEqual([B, B])
    // Offline, then back: no waiting left over.
    state.rows = [{ id: B, name: 'Solis', online: false }]
    await auto.nudge('poll')
    state.rows = [{ id: B, name: 'Solis', online: true }]
    await auto.nudge('poll')
    expect(state.asked).toEqual([B, B, B])
  })

  it('runs one pass at a time, and one more when asked during it', async () => {
    let release: () => void = () => undefined
    let reads = 0
    const { auto } = harness({
      desktops: async () => {
        reads += 1
        if (reads === 1) await new Promise<void>((resolve) => (release = resolve))
        return []
      }
    })
    const first = auto.nudge('start')
    const second = auto.nudge('poll')
    const third = auto.nudge('switched on')
    release()
    await Promise.all([first, second, third])
    expect(reads).toBe(2)
  })

  it('says nothing and connects nothing when the account’s desktops cannot be read', async () => {
    const { auto, state } = harness({ desktops: async () => Promise.reject(new Error('offline')) })
    await auto.nudge('start')
    expect(state.asked).toEqual([])
  })
})

describe('the computers stopped by hand, on disk', () => {
  it('keeps them across launches and lifts one on a press', () => {
    const file = path.join(dir, DECLINED_FILE)
    fileDeclined(file).add(B)
    expect(fileDeclined(file).has(B)).toBe(true)
    expect(fileDeclined(file).has(C)).toBe(false)
    fileDeclined(file).remove(B)
    expect(fileDeclined(file).has(B)).toBe(false)
  })

  it('reads a damaged file as every one stopped, and leaves it for the owner', () => {
    const file = path.join(dir, DECLINED_FILE)
    writeFileSync(file, '{"peers":[1]}')
    expect(fileDeclined(file).has(B)).toBe(true)
    fileDeclined(file).remove(B)
    expect(fileDeclined(file).has(C)).toBe(true)
  })
})

describe('the six words compared', () => {
  it('asks for a pass after Same, never after Later or Not the same', async () => {
    const asked: string[] = []
    const compared = async (id: string) => void asked.push(id)
    afterPeerAnswer(B, 'same', true, async () => undefined, compared)
    afterPeerAnswer(C, 'later', true, async () => undefined, compared)
    afterPeerAnswer(C, 'not-same', true, async () => undefined, compared)
    afterPeerAnswer(C, 'same', false, async () => undefined, compared)
    expect(asked).toEqual([B])
  })
})

describe('the Your computers list through createMagpieRemote', () => {
  const make = async (desktops: () => Promise<AutoDesktop[] | null>, forwardPort = 0) => {
    const { createMagpieRemote } = await import('../src/main/magpie-remote/setup')
    return createMagpieRemote({
      base: dir,
      switches: () => ({ magpie: true, magpieRemote: true }),
      shareKeys: () => null,
      gatewayPort: () => null,
      openStream: async () => {
        throw new Error('none')
      },
      desktops: async () => (await desktops())?.map((d) => ({ ...d, os: null, arch: null })) ?? null,
      selfId: () => SELF,
      allowed: () => true,
      sealer: null,
      magpieBin: () => null,
      env: () => ({ home: dir, env: {} }),
      log: () => undefined,
      seatGate: async () => true,
      callerIsMagpie: async () => true,
      forwardPort,
      portRetryMs: 20
    })
  }

  // 2026-12-26: the Cookrew being replaced still held the port when the new one started. Tried once,
  // it stayed shut, and no other computer's Magpie could be reached until the next launch.
  it('takes the forwarder’s port once the program holding it lets go', async () => {
    const holder = http.createServer()
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', r))
    const { port } = holder.address() as AddressInfo
    const remote = await make(async () => [], port)
    await remote.start()
    expect(remote.port()).toBeNull()
    await new Promise((r) => holder.close(r))
    await vi.waitFor(() => expect(remote.port()).toBe(port), { timeout: 3000 })
    await remote.stop()
  })

  it('says why the account’s computers could not be read, never that there are none', async () => {
    const remote = await make(async () => {
      throw new Error(desktopsUnreadWords('session-expired'))
    })
    const list = await remote.list()
    expect(list.desktopsKnown).toBe(false)
    expect(list.desktopsWhy).toBe('Your sign-in here has expired. Sign in again to see your other computers.')
    expect(list.desktops).toEqual([])
  })

  it('remembers Stop using: no pass connects it again, and Use its Magpie lifts that', async () => {
    const remote = await make(async () => [{ id: B, name: 'Solis', online: true }])
    await remote.disconnect(B)
    await remote.autoConnect('poll')
    expect((await remote.list()).desktops[0].note).toBe(DECLINED_NOTE)
    // Pressed again: no longer stopped; there is no Magpie in the test, and that is what the row says.
    await remote.connect(B, 'Solis')
    await remote.autoConnect('poll')
    const note = (await remote.list()).desktops[0].note
    expect(note).toBe(NO_MAGPIE_HERE)
    await remote.stop()
  })
})
