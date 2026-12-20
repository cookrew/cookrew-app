import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createAdmission, createByteBudget } from '../../src/admission'
import { createAuth } from '../../src/auth'
import { createCrossCheck } from '../../src/cross-check'
import { openKeyStore } from '../../src/key-store'
import { createKeyRing } from '../../src/keys'
import { openLedger, type Ledger } from '../../src/ledger'
import { openLedgerHistory } from '../../src/ledger-history'
import { OPS_HISTORY_KEY_FILE, openHistoryKey } from '../../src/ops-history-key'
import { privateDir } from '../../src/atomic-file'
import { makeLog } from '../../src/log'
import { createRateLimiter } from '../../src/rate-limit'
import { createGatewayServer } from '../../src/server'
import { createSubKeys } from '../../src/sub-keys'
import { createUpstream } from '../../src/upstream'
import { makeFakeOpenApi, type FakeOpenApi } from './fake-openapi'
import { NOW, keysFetch, makeSigner, type Signer } from './pass-kit'

/**
 * THE GATEWAY, WHOLE, ON LOOPBACK: real auth against a keys document the
 * test publishes, the real ledger and store in a temporary folder,
 * RouterBrain's key API in memory, and a fake model upstream as a real HTTP
 * server. One clock for every part (NOW, which the passes are minted
 * against). Every log line is kept, so a test can say what was never written.
 */

export interface Seen {
  readonly method: string
  readonly url: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

export type UpstreamHandler = (req: IncomingMessage, res: ServerResponse, body: string) => void

export interface World {
  readonly origin: string
  readonly signer: Signer
  readonly api: FakeOpenApi
  readonly ledger: Ledger
  readonly stateDir: string
  readonly lines: string[]
  readonly seen: () => readonly Seen[]
  upstream(handler: UpstreamHandler): void
  pollCap(): Promise<void>
  close(): Promise<void>
}

export interface WorldOptions {
  readonly perMinute?: number
  readonly bodyMaxBytes?: number
  readonly idleMs?: number
  readonly userCap?: number
  readonly globalCap?: number
  readonly upstreamBase?: string
  readonly maxConcurrent?: number
  readonly maxConcurrentPerUser?: number
  readonly bufferedBytesMax?: number
  readonly issuancePerMinute?: number
  /** Names the operator whose ops pass reads every user's spend (ops.ts); absent, the route is not mounted. */
  readonly opsOwner?: string
}

export const OFFERED = ['DeepSeek-V4.1-Flash-HS']
export const PRICE = { input: 1, output: 4 }

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

export const okAnswer: UpstreamHandler = (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'up-1', 'set-cookie': 'a=b', 'x-upstream-key': 'sk-echoed' })
  res.end(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'the answer words' } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }))
}

export async function makeWorld(options: WorldOptions = {}): Promise<World> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-world-'))
  const stateDir = path.join(dir, 'state')
  const now = (): number => NOW
  const signer = makeSigner()
  const lines: string[] = []
  const log = makeLog((line) => lines.push(line), now)
  let seen: readonly Seen[] = []
  let handler: UpstreamHandler = okAnswer

  const fake = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen = [...seen, { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body }]
      handler(req, res, body)
    })
  })
  const upstreamPort = await listen(fake)

  const api = makeFakeOpenApi(now)
  const ring = createKeyRing({ url: 'https://keys.test/v2/keys/models', ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 30_000, fetch: keysFetch(() => signer.doc([{ jti: 'revoked-jti', exp: Math.floor(NOW / 1000) + 3600 }])).fetch, now })
  privateDir(stateDir)
  const history = openLedgerHistory(path.join(stateDir, 'ledger-history.json'), openHistoryKey(path.join(stateDir, OPS_HISTORY_KEY_FILE), log), log)
  const ledger = openLedger({ history, file: path.join(stateDir, 'ledger.json'), userCap: options.userCap ?? 14_000_000, globalCap: options.globalCap ?? 100_000_000, utcOffsetHours: 8, resetHour: 0, now, log })
  const crossCheck = createCrossCheck({ api, tag: 'cookrew-cloud', ledger, utcOffsetHours: 8, resetHour: 0, intervalMs: 60_000, now, log })
  const subKeys = createSubKeys({
    api,
    store: openKeyStore(path.join(stateDir, 'sub-keys.json')),
    tag: 'cookrew-cloud',
    dailyCredit: options.userCap ?? 14_000_000,
    expiration: 'never',
    rotateBeforeMs: 7 * 86_400_000,
    issuancePerMinute: options.issuancePerMinute ?? 20,
    now,
    log
  })
  const gateway = createGatewayServer({
    models: OFFERED,
    prices: { [OFFERED[0]]: PRICE },
    defaultMaxOutputTokens: 8192,
    userDailyCredit: options.userCap ?? 14_000_000,
    auth: createAuth(ring, now),
    limiter: createRateLimiter(options.perMinute ?? 60),
    admission: createAdmission(options.maxConcurrent ?? 32, options.maxConcurrentPerUser ?? 4),
    budget: createByteBudget(options.bufferedBytesMax ?? 64 * 1024 * 1024),
    ledger,
    subKeys,
    upstream: createUpstream({ base: options.upstreamBase ?? `http://127.0.0.1:${upstreamPort}`, idleMs: options.idleMs ?? 600_000, totalMs: 3_600_000 }),
    bodyMaxBytes: options.bodyMaxBytes ?? 10 * 1024 * 1024,
    log,
    now,
    ...(options.opsOwner === undefined
      ? {}
      : {
          ops: {
            owner: options.opsOwner,
            ring,
            ledger,
            history,
            userDailyCredit: options.userCap ?? 14_000_000,
            globalDailyCredit: options.globalCap ?? 100_000_000,
            auditFile: path.join(stateDir, 'ops-audit.log'),
            log,
            now
          }
        })
  })
  const port = await listen(gateway)

  return {
    origin: `http://127.0.0.1:${port}`,
    signer,
    api,
    ledger,
    stateDir,
    lines,
    seen: () => seen,
    upstream: (next) => void (handler = next),
    pollCap: () => crossCheck.poll(),
    close: async () => {
      gateway.closeAllConnections()
      fake.closeAllConnections()
      await Promise.all([new Promise((resolve) => gateway.close(resolve)), new Promise((resolve) => fake.close(resolve))])
      chmodSync(stateDir, 0o700)
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export interface Asked {
  readonly status: number
  readonly headers: Headers
  readonly text: string
  readonly json: () => Record<string, unknown>
}

export async function ask(origin: string, route: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Asked> {
  const body = init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body)
  const answer = await fetch(`${origin}${route}`, {
    method: init.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers },
    ...(body === undefined ? {} : { body })
  })
  const text = await answer.text()
  return { status: answer.status, headers: answer.headers, text, json: () => JSON.parse(text) as Record<string, unknown> }
}

export const chat = (model = 'DeepSeek-V4.1-Flash-HS', extra: Record<string, unknown> = {}) => ({
  model,
  max_tokens: 16,
  messages: [{ role: 'user', content: 'secret prompt words' }],
  ...extra
})

/** What a request with this body reserves: bytes / 2 at the input price, its max output at the output price. */
export const worstCase = (body: unknown, maxOutput: number): number => Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 2)) * PRICE.input + maxOutput * PRICE.output
