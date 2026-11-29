import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { GUEST_HEADER, allowedRequestHeaders } from '../src/canvas'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, holdDownlink, holdUplink, until, type HeldStream, type HeldUplink } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * NO GUEST CROSSES A STANDALONE RELAY (S6).
 *
 * Guests at a sandbox are a registry fact: only the registry holds guest
 * lists, so only its gate answers `guestRoom`. A relay of its own admits a
 * pass to the machines the pass lists and to nothing of another account,
 * guest or not; and the guest header is the relay's to write, never the
 * caller's, here as on the registry. Run with plaintext routes on, so a plain
 * room route is refused for who is asking and for nothing else.
 */

const signer = makeSigner('guest-key')
const dirs: string[] = []
let server: RelayServer
let at: RelayAddresses
let tls: TestTls

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-guests-'))
  dirs.push(dir)
  tls = makeTestTls(dir)
  server = createRelayServer({ config: testConfig(dir, tls, [signer.jwk], { plaintextRoutes: true }), version: 'guest-test' })
  at = await server.start()
})

afterAll(async () => {
  await server.stop()
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

interface Line {
  readonly down: HeldStream
  readonly up: HeldUplink
  readonly close: () => void
}

async function holdLine(): Promise<Line> {
  await until(() => server.relay.stats().links === 0, 'the last line to close')
  const auth = { authorization: `Bearer ${signer.mint({ role: 'line' })}` }
  const down = holdDownlink(at.https.port, `/v2/canvas/link/${DESKTOP}`, { ...auth, accept: 'application/x-ndjson' }, tls.ca)
  await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'ready'), 'ready')
  const up = holdUplink(at.https.port, `/v2/canvas/link/${DESKTOP}`, auth, tls.ca)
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

const opens = (line: Line, from: number): { id: string; headers: Record<string, string> }[] =>
  line.down.lines
    .slice(from)
    .map((one) => decodeFrame(one))
    .filter((one): one is NonNullable<typeof one> & { t: 'open'; id: string; headers: Record<string, string> } => one?.t === 'open')

describe('a standalone relay and a guest', () => {
  it('admits no caller of another account to the line, however it names itself', async () => {
    const line = await holdLine()
    try {
      const before = line.down.lines.length
      // A pass of another account, which lists only its own device; and one naming itself a guest.
      const stranger = signer.mint({ role: 'caller', sub: 'ana', dev: randomUUID(), dn: 'Ana phone', mach: [randomUUID()] })
      const asked: Record<string, string>[] = [{}, { [GUEST_HEADER]: 'ana' }]
      for (const headers of asked) {
        const answer = await ask('https', at.https.port, `/api/m/${DESKTOP}/api/room/echo`, {
          ca: tls.ca,
          headers: { [RELAY_SESSION_HEADER]: stranger, ...headers }
        })
        expect(answer.status).toBe(404)
        expect(JSON.parse(answer.body)).toMatchObject({ error: 'not_found' })
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(opens(line, before)).toEqual([])
    } finally {
      line.close()
    }
  })

  it('strips a caller’s guest header from what it carries, and writes none of its own', async () => {
    expect(allowedRequestHeaders({ [GUEST_HEADER]: 'ana', 'x-app': 'y' })).toEqual({ 'x-app': 'y' })
    const line = await holdLine()
    try {
      const before = line.down.lines.length
      const owner = signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' })
      const answered = ask('https', at.https.port, `/api/m/${DESKTOP}/api/room/echo`, {
        ca: tls.ca,
        headers: { [RELAY_SESSION_HEADER]: owner, [GUEST_HEADER]: 'forged' }
      })
      await until(() => opens(line, before).length > 0, 'the open frame')
      const [frame] = opens(line, before)
      expect(frame.headers[GUEST_HEADER]).toBeUndefined()
      line.up.write(encodeFrame({ t: 'head', id: frame.id, status: 200, headers: { 'content-type': 'application/json' } }))
      line.up.write(encodeFrame({ t: 'end', id: frame.id }))
      expect((await answered).status).toBe(200)
    } finally {
      line.close()
    }
  })
})
