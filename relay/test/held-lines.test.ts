import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createCanvasRelay, type CanvasRelay } from '../src/canvas'
import type { CanvasGate, RelayCaller } from '../src/gate'
import { retiredDigest } from '../src/gate-pass'
import { createKeyRing, type KeyRing } from '../src/keys'
import { PASS_SKEW_MS } from '../src/pass'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, holdDownlink, holdUplink, until, type HeldStream, type HeldUplink } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * A LINE IS ONLY AS GOOD AS THE PASS IT IS HELD ON — AND SO IS AN ANSWER IN
 * FLIGHT. A desktop's line lasts for hours and a caller's stream for as long
 * as it is read, but a pass is checked once, at the door. So the relay asks
 * its gate again, on a clock, about every line it holds and every exchange it
 * carries, and ends the ones whose pass no longer stands: revoked, run out,
 * its account deleted, its key withdrawn, or the revocation list too old to
 * believe. Both halves of a line end, so the desktop learns and redials.
 *
 * A gate that cannot answer that question (the registry's own sessionGate) is
 * never asked, and nothing it holds is ended for it.
 */

const signer = makeSigner('held-key')
const RECHECK_MS = 25
const doc: { revoked: string[]; retired: string[]; up: boolean; complete: boolean } = { revoked: [], retired: [], up: true, complete: true }
let ringNow = Date.now()
let dir: string
let tls: TestTls
let keys: KeyRing
let server: RelayServer
let at: RelayAddresses

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-held-'))
  tls = makeTestTls(dir)
  keys = createKeyRing({
    pinned: [signer.jwk],
    keysUrl: 'https://keys.example/v2/keys',
    pollMs: 60_000,
    maxStaleMs: 120_000,
    // The registry's relay feed (GET /v2/relay/keys), read as the server reads it.
    requireFeed: true,
    now: () => ringNow,
    fetch: (async () => {
      if (!doc.up) throw new Error('registry unreachable')
      const body = doc.complete
        ? { keys: [signer.jwk], revoked: doc.revoked, complete: true, windowMs: 780_000, at: ringNow, retired: doc.retired }
        : { keys: [], revoked: doc.revoked, complete: false, windowMs: 780_000, at: ringNow }
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
  })
  server = createRelayServer({ config: testConfig(dir, tls, [signer.jwk]), version: 'held-test', keys, recheckMs: RECHECK_MS })
  at = await server.start()
  expect(await keys.refresh()).toBe(true)
})

afterAll(async () => {
  await server?.stop()
  rmSync(dir, { recursive: true, force: true })
})

/** Put the registry's list back as it was, and the ring's clock with it. */
const restore = async (): Promise<void> => {
  doc.revoked = []
  doc.retired = []
  doc.up = true
  doc.complete = true
  ringNow = Math.max(ringNow, Date.now())
  await keys.refresh()
}

interface Line {
  readonly down: HeldStream
  readonly up: HeldUplink
  readonly close: () => void
}

/** A desktop's line, both halves, held on one line pass. */
async function holdLine(pass: string): Promise<Line> {
  // One line per desktop: the last test's must be gone before this one can be claimed.
  await until(() => server.relay.stats().links === 0, 'the last line to close')
  const auth = { authorization: `Bearer ${pass}` }
  const down = holdDownlink(at.https.port, `/v2/canvas/link/${DESKTOP}`, { ...auth, accept: 'application/x-ndjson' }, tls.ca)
  await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'ready'), 'the line to be ready')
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

const linesHeld = (): number => server.relay.stats().links

const ended = async (line: Line, why: string): Promise<void> => {
  await until(() => line.down.ended() && line.up.ended() && linesHeld() === 0, why, 4_000)
}

/** Still held after several rechecks. */
const stillHeld = async (line: Line): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, RECHECK_MS * 6))
  expect(line.down.ended()).toBe(false)
  expect(linesHeld()).toBe(1)
}

