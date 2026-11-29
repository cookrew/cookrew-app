import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, holdDownlink, holdUplink, until } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * THE RELAY AS A PROGRAM'S SERVER: real TLS with a certificate made for this
 * run, a desktop's line opened with a line pass, one caller's request carried
 * down it and answered, the health and metrics a supervisor reads, a
 * certificate renewed under a running server, and a clean stop.
 */

const signer = makeSigner('server-key')
let dir: string
let tls: TestTls
let server: RelayServer
let at: RelayAddresses

const linePass = (): string => signer.mint({ role: 'line' })
const callerPass = (): string => signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' })

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-server-'))
  tls = makeTestTls(dir)
  server = createRelayServer({ config: testConfig(dir, tls, [signer.jwk]), version: '9.9.9-test' })
  at = await server.start()
})

afterAll(async () => {
  await server?.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('the public listeners', () => {
  it('answer GET /v1/health over TLS with the version', async () => {
    const answer = await ask('https', at.https.port, '/v1/health', { ca: tls.ca })
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ ok: true, version: '9.9.9-test' })
  })

  it('send plain http to the same path on the public origin', async () => {
    const answer = await ask('http', at.http!.port, '/v2/canvas/link/x?acks=1')
    expect(answer.status).toBe(301)
    expect(answer.headers.location).toBe('https://localhost/v2/canvas/link/x?acks=1')
  })

  it('answer nothing that is not the relay’s', async () => {
    const answer = await ask('https', at.https.port, '/v2/me', { ca: tls.ca })
    expect(answer.status).toBe(404)
    expect((await ask('https', at.https.port, '/metrics', { ca: tls.ca })).status).toBe(404)
  })
})

describe('a line and a caller', () => {
  it('carries one request down a desktop’s line and its answer back', async () => {
    const auth = { authorization: `Bearer ${linePass()}` }
    const down = holdDownlink(at.https.port, `/v2/canvas/link/${DESKTOP}`, { ...auth, accept: 'application/x-ndjson' }, tls.ca)
    let up: ReturnType<typeof holdUplink> | null = null
    try {
      await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'ready'), 'ready')
      expect(decodeFrame(down.lines[0])).toMatchObject({ t: 'ready', name: `@owner/desktop/${DESKTOP}` })
      up = holdUplink(at.https.port, `/v2/canvas/link/${DESKTOP}`, auth, tls.ca)
      await new Promise((resolve) => setTimeout(resolve, 50))
      // A sealed route: the plain API is not this relay's to carry (sealed-only.test.ts).
      const answered = ask('https', at.https.port, `/api/m/${DESKTOP}/~seal/hello?x=1`, {
        ca: tls.ca,
        headers: { [RELAY_SESSION_HEADER]: callerPass() }
      })
      await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'open'), 'the open frame')
      const open = down.lines.map((line) => decodeFrame(line)).find((frame) => frame?.t === 'open')
      expect(open).toMatchObject({ t: 'open', method: 'GET', path: '/~seal/hello?x=1' })
      const id = (open as { id: string }).id
      up.write(encodeFrame({ t: 'head', id, status: 200, headers: { 'content-type': 'application/json' } }))
      up.write(encodeFrame({ t: 'chunk', id, data: Buffer.from('{"hello":"phone"}').toString('base64') }))
      up.write(encodeFrame({ t: 'end', id }))
      const answer = await answered
      expect(answer.status).toBe(200)
      expect(JSON.parse(answer.body)).toEqual({ hello: 'phone' })
      expect(server.relay.stats()).toMatchObject({ links: 1, opened: 1 })
    } finally {
      up?.close()
      down.close()
    }
    await until(() => server.relay.stats().links === 0, 'the line to close')
  })

  it('refuses a caller without a pass, and a line opened with a caller’s pass', async () => {
    const bare = await ask('https', at.https.port, `/api/m/${DESKTOP}/api/hello`, { ca: tls.ca })
    expect(bare.status).toBe(401)
    expect(JSON.parse(bare.body)).toEqual({ error: 'unauthenticated', message: 'Sign in to see this.' })
    const wrong = await ask('https', at.https.port, `/v2/canvas/link/${DESKTOP}`, {
      ca: tls.ca,
      headers: { authorization: `Bearer ${callerPass()}` }
    })
    expect(wrong.status).toBe(401)
  })

  it('answers a caller with a pass but no line as a machine not holding one', async () => {
    const answer = await ask('https', at.https.port, `/api/m/${DESKTOP}/~seal/hello`, {
      ca: tls.ca,
      headers: { [RELAY_SESSION_HEADER]: callerPass() }
    })
    expect(answer.status).toBe(503)
    expect(JSON.parse(answer.body)).toMatchObject({ error: 'no_link' })
  })
})

