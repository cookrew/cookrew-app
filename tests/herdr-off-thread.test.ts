// What the herdr backend does beside the main thread: a sleeping agent's pane
// closed without waiting, the idle sweep's one listing, the supervisor's check.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HerdrHostMultiplexer, type AsyncCliRunner } from '../src/main/herdr-host-multiplexer'
import type { CommandRunner } from '../src/main/multiplexer'

const LIST = JSON.stringify({
  id: 'cli:pane:list',
  result: {
    type: 'pane_list',
    panes: [
      { pane_id: 'w1:p1', label: 'cookrew_a', focused: true },
      { pane_id: 'w1:p2', label: 'cookrew_b' },
      { pane_id: 'w1:p3', label: null, focused: true }
    ]
  }
})

function world(asyncRunner: AsyncCliRunner, serverUp = () => true) {
  const sync: string[] = []
  const runner: CommandRunner = {
    run: (_file, args) => (sync.push(args.join(' ')), LIST),
    runQuiet: (_file, args) => void sync.push(args.join(' ')),
    probe: (_file, args) => (sync.push(`probe ${args.join(' ')}`), args[0] === '--version' || serverUp())
  }
  return { sync, mux: new HerdrHostMultiplexer({ session: 't', configPath: '/c', runner, asyncRunner }) }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

afterEach(() => vi.useRealTimers())

describe('closing a pane without waiting for its end', () => {
  it('starts no blocking close, and offers the pane to nobody from the call on', async () => {
    const asked: string[] = []
    let ended: (out: string) => void = () => undefined
    const { mux, sync } = world((args) => {
      asked.push(args.join(' '))
      return args[1] === 'close' ? new Promise((resolve) => (ended = resolve)) : Promise.resolve(LIST)
    })
    await mux.listSessionsAsync() // the cached inventory holds both
    mux.closeSessionSoon('cookrew_a')
    expect(asked.at(-1)).toBe('pane close w1:p1')
    expect(sync.some((line) => line.startsWith('pane close'))).toBe(false)

    // herdr still lists it; an agent woken now must not be attached to it.
    expect(mux.sessionExists('cookrew_a')).toBe(false)
    expect(mux.sessionExistsCached('cookrew_a')).toBe(false)
    expect(mux.listSessions()).toEqual(['cookrew_b'])
    expect(await mux.listSessionsAsync()).toEqual(['cookrew_b'])
    // Whoever must know it is DEAD still hears that it is not.
    expect((await mux.liveSessions()).has('cookrew_a')).toBe(true)
    expect(mux.sessionPresence('cookrew_a')).toBe(true)

    ended('{}')
    await flush()
    expect(mux.sessionExistsCached('cookrew_a')).toBe(false)
  })

  it('asks once more when herdr fails, then shows the pane again, for it is still there', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let closes = 0
    const { mux } = world(async (args) => {
      if (args[1] !== 'close') return LIST
      closes += 1
      throw new Error('busy')
    })
    mux.closeSessionSoon('cookrew_a')
    await flush()
    expect(closes).toBe(2)
    expect(said).toHaveBeenCalledOnce()
    expect(mux.sessionExists('cookrew_a')).toBe(true)
    said.mockRestore()
  })

  it('closes nothing for a name no pane wears', () => {
    const asked: string[] = []
    world(async (args) => (asked.push(args.join(' ')), LIST)).mux.closeSessionSoon('cookrew_x')
    expect(asked).toEqual([])
  })
})

describe('the idle sweep’s listing', () => {
  it('reads sessions and focus from one listing, with no blocking child', async () => {
    let listings = 0
    const { mux, sync } = world(async () => ((listings += 1), LIST))
    expect(await mux.sessionsInViewAsync()).toEqual({ sessions: ['cookrew_a', 'cookrew_b'], focused: ['cookrew_a'] })
    expect(listings).toBe(1)
    expect(sync).toEqual([])
  })
})

describe('the supervisor', () => {
  it('asks a healthy server off the main thread only', async () => {
    vi.useFakeTimers()
    const { mux, sync } = world(async () => LIST)
    const died = vi.fn()
    const timer = mux.startSupervisor(1_000, died)
    await vi.advanceTimersByTimeAsync(3_500)
    clearInterval(timer)
    expect(died).not.toHaveBeenCalled()
    expect(sync).toEqual([])
  })

  it('does not take one failed read for a death, and does take two', async () => {
    vi.useFakeTimers()
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let up = true
    const { mux } = world(async () => Promise.reject(new Error('timed out')), () => up)
    // The restart itself is not this test's: the server is back by the time it is asked for.
    const died = vi.fn(() => void (up = true))
    const timer = mux.startSupervisor(1_000, died)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(died).not.toHaveBeenCalled()
    up = false
    await vi.advanceTimersByTimeAsync(1_000)
    clearInterval(timer)
    expect(died).toHaveBeenCalledOnce()
    said.mockRestore()
  })
})
