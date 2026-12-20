import type http from 'node:http'
import path from 'node:path'
import { createAdmission, createByteBudget } from './admission'
import { createAuth } from './auth'
import type { GatewayConfig } from './config'
import { createCrossCheck } from './cross-check'
import { openKeyStore } from './key-store'
import { createKeyRing } from './keys'
import { openLedger } from './ledger'
import { openLedgerHistory } from './ledger-history'
import { OPS_HISTORY_KEY_FILE, openHistoryKey } from './ops-history-key'
import { privateDir } from './atomic-file'
import type { Log } from './log'
import { createOpenApi, fileAccessToken } from './openapi'
import { createRateLimiter } from './rate-limit'
import { createGatewayServer } from './server'
import { createSubKeys } from './sub-keys'
import { createUpstream } from './upstream'

/**
 * THE PARTS, WIRED from a config, and the gateway listening. The ledger
 * opens first (a torn one stops the start) and settles what an earlier
 * process left reserved; it is swept again every minute. Reconcile runs at
 * start and again every RECONCILE_RETRY_MS until it has once succeeded; the
 * cross-check and the revocation feed poll on their own clocks.
 */

export const RECONCILE_RETRY_MS = 10 * 60 * 1000
export const STOP_GRACE_MS = 20_000
const SWEEP_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000

export interface RunningGateway {
  readonly server: http.Server
  readonly port: number
  stop(): Promise<void>
}

export async function startGateway(config: GatewayConfig, log: Log): Promise<RunningGateway> {
  // The ops history's own key, made once on this host (ops-history-key.ts); the history it files lives beside it.
  privateDir(config.stateDir)
  const history = openLedgerHistory(path.join(config.stateDir, 'ledger-history.json'), openHistoryKey(path.join(config.stateDir, OPS_HISTORY_KEY_FILE), log), log)
  const ledger = openLedger({
    file: path.join(config.stateDir, 'ledger.json'),
    userCap: config.userDailyCredit,
    globalCap: config.globalDailyCredit,
    utcOffsetHours: config.resetUtcOffsetHours,
    resetHour: config.resetHour,
    log,
    history
  })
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
    expiration: config.keyExpiration,
    rotateBeforeMs: config.rotateBeforeDays * DAY_MS,
    issuancePerMinute: config.issuancePerMinute,
    log
  })
  const crossCheck = createCrossCheck({
    api,
    tag: config.keyTag,
    ledger,
    utcOffsetHours: config.resetUtcOffsetHours,
    resetHour: config.resetHour,
    intervalMs: config.globalPollSeconds * 1000,
    log
  })
  const server = createGatewayServer({
    models: config.models,
    prices: config.prices,
    defaultMaxOutputTokens: config.defaultMaxOutputTokens,
    userDailyCredit: config.userDailyCredit,
    auth: createAuth(ring),
    limiter: createRateLimiter(config.ratePerMinute),
    admission: createAdmission(config.maxConcurrent, config.maxConcurrentPerUser),
    budget: createByteBudget(config.bufferedBytesMax),
    ledger,
    subKeys,
    upstream: createUpstream({ base: config.upstream, idleMs: config.upstreamIdleSeconds * 1000, totalMs: config.upstreamTotalSeconds * 1000 }),
    bodyMaxBytes: config.bodyMaxBytes,
    log,
    ops: {
      owner: config.opsOwner,
      ring,
      ledger,
      history,
      userDailyCredit: config.userDailyCredit,
      globalDailyCredit: config.globalDailyCredit,
      auditFile: path.join(config.stateDir, 'ops-audit.log'),
      log
    }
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
  crossCheck.start()
  ring.start()
  const sweeper = setInterval(() => ledger.sweep(), SWEEP_MS)
  sweeper.unref()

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
      clearInterval(sweeper)
      crossCheck.stop()
      ring.stop()
      // Answers in flight get STOP_GRACE_MS to finish; then their connections are cut.
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections()
        setTimeout(() => server.closeAllConnections(), STOP_GRACE_MS).unref()
      })
    }
  }
}
