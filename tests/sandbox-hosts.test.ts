import { describe, expect, it } from 'vitest'
import { createOn, destroyOn, readSandboxHosts, type SandboxApi } from '../src/renderer/src/routing/sandbox-hosts'
import { deviceCaption } from '../src/renderer/src/zoom/machine-view'
import { composeFleet } from '../src/renderer/src/zoom/fleet-compose'
import { sandboxHostOf, type AccountMachine } from '../src/shared/zoom-fleet'
import { parseBootFile, parseBootState, parseSandboxRows } from '../src/shared/sandbox'

/**
 * THE DEVICES VIEW'S SANDBOXES (renderer/routing/sandbox-hosts.ts): this
 * computer over IPC, the others through api/sandboxes; and a sandbox device's
 * caption, "Sandbox on <host>".
 */

const machine = (over: Partial<AccountMachine>): AccountMachine => ({ id: 'm', name: 'M', online: true, lastSeenAt: null, appVersion: null, profile: null, workspaces: [], current: false, ...over })

const ROW = { sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready' as const, deviceId: 'd1', error: null }

function api(over: Partial<SandboxApi> & { answers?: Record<string, { status: number; body: unknown }> } = {}) {
  const calls: string[] = []
  const fake: SandboxApi = {
    zoomFleetMachines: async () => ({
      ok: true,
      machines: [
        machine({ id: 'here', name: 'Solis-Core', current: true }),
        machine({ id: 'mac', name: 'MacBook' }),
        machine({ id: 'old', name: 'Old Mac' }),
        machine({ id: 'off', name: 'Off', online: false }),
        machine({ id: 'sb', name: 'Sandbox 1', sandbox: { by: 'here', at: 1 } })
      ]
    }),
    sandboxList: async () => ({ ok: true, value: [ROW] }),
    callMachine: async (id, method, route, body) => {
      calls.push(`${id} ${method} ${route}${body ? ` ${JSON.stringify(body)}` : ''}`)
      return over.answers?.[`${id} ${method} ${route}`] ?? { status: 404, body: { error: 'not a sandbox host' } }
    },
    ...over
  }
  return { fake, calls }
}

describe('readSandboxHosts', () => {
  it('shows this computer and every other machine that answers as a host, and asks no sandbox or offline machine', async () => {
    const { fake, calls } = api({ answers: { 'mac GET api/sandboxes': { status: 200, body: { ok: true, sandboxes: [{ ...ROW, sandboxId: 'isb-9' }] } } } })
    const hosts = await readSandboxHosts(fake, 'This computer')
    expect(hosts.map((h) => [h.machineId, h.name, h.local, h.rows.map((r) => r.sandboxId)])).toEqual([
      ['here', 'Solis-Core', true, ['isb-1']],
      ['mac', 'MacBook', false, ['isb-9']]
    ])
    expect(calls).toEqual(['mac GET api/sandboxes', 'old GET api/sandboxes'])
  })

  it('this computer is left out when it makes none; asking only the hosts found asks no one else', async () => {
    const { fake, calls } = api({ sandboxList: async () => null })
    expect(await readSandboxHosts(fake, 'x', new Set(['mac']))).toEqual([])
    expect(calls).toEqual(['mac GET api/sandboxes'])
  })

  it('a host whose E2B is down is shown with that', async () => {
    const { fake } = api({ sandboxList: async () => null, answers: { 'mac GET api/sandboxes': { status: 502, body: { ok: false, why: 'This computer’s E2B did not answer.' } } } })
    expect(await readSandboxHosts(fake, 'x')).toEqual([{ machineId: 'mac', name: 'MacBook', local: false, rows: [], problem: 'This computer’s E2B did not answer.' }])
  })
})

describe('createOn and destroyOn', () => {
  const remote = { machineId: 'mac', name: 'MacBook', local: false, rows: [], problem: null }
  const local = { ...remote, machineId: 'here', local: true }

  it('another machine is asked through its allowed routes, with the first task only', async () => {
    const { fake, calls } = api({ answers: { 'mac POST api/sandboxes': { status: 201, body: { ok: true } }, 'mac POST api/sandboxes/isb-1/destroy': { status: 200, body: { ok: true } } } })
    expect(await createOn(fake, remote, { firstTask: '  hi  ' })).toBeNull()
    expect(await destroyOn(fake, remote, 'isb-1')).toBeNull()
    expect(calls).toEqual(['mac POST api/sandboxes {"firstTask":"hi"}', 'mac POST api/sandboxes/isb-1/destroy'])
  })

  it('says the host’s own words when it says no', async () => {
    const { fake } = api({ answers: { 'mac POST api/sandboxes': { status: 409, body: { ok: false, why: 'This computer already runs 4 sandboxes.' } } } })
    expect(await createOn(fake, remote, {})).toBe('This computer already runs 4 sandboxes.')
  })

  it('this computer is asked over IPC', async () => {
    const asked: unknown[] = []
    const { fake } = api({
      sandboxCreate: async (input) => (asked.push(input), { ok: true, value: { sandboxId: 'isb-2', name: 'Sandbox 2' } }),
      sandboxDestroy: async () => ({ ok: false, why: 'The sandbox could not be stopped. Try again.' })
    })
    expect(await createOn(fake, local, { firstTask: '' })).toBeNull()
    expect(asked).toEqual([{}])
    expect(await destroyOn(fake, local, 'isb-1')).toBe('The sandbox could not be stopped. Try again.')
  })
})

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
