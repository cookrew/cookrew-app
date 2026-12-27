import { mkdirSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { createCanvasRelay, type CanvasRelay } from './canvas'
import type { ListenAddress, RelayConfig } from './config'
import { createPassGate } from './gate-pass'
import { healthHandler, publicHandler, redirectHandler } from './http-routes'
import { createKeyRing, type KeyRing } from './keys'
import { createPassCounters, type TlsState } from './metrics'
import { readTls } from './tls'
import { turnHandler, type TurnDesk } from './turn/route'

/**
 * THE RELAY AS A PROCESS OF ITS OWN: three listeners around one canvas relay.
 *
 *   https   (443)              the relay's paths, /v1/health and /v1/turn, TLS from files
 *   http    (80, optional)     301 to https
 *   health  (127.0.0.1:9790)   /health and /metrics, never public
 *
 * The canvas relay is relay/src/canvas.ts, unchanged, behind a pass gate
 * (gate-pass.ts) instead of the registry's sessions. A renewed certificate is
 * taken with `reloadTls` (SIGHUP, cli.ts) without dropping a line; `stop`
 * waits up to `limits.shutdownGraceMs` for exchanges in flight, then ends
 * every line so each desktop learns and redials.
 *
 * coturn is not this file's: `up` runs it (turn/supervisor.ts) and hands in
 * the desk that reads its state and issues credentials. Without one, the
 * relay runs no TURN and /v1/turn is not there.
 *
 * Secure by default: only a machine's sealed session crosses (unless
 * `plaintextRoutes`), no pass is let in on a revocation list older than
 * `registry.maxStaleSeconds`, and every line and exchange is put to the gate
 * again while it lasts (canvas.ts · recheck).
 */

export interface BoundAddress {
  readonly host: string
  readonly port: number
}

export interface RelayAddresses {
  readonly https: BoundAddress
  readonly http: BoundAddress | null
  readonly health: BoundAddress
}

export type TlsReload = { readonly ok: true } | { readonly ok: false; readonly error: string }

export interface RelayServer {
  start(): Promise<RelayAddresses>
  reloadTls(): TlsReload
  stop(): Promise<void>
  metrics(): Record<string, unknown>
  readonly relay: CanvasRelay
  readonly keys: KeyRing
}

export interface RelayServerDeps {
  readonly config: RelayConfig
  readonly version: string
  readonly keys?: KeyRing
  readonly fetch?: typeof fetch
  readonly log?: (message: string) => void
  readonly now?: () => number
  /** TURN, when the relay runs it. */
  readonly turn?: TurnDesk | null
  /** How often held lines and exchanges are put to the gate again (canvas.ts · RECHECK_EVERY_MS); tests shorten it. */
  readonly recheckMs?: number
}

const SEEN_FILE = 'line-seen.json'

const hintFor = (code: string | undefined, port: number): string =>
  code === 'EACCES' && port < 1024
    ? ' — a port below 1024 needs CAP_NET_BIND_SERVICE (the systemd unit grants it)'
    : code === 'EADDRINUSE'
      ? ' — something else is listening there'
      : ''

/**
 * Binds a listener. Bound, it goes on hearing its own errors (a connection that could not be taken), as a line
 * in the log: one nobody hears ends the relay, with every line it holds.
 */
export function listen(server: Server | HttpsServer, address: ListenAddress, label: string, log: (message: string) => void): Promise<BoundAddress> {
  return new Promise((resolve, reject) => {
    const shown = `${address.host ?? '*'}:${address.port}`
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off('listening', onListening)
      reject(new Error(`${label}: cannot listen on ${shown} (${error.code ?? error.message})${hintFor(error.code, address.port)}`))
    }
    const onListening = (): void => {
      server.off('error', onError)
      server.on('error', (error: NodeJS.ErrnoException) => log(`${label}: ${error.code ?? error.message}`))
      const bound = server.address() as AddressInfo
      resolve({ host: bound.address, port: bound.port })
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen({ port: address.port, ...(address.host === null ? {} : { host: address.host }) })
  })
}

const closeServer = (server: Server | HttpsServer): Promise<void> =>
  new Promise((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })

export function createRelayServer(deps: RelayServerDeps): RelayServer {
  const { config } = deps
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((): void => undefined)
  const startedAt = now()
  const keys =
    deps.keys ??
    createKeyRing({
      pinned: config.registry.pinnedKeys,
      keysUrl: config.registry.keysUrl,
      pollMs: config.registry.pollSeconds * 1000,
      maxStaleMs: config.registry.maxStaleSeconds * 1000,
      // Only a whole, dated relay feed, unless the older /v2/keys is asked for by name.
      requireFeed: !config.registry.legacyKeysDocument,
      log,
      now,
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch })
    })
  const passes = createPassCounters()
  const gate = createPassGate({
    keys,
    nodeId: config.node.id,
    consoleOrigin: config.consoleOrigin,
    now,
    onVerdict: (role, verdict) => passes.count(role, verdict, now())
  })
  const relay = createCanvasRelay({
    gate,
    log,
    now,
    seenFile: path.join(config.stateDir, SEEN_FILE),
    exchangesPerLink: config.limits.exchangesPerLink,
    linksPerAccount: config.limits.linksPerAccount,
    headDeadlineMs: config.limits.headDeadlineMs,
    idleDeadlineMs: config.limits.idleDeadlineMs,
    bodyBudget: config.limits.bodyBudget,
    lineQueueMax: config.limits.lineQueueMax,
    // TLS ends on this box: whatever crosses in the clear, its operator could read.
    sealedOnly: !config.plaintextRoutes,
    ...(deps.recheckMs === undefined ? {} : { recheckMs: deps.recheckMs })
  })
  let tlsState: TlsState | null = null
  let https: HttpsServer | null = null
  const http: Server | null = config.listen.http === null ? null : createHttpServer(redirectHandler(config.publicOrigin, log))
  let stopping: Promise<void> | null = null
  const turn = deps.turn ?? null
  const turnRoute =
    turn === null
      ? null
      : turnHandler({
          desk: turn,
          gate,
          localCredentials: config.turn.localCredentials,
          devicePerMinute: config.turn.devicePerMinute,
          accountPerMinute: config.turn.accountPerMinute,
          now
        })

  const metrics = (): Record<string, unknown> => {
    const at = now()
    const keyStatus = keys.status()
    const memory = process.memoryUsage()
    return {
      version: deps.version,
      node: { id: config.node.id, name: config.node.name },
      uptimeS: Math.floor((at - startedAt) / 1000),
      relay: relay.stats(),
      passes: passes.snapshot(),
      keys: { ...keyStatus, ageS: keyStatus.fetchedAt === null ? null : Math.floor((at - keyStatus.fetchedAt) / 1000) },
      tls: tlsState,
      turn: turn === null ? { state: 'off' } : turn.status(),
      memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed }
    }
  }
  const turnState = (): string => (turn === null ? 'off' : turn.status().state)
  const health = createHttpServer(healthHandler({ version: deps.version, metrics, turnState, log }))

  const reloadTls = (): TlsReload => {
    if (https === null || tlsState === null) return { ok: false, error: 'the relay has not started' }
    try {
      const material = readTls(config.tls)
      https.setSecureContext({ cert: material.cert, key: material.key })
      tlsState = { ...tlsState, loadedAt: now(), notAfter: material.notAfter, lastReloadError: null }
      log(`tls: reloaded, valid until ${material.notAfter ?? 'unknown'}`)
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      tlsState = { ...tlsState, reloads: tlsState.reloads + 1, lastReloadError: message }
      log(`tls: reload refused, keeping the certificate already loaded (${message})`)
      return { ok: false, error: message }
    }
  }

  const start = async (): Promise<RelayAddresses> => {
    mkdirSync(config.stateDir, { recursive: true })
    const material = readTls(config.tls)
    tlsState = { loadedAt: now(), notAfter: material.notAfter, reloads: 0, lastReloadError: null }
    // Lines are held for hours: no request deadline, only a deadline on the head.
    https = createHttpsServer(
      { cert: material.cert, key: material.key, minVersion: 'TLSv1.2', requestTimeout: 0, headersTimeout: 60_000 },
      publicHandler({ relay, version: deps.version, log, turn: turnRoute })
    )
    const bound = {
      https: await listen(https, config.listen.https, 'listen.https', log),
      http: http === null || config.listen.http === null ? null : await listen(http, config.listen.http, 'listen.http', log),
      health: await listen(health, config.listen.health, 'listen.health', log)
    }
    keys.start()
    // With a keys url, no pass is let in until the first document (and its
    // revocations) arrives, pinned keys or not: wait for it, up to the fetch's
    // own timeout. A registry that does not answer leaves every pass refused
    // until one does (keys.ts · fresh), and the relay serving nothing else.
    if (config.registry.keysUrl !== null || config.registry.pinnedKeys.length === 0) {
      if (!(await keys.refresh())) log('keys: no revocation list yet; every pass is refused until the registry answers')
    }
    return bound
  }

  const drain = async (graceMs: number): Promise<void> => {
    const deadline = now() + graceMs
    while (relay.stats().open > 0 && now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
  }

  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      keys.stop()
      const closing = [https, http, health].flatMap((server) => (server === null ? [] : [closeServer(server)]))
      http?.closeAllConnections()
      health.closeAllConnections()
      https?.closeIdleConnections()
      await drain(config.limits.shutdownGraceMs)
      // Every line ends here, which is how each desktop learns to redial.
      https?.closeAllConnections()
      relay.stop()
      await Promise.all(closing)
    })()
    return stopping
  }

  return { start, reloadTls, stop, metrics, relay, keys }
}
