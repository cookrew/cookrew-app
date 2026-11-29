import type { CloudModels } from './models'
import type { CloudSandboxes } from './sandboxes'

/**
 * COOKREW CLOUD ON THE OWNER'S WINDOW (shared/cloud.ts): official models on
 * this device, and cloud sandboxes for this user. Every channel is handed to
 * the `register` the call site supplies, which is how index.ts puts all of
 * them behind ownerOnly at once. No answer carries a pass or a join code.
 */

export const CLOUD_CHANNEL_NAMES = [
  'cloud:models-status',
  'cloud:models-enable',
  'cloud:models-disable',
  'cloud:models-usage',
  'cloud:sandbox-providers',
  'cloud:sandbox-order',
  'cloud:sandbox-orders',
  'cloud:sandbox-end'
] as const

type Register = (channel: string, handler: (...args: unknown[]) => unknown) => void

export function registerCloudIpc(handle: Register, deps: { readonly models: CloudModels; readonly sandboxes: CloudSandboxes }): void {
  handle('cloud:models-status', () => deps.models.status())
  handle('cloud:models-enable', () => deps.models.enable())
  handle('cloud:models-disable', () => deps.models.disable())
  handle('cloud:models-usage', () => deps.models.usage())
  handle('cloud:sandbox-providers', () => deps.sandboxes.providers())
  handle('cloud:sandbox-order', (input: unknown) => deps.sandboxes.order(input))
  handle('cloud:sandbox-orders', () => deps.sandboxes.orders())
  handle('cloud:sandbox-end', (id: unknown) => deps.sandboxes.end(id))
}
