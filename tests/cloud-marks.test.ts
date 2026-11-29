import { describe, expect, it } from 'vitest'
import { parseBootFile } from '../src/shared/sandbox'
import { parseAccountMachines, parseSandboxMark, sandboxCloudOf, sandboxHostOf, type AccountMachine } from '../src/shared/zoom-fleet'
import { deviceCaption } from '../src/renderer/src/zoom/machine-view'
import { composeFleet } from '../src/renderer/src/zoom/fleet-compose'

/**
 * COOKREW CLOUD'S TWO MARKS (shared/cloud.ts): a boot file's optional `cloud`
 * (the order a provider-hosted sandbox boots for), and a sandbox device's
 * `hostedBy` (which account hosts it). A hosted sandbox is captioned
 * "Cloud sandbox · <provider account>", never "Sandbox on another computer".
 */

const BOOT = {
  name: 'Sandbox 1',
  host: { deviceId: 'provider-device', name: 'Solis-Core' },
  workspace: { name: 'main', dir: '/home/user/work/main' },
  agent: { preset: 'Claude Code', name: 'Claude' }
}

const machine = (over: Partial<AccountMachine>): AccountMachine => ({ id: 'm', name: 'M', online: true, lastSeenAt: null, appVersion: null, profile: null, workspaces: [], current: false, ...over })

describe('a boot file’s cloud order', () => {
  it('is kept when whole', () => {
    expect(parseBootFile({ ...BOOT, cloud: { orderId: 'ord-1', account: 'cookrew-cloud' } })?.cloud).toEqual({ orderId: 'ord-1', account: 'cookrew-cloud' })
  })

  it('is absent from a self-hosted boot file, which reads as before', () => {
    const parsed = parseBootFile(BOOT)
    expect(parsed).not.toBeNull()
    expect(parsed && 'cloud' in parsed).toBe(false)
  })

  // Security review M7: a cloud boot never falls back to the self-hosted path (the host's Magpie).
  it('a broken one fails the whole file, never read as a self-hosted boot', () => {
    for (const cloud of [{ orderId: '', account: 'x' }, { orderId: 'o' }, 'ord-1', null, { orderId: 'o'.repeat(65), account: 'x' }, { orderId: 'o\u0007', account: 'x\u0000' }]) {
      expect(parseBootFile({ ...BOOT, cloud }), JSON.stringify(cloud)).toBeNull()
    }
  })
})

describe('a sandbox device’s hostedBy', () => {
  it('is read with the mark', () => {
    expect(parseSandboxMark({ by: 'provider-device', at: 5, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } })).toEqual({ by: 'provider-device', at: 5, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } })
  })

  it('a broken one leaves a plain mark', () => {
    expect(parseSandboxMark({ by: 'h', at: 5, hostedBy: { account: 7 } })).toEqual({ by: 'h', at: 5 })
    expect(parseSandboxMark({ by: 'h', at: 5, hostedBy: 'cookrew-cloud' })).toEqual({ by: 'h', at: 5 })
  })

  it('reaches the account’s machines', () => {
    const rows = parseAccountMachines([{ id: 'sb', name: 'Sandbox 1', sandbox: { by: 'provider-device', at: 1, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } } }], null)
    expect(rows?.[0].sandbox?.hostedBy).toEqual({ account: 'cookrew-cloud', orderId: 'ord-1' })
  })

  it('names the hosting account, and no host of this account', () => {
    const rows = [machine({ id: 'mac', name: 'MacBook', current: true }), machine({ id: 'sb', name: 'Sandbox 1', sandbox: { by: 'provider-device', at: 1, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } } }), machine({ id: 'own', name: 'Sandbox 2', sandbox: { by: 'mac', at: 1 } })]
    expect(sandboxCloudOf(rows[1])).toBe('cookrew-cloud')
    expect(sandboxHostOf(rows[1], rows)).toBeNull()
    expect(sandboxCloudOf(rows[2])).toBeNull()
    expect(sandboxHostOf(rows[2], rows)).toBe('MacBook')
    expect(sandboxCloudOf(rows[0])).toBeNull()
  })

  it('is captioned "Cloud sandbox · <account>", read or not', () => {
    expect(deviceCaption({ workspaces: 1, agents: 2, online: true, sandboxCloud: 'cookrew-cloud' }, true)).toBe('Cloud sandbox · cookrew-cloud · 1 workspace · 2 agents')
    expect(deviceCaption({ workspaces: 0, agents: null, online: false, os: 'linux', sandboxCloud: 'cookrew-cloud' }, false)).toBe('Cloud sandbox · cookrew-cloud · offline')
    expect(deviceCaption({ workspaces: 1, agents: 0, online: true, sandboxOn: 'MacBook' }, true)).toBe('Sandbox on MacBook · 1 workspace · 0 agents')
  })

  it('the fleet carries it to the devices stop, for this machine and the others', () => {
    const hosted = { by: 'provider-device', at: 1, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } }
    const fleet = composeFleet({ snapshot: null, link: 'none', list: null, name: null, remote: {}, account: { ok: true, machines: [machine({ id: 'sb', name: 'Sandbox 1', current: true, sandbox: hosted }), machine({ id: 'sb2', name: 'Sandbox 2', sandbox: hosted })] } })
    expect(fleet.map((m) => [m.sandboxCloud ?? null, m.sandboxOn ?? null])).toEqual([['cookrew-cloud', null], ['cookrew-cloud', null]])
  })
})