describe('health and metrics, on loopback', () => {
  it('say healthy, with the version', async () => {
    const answer = await ask('http', at.health.port, '/health')
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toMatchObject({ ok: true, version: '9.9.9-test' })
  })

  it('count lines, passes, keys, clock skew and the certificate’s end', async () => {
    const metrics = JSON.parse((await ask('http', at.health.port, '/metrics')).body) as Record<string, Record<string, unknown>>
    expect(metrics.node).toEqual({ id: 'relay-test', name: 'Test Relay' })
    expect(metrics.relay).toMatchObject({ links: 0, opened: 1, closed: 1 })
    expect(metrics.passes.accepted).toMatchObject({ line: 2, caller: 2 })
    expect(metrics.passes.refused).toMatchObject({ wrong_role: 1 })
    expect(typeof metrics.passes.lastAcceptedAgeMs).toBe('number')
    expect(metrics.keys).toMatchObject({ pinned: 1, fetched: 0, skewMs: null })
    expect(Date.parse(String(metrics.tls.notAfter))).toBeGreaterThan(Date.now())
    expect(metrics.uptimeS).toBeGreaterThanOrEqual(0)
  })

  it('are not served on the public listener', async () => {
    expect((await ask('https', at.https.port, '/health', { ca: tls.ca })).status).toBe(404)
  })
})

describe('a renewed certificate', () => {
  it('is served to new connections after a reload, without a restart', async () => {
    expect((await ask('https', at.https.port, '/v1/health', { ca: tls.ca })).serial).toBe('01')
    tls.issue(2)
    expect(server.reloadTls()).toEqual({ ok: true })
    expect((await ask('https', at.https.port, '/v1/health', { ca: tls.ca })).serial).toBe('02')
  })

  it('that is broken is refused, and the one before it kept', async () => {
    writeFileSync(tls.certFile, 'not a certificate')
    const reload = server.reloadTls()
    expect(reload.ok).toBe(false)
    expect((await ask('https', at.https.port, '/v1/health', { ca: tls.ca })).serial).toBe('02')
    const metrics = JSON.parse((await ask('http', at.health.port, '/metrics')).body) as { tls: { reloads: number; lastReloadError: string | null } }
    expect(metrics.tls.reloads).toBe(1)
    expect(metrics.tls.lastReloadError).toMatch(/certificate|PEM|key/i)
    tls.issue(3)
    expect(server.reloadTls()).toEqual({ ok: true })
  })
})

describe('stopping', () => {
  it('ends the lines it holds, closes every listener and resolves', async () => {
    const own = mkdtempSync(path.join(tmpdir(), 'relay-stop-'))
    const ownTls = makeTestTls(own)
    const stopping = createRelayServer({ config: testConfig(own, ownTls, [signer.jwk]), version: 'stop-test' })
    const where = await stopping.start()
    const down = holdDownlink(where.https.port, `/v2/canvas/link/${DESKTOP}`, { authorization: `Bearer ${linePass()}` }, ownTls.ca)
    try {
      await until(() => down.lines.length > 0, 'ready')
      await stopping.stop()
      await until(() => down.ended(), 'the line to end')
      await expect(ask('https', where.https.port, '/v1/health', { ca: ownTls.ca })).rejects.toThrow(/ECONNREFUSED/)
      await expect(ask('http', where.health.port, '/health')).rejects.toThrow(/ECONNREFUSED/)
    } finally {
      down.close()
      rmSync(own, { recursive: true, force: true })
    }
  })

  it('says plainly why it cannot listen', async () => {
    const own = mkdtempSync(path.join(tmpdir(), 'relay-busy-'))
    const ownTls = makeTestTls(own)
    const config = testConfig(own, ownTls, [signer.jwk], { listen: { https: `127.0.0.1:${at.https.port}`, http: null, health: '127.0.0.1:0' } })
    const clash = createRelayServer({ config, version: 'busy' })
    try {
      await expect(clash.start()).rejects.toThrow(/listen\.https.*EADDRINUSE/)
    } finally {
      await clash.stop()
      rmSync(own, { recursive: true, force: true })
    }
  })
})
