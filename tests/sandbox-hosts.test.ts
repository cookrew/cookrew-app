import { describe, expect, it } from 'vitest'
import { deviceCaption } from '../src/renderer/src/zoom/machine-view'
import { composeFleet } from '../src/renderer/src/zoom/fleet-compose'
import { sandboxHostOf, type AccountMachine } from '../src/shared/zoom-fleet'
import { parseBootFile, parseBootState, parseSandboxRows } from '../src/shared/sandbox'

/**
 * THE DEVICES VIEW'S SANDBOXES: a sandbox device's caption, "Sandbox on
 * <host>", and the boot files and host lists a sandbox is read from.
 */

const machine = (over: Partial<AccountMachine>): AccountMachine => ({ id: 'm', name: 'M', online: true, lastSeenAt: null, appVersion: null, profile: null, workspaces: [], current: false, ...over })

const ROW = { sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready' as const, deviceId: 'd1', error: null }

describe('a sandbox device’s caption', () => {
  it('says whose it is, then what it holds or whether it is up', () => {
    expect(deviceCaption({ workspaces: 1, agents: 2, online: true, sandboxOn: 'Solis-Core' }, true)).toBe('Sandbox on Solis-Core · 1 workspace · 2 agents')
    expect(deviceCaption({ workspaces: 0, agents: null, online: false, os: 'linux', sandboxOn: 'Solis-Core' }, false)).toBe('Sandbox on Solis-Core · offline')
    expect(deviceCaption({ workspaces: 0, agents: null, online: true, os: 'linux' }, false)).toBe('Linux · online')
  })

  it('names the host from the account’s own list', () => {
    const rows = [machine({ id: 'HOST', name: 'Solis-Core' }), machine({ id: 'sb', name: 'Sandbox 1', sandbox: { by: 'host', at: 1 } }), machine({ id: 'lost', name: 'S2', sandbox: { by: 'gone', at: 1 } })]
    expect(sandboxHostOf(rows[1], rows)).toBe('Solis-Core')
    expect(sandboxHostOf(rows[2], rows)).toBe('another computer')
    expect(sandboxHostOf(rows[0], rows)).toBeNull()
    const fleet = composeFleet({ snapshot: null, link: 'none', list: null, name: null, account: { ok: true, machines: rows }, remote: {} })
    expect(fleet.map((m) => m.sandboxOn ?? null)).toEqual([null, null, 'Solis-Core', 'another computer'])
  })
})

describe('the boot files and the host’s list, read', () => {
  it('a boot file needs its name, host and an absolute folder', () => {
    const whole = { name: 'S', host: { deviceId: 'h', name: 'H' }, workspace: { name: 'S', dir: '/home/user/work/main' }, agent: { preset: 'Claude Code', name: 'Claude', firstTask: '' } }
    expect(parseBootFile(whole)).toEqual({ name: 'S', host: { deviceId: 'h', name: 'H' }, workspace: { name: 'S', dir: '/home/user/work/main' }, agent: { preset: 'Claude Code', name: 'Claude' } })
    expect(parseBootFile({ ...whole, workspace: { name: 'S', dir: 'work' } })).toBeNull()
    expect(parseBootFile({ ...whole, host: {} })).toBeNull()
  })

  it('a state file needs a known step and a time', () => {
    expect(parseBootState({ step: 'agent', at: 3, cardId: 'c' })).toEqual({ step: 'agent', at: 3, cardId: 'c' })
    expect(parseBootState({ step: 'dancing', at: 3 })).toBeNull()
  })

  it('a host’s list keeps the rows it can read', () => {
    expect(parseSandboxRows({ ok: true, sandboxes: [ROW, { name: 'no id' }, { sandboxId: 'x', step: 'odd' }] })).toEqual([ROW, { sandboxId: 'x', name: 'x', startedAt: null, endAt: null, step: null, deviceId: null, error: null }])
    expect(parseSandboxRows({ error: 'x' })).toBeNull()
  })
})
