import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createAuth } from '../../src/auth'
import { createGlobalCap } from '../../src/global-cap'
import { openKeyStore } from '../../src/key-store'
import { createKeyRing } from '../../src/keys'
import { makeLog } from '../../src/log'
import { createRateLimiter } from '../../src/rate-limit'
import { createGatewayServer } from '../../src/server'
import { createSubKeys } from '../../src/sub-keys'
import { createUpstream } from '../../src/upstream'
import { makeFakeOpenApi, type FakeOpenApi } from './fake-openapi'
import { keysFetch, makeSigner, type Signer } from './pass-kit'

/**
 * THE GATEWAY, WHOLE, ON LOOPBACK: real auth against a keys document the
 * test publishes, the real store in a temporary folder, RouterBrain's key API
 * in memory, and a fake model upstream as a real HTTP server. Every log line
 * is kept, so a test can say what was never written.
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
  readonly cap?: number
  readonly upstreamBase?: string
}

export const OFFERED = ['DeepSeek-V4.1-Flash-HS']

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

export const okAnswer: UpstreamHandler = (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'up-1', 'set-cookie': 'a=b', 'x-upstream-key': 'sk-echoed' })
  res.end(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'the answer words' } }] }))
}

export async function makeWorld(options: WorldOptions = {}): Promise<World> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-world-'))
  const signer = makeSigner()
  const lines: string[] = []
  const log = makeLog((line) => lines.push(line))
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

  const api = makeFakeOpenApi(Date.now)
  const ring = createKeyRing({ url: 'https://keys.test/v2/keys', ttlMs: 300_000, maxStaleMs: 3_600_000, refetchMinMs: 30_000, fetch: keysFetch(() => ({ jwk: signer.jwk, revoked: ['revoked-jti'] })).fetch })
  const globalCap = createGlobalCap({ api, tag: 'cookrew-cloud', cap: options.cap ?? 1_000_000, utcOffsetHours: 8, resetHour: 0, intervalMs: 60_000, log })
  const subKeys = createSubKeys({
    api,
    store: openKeyStore(path.join(dir, 'state', 'sub-keys.json')),
    tag: 'cookrew-cloud',
    dailyCredit: 14_000_000,
    expiration: '90d',
    lifetimeMs: 90 * 86_400_000,
    rotateBeforeMs: 7 * 86_400_000,
    log
  })
  const gateway = createGatewayServer({
    models: OFFERED,
    auth: createAuth(ring),
    limiter: createRateLimiter(options.perMinute ?? 60),
    globalCap,
    subKeys,
    upstream: createUpstream({ base: options.upstreamBase ?? `http://127.0.0.1:${upstreamPort}`, idleMs: options.idleMs ?? 600_000, totalMs: 3_600_000 }),
    bodyMaxBytes: options.bodyMaxBytes ?? 10 * 1024 * 1024,
    log
  })
  const port = await listen(gateway)

  return {
    origin: `http://127.0.0.1:${port}`,
    signer,
    api,
    lines,
    seen: () => seen,
    upstream: (next) => void (handler = next),
    pollCap: () => globalCap.poll(),
    close: async () => {
      gateway.closeAllConnections()
      fake.closeAllConnections()
      await Promise.all([new Promise((resolve) => gateway.close(resolve)), new Promise((resolve) => fake.close(resolve))])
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
