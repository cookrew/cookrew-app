import path from 'node:path'
import type { SandboxOrderVms } from '../sandbox-host/host'
import { CLOUD_RECORD_FILE, fileCloudRecord, type PassIdentity } from './cloud-record'
import { cloudProviderWriter, type MagpieRun } from './magpie-provider'
import { createCloudModels, type CloudModels } from './models'
import { fileOrderLedger, ORDER_LEDGER_FILE } from './order-ledger'
import { ownSandboxMark } from './own-mark'
import { createProviderEligibility, type EligibilityDeps } from './provider-eligible'
import { createProviderHost, type ProviderHost } from './provider-host'
import { registryCallOver } from './registry-call'
import { createCloudSandboxes, type CloudSandboxes } from './sandboxes'
import type { HostedMarkResult } from '../sandbox-boot'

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
  /** Who is signed in here, at which registry; null when signed out. */
  identity(): PassIdentity | null
  /** The registry this app talks to (registry-origin.ts). */
  appRegistry(): string
  /** What host mode needs beside the registry's word (provider-eligible.ts). */
  readonly host: Pick<EligibilityDeps, 'optedIn' | 'trusted' | 'sandboxCapable'>
}

export interface CookrewCloud {
  readonly models: CloudModels
  readonly sandboxes: CloudSandboxes
  readonly provider: ProviderHost
  /** This device's own row's hostedBy at the registry (a cloud sandbox's boot asks it). */
  hostedMark(): Promise<HostedMarkResult>
  start(): void
  stop(): void
}

export function createCookrewCloud(deps: CookrewCloudDeps): CookrewCloud {
  const registry = registryCallOver((pathname, init) => deps.authedResponse(pathname, init))
  const record = fileCloudRecord(path.join(deps.base, CLOUD_RECORD_FILE))
  const writer = cloudProviderWriter({
    run: () => deps.magpieRun(),
    file: () => deps.providersFile(),
    owned: () => record.read().owner !== null,
    claim: () => {
      const me = deps.identity()
      if (me !== null) record.write({ ...record.read(), owner: { ...me, at: Date.now() } })
    },
    release: () => record.write({ ...record.read(), owner: null })
  })
  const models = createCloudModels({
    registry,
    writer,
    record,
    identity: () => deps.identity(),
    catalogChanged: () => deps.catalogChanged(),
    http: (url, init) => fetch(url, init),
    now: () => Date.now()
  })
  const sandboxes = createCloudSandboxes({ registry })
  const ownMark = async (): Promise<Awaited<ReturnType<typeof ownSandboxMark>>> => {
    const me = deps.identity()
    return me === null ? { ok: false } : ownSandboxMark(registry, me.deviceId)
  }
  const eligibility = createProviderEligibility({
    ...deps.host,
    appRegistry: () => deps.appRegistry(),
    accountRegistry: () => deps.identity()?.registry ?? null,
    account: () => deps.identity()?.username ?? null,
    ownMark,
    now: () => Date.now()
  })
  const provider = createProviderHost({
    registry,
    eligible: () => eligibility.check(),
    vms: deps.vms,
    ledger: fileOrderLedger(path.join(deps.base, ORDER_LEDGER_FILE)),
    account: () => deps.identity()?.username ?? '',
    origin: () => deps.identity()?.registry ?? deps.appRegistry(),
    device: () => deps.identity()?.deviceId ?? null,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.())
  })
  let stopLooks: (() => void) | null = null
  return {
    models,
    sandboxes,
    provider,
    hostedMark: async () => {
      const own = await ownMark()
      return own.ok ? { ok: true, mark: own.sandbox?.hostedBy ?? null } : { ok: false, why: 'cookrew.dev did not answer.' }
    },
    start: () => {
      stopLooks ??= models.start()
      provider.start()
    },
    stop: () => {
      stopLooks?.()
      stopLooks = null
      provider.stop()
    }
  }
}
