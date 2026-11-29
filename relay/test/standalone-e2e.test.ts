import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loopbackDialer } from '../../src/main/canvas-bridge'
import { createCanvasRelay, type CanvasRelay } from '../../src/main/canvas-relay'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { bodyServer, listenOn, type Listening } from '../../tests/support/canvas-world'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, until } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { rawTestConfig } from './support/relay-config'
import { buildBundle, freePort, runBundle, startBundle, type Running } from './support/bundle'

/**
 * THE RELAY ON ITS OWN, END TO END.
 *
 * The built bundle, as its own process, with one registry key pinned in its
 * config and no registry anywhere. The Mac's own relay code
 * (src/main/canvas-relay.ts — the line, the uplink pacing and the bridge,
 * exactly as the app runs them) dials it over real TLS with a line pass where
 * it would have held its session; a phone calls the Mac's API through it with
 * a caller pass. What crosses must arrive whole, both ways.
 */

const BIG = randomBytes(300_000)
const signer = makeSigner('e2e-key')
let dir: string
let tls: TestTls
let relay: Running
let port: number
let healthPort: number
let configFile: string
let bundle: string
let mac: Listening
let macRelay: CanvasRelay | null = null
const priorCa = https.globalAgent.options.ca

const phone = (route: string, init: { method?: string; body?: string; pass?: string } = {}) =>
  ask('https', port, `/api/m/${DESKTOP}/api${route}`, {
    ca: tls.ca,
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(init.body === undefined ? {} : { body: init.body, headers: { 'content-type': 'application/json' } }),
    headers: {
      [RELAY_SESSION_HEADER]: init.pass ?? signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' }),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
    }
  })

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-e2e-'))
  tls = makeTestTls(dir)
  bundle = buildBundle(path.join(dir, 'dist'))
  healthPort = await freePort()
  configFile = path.join(dir, 'relay.json')
  // The Mac's API in the clear, as a relay the owner runs and trusts may carry it: by default
  // a standalone relay carries the sealed session only (sealed-only.test.ts).
  writeFileSync(
    configFile,
    JSON.stringify(
      rawTestConfig(dir, tls, [signer.jwk], { listen: { https: '127.0.0.1:0', http: null, health: `127.0.0.1:${healthPort}` }, plaintextRoutes: true })
    )
  )
  relay = startBundle(bundle, ['up', '--config', configFile])
  await until(() => /listening \{/.test(relay.output()), 'the relay to listen', 15_000)
  port = (JSON.parse(/listening (\{.*\})/.exec(relay.output())![1]) as { https: { port: number } }).https.port
  // The Mac's transport is node's https with its global agent: it trusts this run's root.
  https.globalAgent.options.ca = tls.ca
  mac = await listenOn(bodyServer(BIG))
}, 60_000)

afterAll(async () => {
  macRelay?.stop()
  https.globalAgent.options.ca = priorCa
  await mac?.close()
  relay?.child.kill('SIGTERM')
  await relay?.exited
  rmSync(dir, { recursive: true, force: true })
})

describe('a standalone relay, a pinned key, the Mac’s own line', () => {
  it('holds the line the Mac opens with a line pass', async () => {
    macRelay = createCanvasRelay({
      origin: () => `https://localhost:${port}`,
      credential: () => ({ token: signer.mint({ role: 'line' }), deviceId: DESKTOP }),
      dial: loopbackDialer(Number(new URL(mac.origin).port))
    })
    macRelay.start()
    await until(() => macRelay!.link.held(), 'the Mac to hold its line', 15_000)
    expect(macRelay.link.name()).toBe(`@owner/desktop/${DESKTOP}`)
  }, 20_000)

  it('carries a phone’s request to the Mac and its answer back', async () => {
    const answer = await phone('/hello')
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ ok: true })
  })

  it('carries a large answer whole, paced by the relay’s receipts', async () => {
    const answer = await new Promise<Buffer>((resolve, reject) => {
      const sent = https.request(
        {
          host: '127.0.0.1',
          port,
          servername: 'localhost',
          ca: tls.ca,
          path: `/api/m/${DESKTOP}/api/big`,
          headers: { [RELAY_SESSION_HEADER]: signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' }) },
          agent: false
        },
        (response) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(chunk))
          response.on('end', () => resolve(Buffer.concat(chunks)))
          response.on('error', reject)
        }
      )
      sent.on('error', reject)
      sent.end()
    })
    expect(answer.equals(BIG)).toBe(true)
    await until(() => macRelay!.link.paced(), 'receipts to pace the line')
  }, 20_000)

  it('carries a body up', async () => {
    const answer = await phone('/echo', { method: 'POST', body: JSON.stringify({ hello: 'mac' }) })
    expect(answer.status).toBe(200)
  })

  it('refuses a phone whose pass this relay cannot verify, or that is for another relay', async () => {
    const stranger = makeSigner('e2e-key')
    expect((await phone('/hello', { pass: stranger.mint({ role: 'caller', dev: PHONE, dn: 'x' }) })).status).toBe(401)
    expect((await phone('/hello', { pass: signer.mint({ role: 'caller', dev: PHONE, dn: 'x', aud: 'relay:other' }) })).status).toBe(401)
  })

  it('shows the line and the traffic in its metrics, and says healthy', async () => {
    expect(runBundle(bundle, ['--health', '--config', configFile]).status).toBe(0)
    const metrics = JSON.parse((await ask('http', healthPort, '/metrics')).body) as {
      relay: { links: number; opened: number; bytesDown: number }
      passes: { accepted: { line: number; caller: number }; refused: Record<string, number> }
    }
    expect(metrics.relay.links).toBe(1)
    expect(metrics.relay.opened).toBeGreaterThanOrEqual(3)
    expect(metrics.relay.bytesDown).toBeGreaterThan(BIG.byteLength)
    expect(metrics.passes.accepted.line).toBeGreaterThanOrEqual(2)
    expect(metrics.passes.refused).toMatchObject({ bad_signature: 1, wrong_audience: 1 })
  })

  it('ends the Mac’s line when it stops, so the Mac learns', async () => {
    relay.child.kill('SIGTERM')
    // On Windows SIGTERM ends the process outright (no exit code of its own); the Mac must still learn.
    if (process.platform === 'win32') await relay.exited
    else expect(await relay.exited).toBe(0)
    await until(() => !macRelay!.link.held(), 'the Mac to notice its line ended', 10_000)
  }, 20_000)
})
