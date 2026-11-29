import path from 'node:path'
import type { SandboxOrderVms } from '../sandbox-host/host'
import { cloudProviderWriter, type MagpieRun } from './magpie-provider'
import { createCloudModels, type CloudModels } from './models'
import { fileOrderLedger, ORDER_LEDGER_FILE } from './order-ledger'
import { createProviderHost, type ProviderHost } from './provider-host'
import { registryCallOver } from './registry-call'
import { createCloudSandboxes, type CloudSandboxes } from './sandboxes'

/**
 * COOKREW CLOUD, PUT TOGETHER (shared/cloud.ts): official models on this
 * device, cloud sandboxes for this user, and, on the official server only,
 * provider host mode. index.ts gives it the account's authenticated call, this
 * computer's Magpie and its sandbox host; nothing here holds a session token.
 */

export interface CookrewCloudDeps {
  /** ~/.cookrew */
  readonly base: string
  /** Accounts.authedResponse with the token left out of the answer. */
  authedResponse(pathname: string, init: RequestInit): Promise<{ ok: true; response: Response } | { ok: false; reason: string }>
  /** The magpie CLI runner; null where Magpie is not installed. */
  magpieRun(): MagpieRun | null
  /** Magpie's providers.json (route/remote-ports.ts · providersFile). */
  providersFile(): string
  /** Routing reads Magpie's catalog again. */
  catalogChanged(): unknown
  readonly vms: SandboxOrderVms
  /** Official account, proved machine, sandbox-capable, no sandbox itself. */
  eligible(): boolean
  /** This machine's account username. */
  account(): string
}

export interface CookrewCloud {
  readonly models: CloudModels
  readonly sandboxes: CloudSandboxes
  readonly provider: ProviderHost
  start(): void
  stop(): void
}

export function createCookrewCloud(deps: CookrewCloudDeps): CookrewCloud {
  const registry = registryCallOver((pathname, init) => deps.authedResponse(pathname, init))
  const models = createCloudModels({
    registry,
    writer: cloudProviderWriter({ run: () => deps.magpieRun(), file: () => deps.providersFile() }),
    catalogChanged: () => deps.catalogChanged(),
    http: (url, init) => fetch(url, init),
    now: () => Date.now()
  })
  const sandboxes = createCloudSandboxes({ registry })
  const provider = createProviderHost({
    registry,
    eligible: () => deps.eligible(),
    vms: deps.vms,
    ledger: fileOrderLedger(path.join(deps.base, ORDER_LEDGER_FILE)),
    account: () => deps.account(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.())
  })
  let stopRenewal: (() => void) | null = null
  return {
    models,
    sandboxes,
    provider,
    start: () => {
      stopRenewal ??= models.start()
      provider.start()
    },
    stop: () => {
      stopRenewal?.()
      stopRenewal = null
      provider.stop()
    }
  }
}
