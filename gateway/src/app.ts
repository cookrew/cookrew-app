import type http from 'node:http'
import path from 'node:path'
import { createAuth } from './auth'
import type { GatewayConfig } from './config'
import { createGlobalCap } from './global-cap'
import { openKeyStore } from './key-store'
import { createKeyRing } from './keys'
import type { Log } from './log'
import { createOpenApi, fileAccessToken } from './openapi'
import { createRateLimiter } from './rate-limit'
import { createGatewayServer } from './server'
import { createSubKeys } from './sub-keys'
import { createUpstream } from './upstream'

/**
 * THE PARTS, WIRED from a config, and the gateway listening. Reconcile runs at
 * start and again every RECONCILE_RETRY_MS until it has once succeeded (the
 * upstream may be down when the gateway comes up); the global cap polls on
 * its own clock.
 */

export const RECONCILE_RETRY_MS = 10 * 60 * 1000
export const STOP_GRACE_MS = 20_000
const DAY_MS = 24 * 60 * 60 * 1000

export interface RunningGateway {
  readonly server: http.Server
  readonly port: number
  stop(): Promise<void>
}

export async function startGateway(config: GatewayConfig, log: Log): Promise<RunningGateway> {
  const api = createOpenApi({ base: config.upstream, token: fileAccessToken(config.accessTokenFile) })
  const ring = createKeyRing({
    url: config.keysUrl,
    ttlMs: config.keysTtlSeconds * 1000,
    maxStaleMs: config.keysMaxStaleSeconds * 1000,
    refetchMinMs: config.keysRefetchMinSeconds * 1000,
    log
  })
  const subKeys = createSubKeys({
    api,
    store: openKeyStore(path.join(config.stateDir, 'sub-keys.json')),
    tag: config.keyTag,
    dailyCredit: config.userDailyCredit,
    expiration: `${config.keyExpirationDays}d`,
    lifetimeMs: config.keyExpirationDays * DAY_MS,
    rotateBeforeMs: config.rotateBeforeDays * DAY_MS,
    log
  })
  const globalCap = createGlobalCap({
    api,
    tag: config.keyTag,
    cap: config.globalDailyCredit,
    utcOffsetHours: config.resetUtcOffsetHours,
    resetHour: config.resetHour,
    intervalMs: config.globalPollSeconds * 1000,
    log
  })
  const server = createGatewayServer({
    models: config.models,
    auth: createAuth(ring),
    limiter: createRateLimiter(config.ratePerMinute),
    globalCap,
    subKeys,
    upstream: createUpstream({ base: config.upstream, idleMs: config.upstreamIdleSeconds * 1000, totalMs: config.upstreamTotalSeconds * 1000 }),
    bodyMaxBytes: config.bodyMaxBytes,
    log
  })

  let retry: NodeJS.Timeout | null = null
  const reconcile = (): void => {
    subKeys.reconcile().catch(() => {
      log({ ev: 'reconcile_failed', note: 'will try again in 10 minutes' })
      retry = setTimeout(reconcile, RECONCILE_RETRY_MS)
      retry.unref()
    })
  }
  reconcile()
  globalCap.start()
  void ring.current()

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => {
      const address = server.address()
      resolve(typeof address === 'object' && address !== null ? address.port : config.port)
    })
  })
  log({ ev: 'listening', note: `on ${config.host}:${port}; models: ${config.models.join(', ')}` })

  return {
    server,
    port,
    stop: async () => {
      if (retry !== null) clearTimeout(retry)
      globalCap.stop()
      // Answers in flight get STOP_GRACE_MS to finish; then their connections are cut.
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections()
        setTimeout(() => server.closeAllConnections(), STOP_GRACE_MS).unref()
      })
    }
  }
}
