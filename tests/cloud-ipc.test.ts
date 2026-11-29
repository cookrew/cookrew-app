import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLOUD_CHANNEL_NAMES, registerCloudIpc } from '../src/main/cloud/cloud-ipc'
import type { CloudModels } from '../src/main/cloud/models'
import type { CloudSandboxes } from '../src/main/cloud/sandboxes'

/**
 * COOKREW CLOUD'S OWNER-ONLY CHANNELS (main/cloud/cloud-ipc.ts): exactly
 * these, each handed to the register the call site gives (index.ts passes
 * ownerOnly), and every one in the preload.
 */

const models: CloudModels = {
  status: () => ({ on: false, models: [], renewsAt: null }),
  enable: async () => ({ ok: false, why: 'enable' }),
  disable: async () => ({ ok: false, why: 'disable' }),
  usage: async () => ({ ok: false, why: 'usage' }),
  renewIfDue: async () => 'off',
  tick: async () => undefined,
  start: () => () => undefined
}
const sandboxes: CloudSandboxes = {
  providers: async () => ({ ok: false, why: 'providers' }),
  order: async (input) => ({ ok: false, why: `order ${JSON.stringify(input)}` }),
  orders: async () => ({ ok: false, why: 'orders' }),
  end: async (id) => ({ ok: false, why: `end ${String(id)}` })
}

describe('registerCloudIpc', () => {
  it('registers exactly the cloud channels, through the register given', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    registerCloudIpc((channel, handler) => void handlers.set(channel, handler), { models, sandboxes })
    expect([...handlers.keys()]).toEqual([...CLOUD_CHANNEL_NAMES])
    expect(await handlers.get('cloud:models-usage')?.()).toEqual({ ok: false, why: 'usage' })
    expect(await handlers.get('cloud:sandbox-order')?.({ provider: 'p' })).toEqual({ ok: false, why: 'order {"provider":"p"}' })
    expect(await handlers.get('cloud:sandbox-end')?.('ord-1')).toEqual({ ok: false, why: 'end ord-1' })
  })

  it('each one is in the preload, and index.ts registers them owner-only', () => {
    const preload = readFileSync('src/preload/index.ts', 'utf8')
    for (const channel of CLOUD_CHANNEL_NAMES) expect(preload, channel).toContain(`ipcRenderer.invoke('${channel}'`)
    expect(readFileSync('src/main/index.ts', 'utf8')).toContain('registerCloudIpc((channel, handler) => ipcMain.handle(channel, ownerOnly(handler))')
  })
})