describe('a held line', () => {
  it('stays while its pass stands', async () => {
    const line = await holdLine(signer.mint({ role: 'line' }))
    try {
      await stillHeld(line)
    } finally {
      line.close()
      await until(() => linesHeld() === 0, 'the line to close')
    }
  })

  it('ends, both halves, once its sitting is revoked', async () => {
    const line = await holdLine(signer.mint({ role: 'line', sid: 'held-sitting' }))
    try {
      await stillHeld(line)
      doc.revoked = ['held-sitting']
      await keys.refresh()
      await ended(line, 'the revoked line to end')
    } finally {
      line.close()
      await restore()
    }
  })

  it('ends once its device is revoked, and when it was seen is forgotten', async () => {
    const line = await holdLine(signer.mint({ role: 'line' }))
    try {
      expect(server.relay.seenAt('owner', DESKTOP)).not.toBeNull()
      doc.revoked = [DESKTOP]
      await keys.refresh()
      await ended(line, 'the revoked device’s line to end')
      // A deleted account is published as its devices taken back: its lines' sightings go with them.
      await until(() => server.relay.seenAt('owner', DESKTOP) === null, 'the sighting to be forgotten')
    } finally {
      line.close()
      await restore()
    }
  })

  it('ends when the registry says its feed is incomplete, and none is let in until a whole one comes', async () => {
    const line = await holdLine(signer.mint({ role: 'line' }))
    try {
      doc.complete = false
      ringNow += 1000
      expect(await keys.refresh()).toBe(false)
      await ended(line, 'the line to end on an incomplete feed')
      const refused = await ask('https', at.https.port, `/v2/canvas/link/${DESKTOP}`, {
        ca: tls.ca,
        headers: { authorization: `Bearer ${signer.mint({ role: 'line' })}` }
      })
      expect(refused.status).toBe(401)
    } finally {
      line.close()
      await restore()
    }
  })

  it('ends once its pass runs out, skew and all', async () => {
    const now = Date.now()
    // In date by 1.5 s when it is shown, counting the skew the relay forgives.
    const line = await holdLine(signer.mint({ role: 'line', iat: now - 600_000, exp: now - PASS_SKEW_MS + 1_500 }))
    try {
      await ended(line, 'the run-out line to end')
    } finally {
      line.close()
    }
  })

  it('ends once its account is deleted', async () => {
    const line = await holdLine(signer.mint({ role: 'line', sub: 'leaving' }))
    try {
      doc.retired = [retiredDigest('leaving')]
      await keys.refresh()
      await ended(line, 'the deleted account’s line to end')
      // And the account cannot open another.
      const again = await ask('https', at.https.port, `/v2/canvas/link/${DESKTOP}`, {
        ca: tls.ca,
        headers: { authorization: `Bearer ${signer.mint({ role: 'line', sub: 'leaving' })}` }
      })
      expect(again.status).toBe(401)
    } finally {
      line.close()
      await restore()
    }
  })

  it('ends while the revocation list is too old to believe, and none is let in until it is not', async () => {
    const line = await holdLine(signer.mint({ role: 'line' }))
    try {
      doc.up = false
      ringNow += 120_001
      await ended(line, 'the line to end on a stale list')
      const refused = await ask('https', at.https.port, `/v2/canvas/link/${DESKTOP}`, {
        ca: tls.ca,
        headers: { authorization: `Bearer ${signer.mint({ role: 'line' })}` }
      })
      expect(refused.status).toBe(401)
    } finally {
      line.close()
      await restore()
    }
    const back = await holdLine(signer.mint({ role: 'line' }))
    try {
      await stillHeld(back)
    } finally {
      back.close()
      await until(() => linesHeld() === 0, 'the line to close')
    }
  })
})

