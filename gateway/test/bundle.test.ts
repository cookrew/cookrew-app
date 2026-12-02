import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeSigner } from './support/pass-kit'

/**
 * THE BUILT PROGRAM, as the server runs it: gateway/build.mjs into a folder of
 * the test's own, then the one file run with a clean environment, against a
 * registry and a RouterBrain that are loopback servers of the test's own.
 */

const GATEWAY_DIR = fileURLToPath(new URL('../', import.meta.url))
const TOKEN = 'ot_bundletoken0123456789abcdefghijklmnop'
const SUB_KEY = 'sk-bundlesubkey0123456789abcdefghijklmn'
let dir: string
let bundle: string
let upstream: http.Server
let upstreamPort: number
const signer = makeSigner()
let tokenSeen: string | null = null

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: dir,
  COOKREW_GATEWAY_UPSTREAM: `http://127.0.0.1:${upstreamPort}`,
  COOKREW_GATEWAY_KEYS_URL: `http://127.0.0.1:${upstreamPort}/v2/keys/models`,
  COOKREW_GATEWAY_ACCESS_TOKEN_FILE: path.join(dir, 'token'),
  COOKREW_GATEWAY_STATE_DIR: path.join(dir, 'state'),
  ...extra
})

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'gw-bundle-'))
  const built = spawnSync(process.execPath, [path.join(GATEWAY_DIR, 'build.mjs'), '--outdir', path.join(dir, 'dist')], { encoding: 'utf8' })
  if (built.status !== 0) throw new Error(`gateway build failed:\n${built.stdout}\n${built.stderr}`)
  bundle = path.join(dir, 'dist', 'cookrew-gateway.mjs')
  writeFileSync(path.join(dir, 'token'), TOKEN)
  chmodSync(path.join(dir, 'token'), 0o600)
  upstream = http.createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    req.resume()
    req.on('end', () => {
      if (req.url === '/v2/keys/models') return json(signer.doc())
      if (req.url?.startsWith('/openapi/')) {
        tokenSeen = String(req.headers['x-access-token'])
        if (req.method === 'POST') return json({ code: 0, data: { id: 7, apiKey: SUB_KEY, description: 'cookrew:ada' }, message: 'ok' })
        return json({ code: 0, data: { items: [], total: 0, page: 1, pageSize: 100 }, message: 'ok' })
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({ key: req.headers.authorization === `Bearer ${SUB_KEY}` })}\n\n`)
    })
  })
  upstreamPort = await listen(upstream)
}, 60_000)

afterAll(async () => {
  upstream?.closeAllConnections()
  await new Promise((resolve) => upstream?.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

describe('the bundle', () => {
  it('is one file of node and nothing else', () => {
    const text = readFileSync(bundle, 'utf8')
    expect(text.startsWith('#!/usr/bin/env node')).toBe(true)
    const imports = [...text.matchAll(/^import .* from ["']([^"']+)["']/gm)].map((match) => match[1])
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.filter((specifier) => !specifier.startsWith('node:'))).toEqual([])
    if (process.platform !== 'win32') expect(statSync(bundle).mode & 0o111).not.toBe(0)
  })

  it('says its version', () => {
    expect(spawnSync(process.execPath, [bundle, '--version'], { encoding: 'utf8', env: env() }).stdout).toMatch(/^cookrew-gateway \d+\.\d+\.\d+/)
  })

  // The deployed CLI requires a POSIX-private token file.
  it.skipIf(process.platform === 'win32')('checks its config and token file', () => {
    const good = spawnSync(process.execPath, [bundle, 'check-config'], { encoding: 'utf8', env: env() })
    expect(good.status).toBe(0)
    expect(good.stdout + good.stderr).not.toContain(TOKEN)
    expect(spawnSync(process.execPath, [bundle, 'check-config'], { encoding: 'utf8', env: env({ COOKREW_GATEWAY_PORTT: '1' }) }).status).toBe(78)
    chmodSync(path.join(dir, 'token'), 0o644)
    const open = spawnSync(process.execPath, [bundle, 'check-config'], { encoding: 'utf8', env: env() })
    chmodSync(path.join(dir, 'token'), 0o600)
    expect(open.status).toBe(78)
    expect(open.stderr).toMatch(/readable by others/)
  })

  it.skipIf(process.platform === 'win32')('serves: health, a streamed call with the user’s sub-key, and stops on SIGTERM', async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = http.createServer().listen(0, '127.0.0.1', () => {
        const free = (probe.address() as AddressInfo).port
        probe.close(() => resolve(free))
      })
    })
    const child: ChildProcess = spawn(process.execPath, [bundle], { env: env({ COOKREW_GATEWAY_PORT: String(port) }), stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout?.on('data', (chunk: Buffer) => void (output += chunk.toString('utf8')))
    child.stderr?.on('data', (chunk: Buffer) => void (output += chunk.toString('utf8')))
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve))
    const origin = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 15_000
    while (!output.includes('"ev":"listening"') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await (await fetch(`${origin}/healthz`)).text()).toBe('ok')
    const answer = await fetch(`${origin}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signer.mint({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 })}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'cookrew/DeepSeek-V4.1-Flash-HS', stream: true, max_tokens: 16, messages: [{ role: 'user', content: 'hello there' }] })
    })
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe('data: {"key":true}\n\n')
    expect(tokenSeen).toBe(TOKEN)
    expect(statSync(path.join(dir, 'state', 'sub-keys.json')).mode & 0o777).toBe(0o600)
    expect(statSync(path.join(dir, 'state', 'ledger.json')).mode & 0o777).toBe(0o600)
    expect(statSync(path.join(dir, 'state')).mode & 0o777).toBe(0o700)
    child.kill('SIGTERM')
    expect(await exited).toBe(0)
    for (const secret of [TOKEN, SUB_KEY, 'hello there']) expect(output).not.toContain(secret)
    expect(output).toContain('"user":"ada"')
  }, 30_000)
})
