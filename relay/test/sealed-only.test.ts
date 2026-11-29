import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { RELAY_MACHINE_HEADER, RELAY_ROUTE_HEADER, RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, holdDownlink, holdUplink, until, type HeldStream, type HeldUplink } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * A RELAY OF ITS OWN CARRIES ONLY WHAT IT CANNOT READ.
 *
 * The standalone relay runs on a box somebody else may operate (a node in
 * another country), and TLS ends there: whatever crosses in the clear, it
 * could read — a canvas, and the credential a caller shows its machine. So by
 * default it carries a machine's SEALED session (`~seal/…`) and nothing else:
 * the machine's plain API (`api/…`) is refused with the very word a machine
 * that is sealed-only uses (403 `sealed-only`), which the console already
 * answers by sealing and asking again. The refusal comes after the caller's
 * pass is checked, so a stranger learns nothing, and before the line is
 * touched, so not a byte of a plain request reaches the machine.
 *
 * `plaintextRoutes: true` is the operator saying this box is their own.
 */

const signer = makeSigner('sealed-key')
const callerPass = (): string => signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' })
const dirs: string[] = []
const servers: RelayServer[] = []

interface Relay {
  readonly server: RelayServer
  readonly at: RelayAddresses
  readonly tls: TestTls
}

async function relayWith(over: Record<string, unknown> = {}): Promise<Relay> {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-sealed-'))
  dirs.push(dir)
  const tls = makeTestTls(dir)
  const server = createRelayServer({ config: testConfig(dir, tls, [signer.jwk], over), version: 'sealed-test' })
  servers.push(server)
  return { server, at: await server.start(), tls }
}

let sealed: Relay
let open: Relay

beforeAll(async () => {
  ;[sealed, open] = await Promise.all([relayWith(), relayWith({ plaintextRoutes: true })])
})

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()))
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

interface Line {
  readonly down: HeldStream
  readonly up: HeldUplink
  readonly close: () => void
}

async function holdLine(relay: Relay): Promise<Line> {
  // One line per desktop: the last test's must be gone before this one can be claimed.
  await until(() => relay.server.relay.stats().links === 0, 'the last line to close')
  const auth = { authorization: `Bearer ${signer.mint({ role: 'line' })}` }
  const down = holdDownlink(relay.at.https.port, `/v2/canvas/link/${DESKTOP}`, { ...auth, accept: 'application/x-ndjson' }, relay.tls.ca)
  await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'ready'), 'ready')
  const up = holdUplink(relay.at.https.port, `/v2/canvas/link/${DESKTOP}`, auth, relay.tls.ca)
  await new Promise((resolve) => setTimeout(resolve, 50))
  return {
    down,
    up,
    close: () => {
      up.close()
      down.close()
    }
  }
}

/** Ask through the line, answer as the machine would, and read what the caller got. */
async function carried(relay: Relay, line: Line, route: string): Promise<{ status: number; body: string; path: unknown }> {
  const before = line.down.lines.length
  const answered = ask('https', relay.at.https.port, `/api/m/${DESKTOP}/${route}`, { ca: relay.tls.ca, headers: { [RELAY_SESSION_HEADER]: callerPass() } })
  await until(() => line.down.lines.slice(before).some((one) => decodeFrame(one)?.t === 'open'), 'the open frame')
  const frame = line.down.lines.slice(before).map((one) => decodeFrame(one)).find((one) => one?.t === 'open') as { id: string; path: string }
  line.up.write(encodeFrame({ t: 'head', id: frame.id, status: 200, headers: { 'content-type': 'application/octet-stream' } }))
  line.up.write(encodeFrame({ t: 'chunk', id: frame.id, data: Buffer.from('sealed-bytes').toString('base64') }))
  line.up.write(encodeFrame({ t: 'end', id: frame.id }))
  const answer = await answered
  return { status: answer.status, body: answer.body, path: frame.path }
}

describe('a standalone relay, by default', () => {
  it('carries a machine’s sealed session', async () => {
    const line = await holdLine(sealed)
    try {
      expect(await carried(sealed, line, '~seal/hello')).toEqual({ status: 200, body: 'sealed-bytes', path: '/~seal/hello' })
      expect(await carried(sealed, line, '~seal/down?s=abc&from=0')).toMatchObject({ status: 200, path: '/~seal/down?s=abc&from=0' })
    } finally {
      line.close()
    }
  })

  it('refuses a machine’s plain API with 403 sealed-only, and the line never sees it', async () => {
    const line = await holdLine(sealed)
    try {
      const before = line.down.lines.length
      const answer = await ask('https', sealed.at.https.port, `/api/m/${DESKTOP}/api/fleet`, {
        ca: sealed.tls.ca,
        headers: { [RELAY_SESSION_HEADER]: callerPass(), authorization: 'Bearer the-machines-own-token' }
      })
      expect(answer.status).toBe(403)
      expect(JSON.parse(answer.body)).toMatchObject({ error: 'sealed-only' })
      expect(answer.headers['cache-control']).toBe('private, no-store')
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(line.down.lines.slice(before).map((one) => decodeFrame(one)?.t)).not.toContain('open')
    } finally {
      line.close()
    }
  })

  it('refuses it at the one address too', async () => {
    const answer = await ask('https', sealed.at.https.port, '/api/m', {
      ca: sealed.tls.ca,
      headers: { [RELAY_SESSION_HEADER]: callerPass(), [RELAY_MACHINE_HEADER]: DESKTOP, [RELAY_ROUTE_HEADER]: 'api/fleet' }
    })
    expect(answer.status).toBe(403)
    expect(JSON.parse(answer.body)).toMatchObject({ error: 'sealed-only' })
  })

  it('says nothing about it to someone without a pass, nor about a machine not theirs', async () => {
    const bare = await ask('https', sealed.at.https.port, `/api/m/${DESKTOP}/api/fleet`, { ca: sealed.tls.ca })
    expect(bare.status).toBe(401)
    const notTheirs = await ask('https', sealed.at.https.port, '/api/m/33333333-4444-4555-8666-777777777777/api/fleet', {
      ca: sealed.tls.ca,
      headers: { [RELAY_SESSION_HEADER]: callerPass() }
    })
    expect(notTheirs.status).toBe(404)
  })

  it('refuses the plain API whether or not the machine holds a line', async () => {
    await until(() => sealed.server.relay.stats().links === 0, 'no line to be held')
    const answer = await ask('https', sealed.at.https.port, `/api/m/${DESKTOP}/api/fleet`, {
      ca: sealed.tls.ca,
      headers: { [RELAY_SESSION_HEADER]: callerPass() }
    })
    expect(answer.status).toBe(403)
    // …while a sealed route to a machine with no line is the usual 503.
    const sealedRoute = await ask('https', sealed.at.https.port, `/api/m/${DESKTOP}/~seal/hello`, {
      ca: sealed.tls.ca,
      headers: { [RELAY_SESSION_HEADER]: callerPass() }
    })
    expect(sealedRoute.status).toBe(503)
    expect(JSON.parse(sealedRoute.body)).toMatchObject({ error: 'no_link' })
  })
})

describe('a standalone relay with plaintextRoutes: true', () => {
  it('carries the plain API as well', async () => {
    const line = await holdLine(open)
    try {
      expect(await carried(open, line, 'api/fleet')).toMatchObject({ status: 200, path: '/api/fleet' })
      expect(await carried(open, line, '~seal/hello')).toMatchObject({ status: 200, path: '/~seal/hello' })
    } finally {
      line.close()
    }
  })
})