describe('an answer in flight', () => {
  it('is cut once its caller’s pass is revoked, and the line it rode stays', async () => {
    const line = await holdLine(signer.mint({ role: 'line' }))
    try {
      let done = false
      const answered = ask('https', at.https.port, `/api/m/${DESKTOP}/~seal/down?s=held`, {
        ca: tls.ca,
        headers: { [RELAY_SESSION_HEADER]: signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone', sid: 'caller-sitting' }) }
      }).then((answer) => {
        done = true
        return answer
      })
      await until(() => line.down.lines.some((one) => decodeFrame(one)?.t === 'open'), 'the open frame')
      const open = line.down.lines.map((one) => decodeFrame(one)).find((frame) => frame?.t === 'open') as { id: string }
      line.up.write(encodeFrame({ t: 'head', id: open.id, status: 200, headers: { 'content-type': 'application/octet-stream' } }))
      line.up.write(encodeFrame({ t: 'chunk', id: open.id, data: Buffer.from('record-1').toString('base64') }))
      await new Promise((resolve) => setTimeout(resolve, RECHECK_MS * 6))
      expect(done).toBe(false)
      doc.revoked = ['caller-sitting']
      await keys.refresh()
      const answer = await answered
      expect(answer.status).toBe(200)
      expect(answer.body).toBe('record-1')
      await stillHeld(line)
    } finally {
      line.close()
      await restore()
    }
  })
})

describe('a gate that cannot be asked again (the registry’s)', () => {
  const caller: RelayCaller = { account: 'owner', tokenDevice: DESKTOP, device: { id: DESKTOP, name: 'This Mac' }, machines: [DESKTOP, PHONE] }
  let plain: Server
  let relay: CanvasRelay
  let port: number
  const verdict = { standing: true }

  const mount = (gate: CanvasGate): Promise<void> => {
    relay = createCanvasRelay({ gate, recheckMs: RECHECK_MS })
    plain = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://relay.invalid')
      if (!relay.handle(request, response, url.pathname.split('/').filter(Boolean), url)) response.writeHead(404).end()
    })
    return new Promise((resolve) => plain.listen(0, '127.0.0.1', () => {
      port = (plain.address() as AddressInfo).port
      resolve()
    }))
  }

  const unmount = (): Promise<void> => {
    relay.stop()
    plain.closeAllConnections()
    return new Promise((resolve) => plain.close(() => resolve()))
  }

  /** A downlink over plain http, held until the test lets go. */
  const holdPlain = (): { response: Promise<IncomingMessage>; ended: () => boolean; close: () => void } => {
    let over = false
    const sent = httpRequest({ host: '127.0.0.1', port, path: `/v2/canvas/link/${DESKTOP}`, headers: { authorization: 'Bearer x' } })
    const response = new Promise<IncomingMessage>((resolve) =>
      sent.on('response', (answer) => {
        answer.resume()
        answer.on('end', () => void (over = true))
        answer.on('close', () => void (over = true))
        resolve(answer)
      })
    )
    sent.on('error', () => void (over = true))
    sent.end()
    return { response, ended: () => over, close: () => sent.destroy() }
  }

  const gateOf = (stillValid?: (held: RelayCaller) => boolean): CanvasGate => ({
    line: () => caller,
    caller: () => caller,
    isRetired: () => false,
    consoleOrigin: null,
    ...(stillValid === undefined ? {} : { stillValid })
  })

  it('is never asked, and the line it let in is held as it always was', async () => {
    await mount(gateOf())
    const down = holdPlain()
    try {
      expect((await down.response).statusCode).toBe(200)
      await until(() => relay.stats().links === 1, 'the line')
      await new Promise((resolve) => setTimeout(resolve, RECHECK_MS * 6))
      expect(relay.recheck()).toBe(0)
      expect(down.ended()).toBe(false)
      expect(relay.stats().links).toBe(1)
    } finally {
      down.close()
      await unmount()
    }
  })

  it('that can be asked ends the line once it says no', async () => {
    verdict.standing = true
    await mount(gateOf(() => verdict.standing))
    const down = holdPlain()
    try {
      await down.response
      await until(() => relay.stats().links === 1, 'the line')
      verdict.standing = false
      await until(() => down.ended() && relay.stats().links === 0, 'the line to end')
    } finally {
      down.close()
      await unmount()
    }
  })
})
