// 12-18: WindowServer hung, macOS started a new login, and the herdr server
// kept every agent in the dead one for forty minutes. Cookrew now starts a
// server in this login itself, once no agent is mid-turn, or at once when asked.
import { describe, expect, it } from 'vitest'
import { createStaleRecovery, RESTART_GRACE_MS, type StaleRecoveryDeps } from '../src/main/herdr-stale-recovery'
import type { TerminalSession } from '../src/main/terminal-session'

const LOGIN = 10_000
const OLD: TerminalSession = { stale: true, serverPid: 42, serverStartedAt: 1_000, loginAt: LOGIN }

function world(o: { session?: TerminalSession; working?: number | null; appStartedAt?: number } = {}) {
  const calls: string[] = []
  const state = { session: o.session ?? OLD, working: o.working === undefined ? 0 : o.working, at: 20_000 }
  const deps: StaleRecoveryDeps = {
    read: async () => state.session,
    appStartedAt: o.appStartedAt ?? LOGIN + 5,
    working: async () => state.working,
    stop: () => void calls.push('stop'),
    forget: () => void calls.push('forget'),
    now: () => state.at
  }
  return { recovery: createStaleRecovery(deps), calls, state }
}

describe('terminals from an earlier login, recovered', () => {
  it('nothing stale: nothing done', async () => {
    const w = world({ session: { ...OLD, stale: false } })
    expect(await w.recovery.check()).toMatchObject({ recovery: 'none' })
    expect(w.calls).toEqual([])
  })

  it('no agent mid-turn: the old server is stopped for the supervisor to start again, once', async () => {
    const w = world()
    expect(await w.recovery.check()).toMatchObject({ recovery: 'restarting', busy: 0 })
    expect(await w.recovery.check()).toMatchObject({ recovery: 'restarting' })
    expect(w.calls).toEqual(['stop', 'forget'])
  })

  it('agents mid-turn, or none known: it waits; RESTART NOW does not', async () => {
    const w = world({ working: 2 })
    expect(await w.recovery.check()).toMatchObject({ recovery: 'waiting', busy: 2 })
    w.state.working = null
    expect(await w.recovery.check()).toMatchObject({ recovery: 'waiting', busy: null })
    expect(w.calls).toEqual([])
    expect(await w.recovery.restartNow()).toMatchObject({ recovery: 'restarting' })
    expect(w.calls).toEqual(['stop', 'forget'])
  })

  it('a Cookrew from the earlier login too would start the server there: it only says so', async () => {
    const w = world({ appStartedAt: LOGIN - 1 })
    expect(await w.recovery.restartNow()).toMatchObject({ recovery: 'app-old' })
    expect(w.calls).toEqual([])
  })

  it('still the same old server after the grace: tried again', async () => {
    const w = world()
    await w.recovery.check()
    w.state.at += RESTART_GRACE_MS + 1
    await w.recovery.check()
    expect(w.calls).toEqual(['stop', 'forget', 'stop', 'forget'])
  })

  it('two reads at once stop the server once', async () => {
    const w = world()
    await Promise.all([w.recovery.check(), w.recovery.check(), w.recovery.restartNow()])
    expect(w.calls).toEqual(['stop', 'forget'])
  })
})
