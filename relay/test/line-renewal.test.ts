import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decodeFrame, encodeFrame } from '../../src/shared/relay-frame'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createCanvasRelay, RENEW_EVERY_MS, type CanvasRelay } from '../src/canvas'
import type { CanvasGate, RelayCaller } from '../src/gate'
import { createKeyRing, type KeyRing } from '../src/keys'
import { PASS_SKEW_MS } from '../src/pass'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask, holdDownlink, holdUplink, until, type Answer, type HeldStream, type HeldUplink } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * A LINE RENEWS ITS PASS WITHOUT LETTING GO (POST /v2/canvas/link/<device>/pass).
 *
 * A line pass lasts ten minutes and a line lasts for hours. Before this, the
 * pass running out ended the line on the next sweep and the desktop redialled,
 * dropping every answer in flight. Now the desktop shows the pass its line
 * stands on and a later one of its own, and the line is re-seated in place:
 * the same sockets, the same exchanges, a later end.
 *
 * Only the same desktop, on the same sitting, with a later pass. Anything else
 * is refused and the line is left exactly as it stood; a refusal never ends a
 * line. The sweep (canvas.ts · recheck) then asks about the new pass.
 *
 * The clock here is the relay's own (`now`), pushed forward by the test, and
 * sweeps are run by hand (`relay.recheck()`), so a pass running out is a fact
 * the test sets rather than a race it waits on.
 */

const signer = makeSigner('renew-key')
/** A second machine of the account: its passes are for its own line. */
const OTHER_MAC = '2b3c4d5e-6f70-4182-9394-a5b6c7d8e9f0'
const MACHINES = [DESKTOP, OTHER_MAC, PHONE]
const doc: { revoked: string[] } = { revoked: [] }
/** How far the relay's clock runs ahead of the wall's. */
let ahead = 0
const clock = (): number => Date.now() + ahead
const logs: string[] = []
/** Every pass this file minted, so the log can be searched for each. */
const minted: string[] = []
let dir: string
let tls: TestTls
let keys: KeyRing
let server: RelayServer
let at: RelayAddresses

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-renew-'))
  tls = makeTestTls(dir)
  keys = createKeyRing({
    pinned: [signer.jwk],
    keysUrl: 'https://keys.example/v2/relay/keys',
    pollMs: 3_600_000,
    maxStaleMs: 86_400_000,
    requireFeed: true,
    now: clock,
    fetch: (async () =>
      new Response(JSON.stringify({ keys: [signer.jwk], revoked: doc.revoked, complete: true, windowMs: 780_000, at: clock() }), {
        headers: { 'content-type': 'application/json' }
      })) as unknown as typeof fetch
  })
  server = createRelayServer({
    config: testConfig(dir, tls, [signer.jwk]),
    version: 'renew-test',
    keys,
    now: clock,
    // Sweeps are run by hand in this file.
    recheckMs: 3_600_000,
    log: (message) => logs.push(message)
  })
  at = await server.start()
  expect(await keys.refresh()).toBe(true)
})

afterAll(async () => {
  await server?.stop()
  rmSync(dir, { recursive: true, force: true })
})

/** A pass, minted now by the relay's clock, and remembered for the log check. */
const mint = (claims: Record<string, unknown>): string => {
  const now = clock()
  const pass = signer.mint({ mach: MACHINES, iat: now, exp: now + 600_000, ...claims })
  minted.push(pass)
  return pass
}
const linePass = (over: Record<string, unknown> = {}): string => mint({ role: 'line', ...over })
const callerPass = (over: Record<string, unknown> = {}): string => mint({ role: 'caller', dev: PHONE, dn: 'A phone', ...over })

interface Line {
  readonly down: HeldStream
  readonly up: HeldUplink
  readonly close: () => Promise<void>
}

const linesHeld = (): number => server.relay.stats().links

/** A desktop's line, both halves, held on one line pass. */
async function holdLine(pass: string): Promise<Line> {
  await until(() => linesHeld() === 0, 'the last line to close')
  const auth = { authorization: `Bearer ${pass}` }
  const down = holdDownlink(at.https.port, `/v2/canvas/link/${DESKTOP}`, { ...auth, accept: 'application/x-ndjson' }, tls.ca)
  await until(() => down.lines.some((line) => decodeFrame(line)?.t === 'ready'), 'the line to be ready')
  const up = holdUplink(at.https.port, `/v2/canvas/link/${DESKTOP}`, auth, tls.ca)
  await new Promise((resolve) => setTimeout(resolve, 50))
  return {
    down,
    up,
    close: async () => {
      up.close()
      down.close()
      await until(() => linesHeld() === 0, 'the line to close')
    }
  }
}

/**
 * The relay's clock moves on, and the desktop answers a ping as it would have
 * in that time, so the line is not dropped for a pulse the test skipped.
 */
async function later(line: Line, ms: number): Promise<void> {
  ahead += ms
  line.up.write(encodeFrame({ t: 'pong', at: clock() }))
  await new Promise((resolve) => setTimeout(resolve, 30))
}

/** The line, both halves, still there after a sweep. */
const holds = (line: Line): void => {
  expect(server.relay.recheck()).toBe(0)
  expect(line.down.ended()).toBe(false)
  expect(line.up.ended()).toBe(false)
  expect(linesHeld()).toBe(1)
}

const endedOnSweep = async (line: Line): Promise<void> => {
  expect(server.relay.recheck()).toBeGreaterThanOrEqual(1)
  await until(() => line.down.ended() && line.up.ended() && linesHeld() === 0, 'the line to end')
}

/** POST /v2/canvas/link/<device>/pass: the pass the line stands on as the Bearer, the new one in the body. */
const renew = (seated: string, next: unknown, options: { device?: string; body?: string; method?: string } = {}): Promise<Answer> =>
  ask('https', at.https.port, `/v2/canvas/link/${options.device ?? DESKTOP}/pass`, {
    ca: tls.ca,
    method: options.method ?? 'POST',
    headers: { authorization: `Bearer ${seated}`, 'content-type': 'application/json' },
    body: options.body ?? JSON.stringify({ pass: next })
  })

const errorOf = (answer: Answer): unknown => (JSON.parse(answer.body) as { error?: unknown }).error

const expOf = (pass: string): number => (JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8')) as { exp: number }).exp

describe('a line’s pass, renewed in place', () => {
  it('takes a later pass without dropping the line or the answer in flight, and says when it now ends', async () => {
    const sid = randomUUID()
    const old = linePass({ sid, exp: clock() + 30_000 })
    const line = await holdLine(old)
    try {
      const answered = ask('https', at.https.port, `/api/m/${DESKTOP}/~seal/down?s=renew`, {
        ca: tls.ca,
        headers: { [RELAY_SESSION_HEADER]: callerPass() }
      })
      await until(() => line.down.lines.some((one) => decodeFrame(one)?.t === 'open'), 'the open frame')
      const open = line.down.lines.map((one) => decodeFrame(one)).find((frame) => frame?.t === 'open') as { id: string }
      line.up.write(encodeFrame({ t: 'head', id: open.id, status: 200, headers: { 'content-type': 'application/octet-stream' } }))
      line.up.write(encodeFrame({ t: 'chunk', id: open.id, data: Buffer.from('before-').toString('base64') }))
      const before = server.relay.stats()

      const next = linePass({ sid })
      const renewed = await renew(old, next)
      expect(renewed.status).toBe(200)
      expect(JSON.parse(renewed.body)).toEqual({ ok: true, exp: expOf(next) })
      expect(renewed.headers['cache-control']).toBe('private, no-store')

      // The same answer goes on streaming down the same line.
      line.up.write(encodeFrame({ t: 'chunk', id: open.id, data: Buffer.from('after').toString('base64') }))
      line.up.write(encodeFrame({ t: 'end', id: open.id }))
      const answer = await answered
      expect(answer.status).toBe(200)
      expect(answer.body).toBe('before-after')
      holds(line)
      expect(line.down.lines.some((one) => decodeFrame(one)?.t === 'abort')).toBe(false)
      expect(server.relay.stats()).toMatchObject({ links: 1, opened: before.opened, cut: before.cut, renewed: before.renewed + 1 })
    } finally {
      await line.close()
    }
  })

  it('outlives the pass it was opened on, and ends on the sweep after the new one runs out', async () => {
    const sid = randomUUID()
    const start = clock()
    const old = linePass({ sid, exp: start + 1_000 })
    const line = await holdLine(old)
    try {
      expect((await renew(old, linePass({ sid, exp: start + 5_000 }))).status).toBe(200)
      // Past the old pass's end, skew and all: the line stands on the new one.
      await later(line, 1_000 + PASS_SKEW_MS + 100)
      holds(line)
      // Past the new one's.
      await later(line, 5_000)
      await endedOnSweep(line)
    } finally {
      await line.close()
    }
  })

  it('without a renewal, the same clock ends the line at its old pass’s end', async () => {
    const old = linePass({ exp: clock() + 1_000 })
    const line = await holdLine(old)
    try {
      await later(line, 1_000 + PASS_SKEW_MS + 100)
      await endedOnSweep(line)
    } finally {
      await line.close()
    }
  })

  it('answers a renewal already made as made, so a desktop that lost the answer asks again and nothing changes', async () => {
    const sid = randomUUID()
    const old = linePass({ sid, exp: clock() + 60_000 })
    const line = await holdLine(old)
    try {
      const next = linePass({ sid })
      expect((await renew(old, next)).status).toBe(200)
      const counted = server.relay.stats().renewed
      await later(line, RENEW_EVERY_MS)
      const again = await renew(old, next)
      expect(again.status).toBe(200)
      expect(JSON.parse(again.body)).toEqual({ ok: true, exp: expOf(next) })
      expect(server.relay.stats().renewed).toBe(counted)
      holds(line)
    } finally {
      await line.close()
    }
  })
})

describe('a renewal that is not this desktop’s', () => {
  it('is refused to another machine of the account, and to another account, and the line is left as it stood', async () => {
    const sid = randomUUID()
    const start = clock()
    const old = linePass({ sid, exp: start + 1_000 })
    const line = await holdLine(old)
    try {
      // Another Mac's own line pass, on this desktop's address.
      const otherMac = await renew(linePass({ dev: OTHER_MAC, dn: 'Other Mac', sid }), linePass({ dev: OTHER_MAC, sid }))
      expect(otherMac.status).toBe(403)
      expect(errorOf(otherMac)).toBe('not_this_device')
      // Another account's pass for the very same device id: its line would be its own, and it holds none.
      const intruder = await renew(linePass({ sub: 'intruder' }), linePass({ sub: 'intruder' }))
      expect(intruder.status).toBe(409)
      expect(errorOf(intruder)).toBe('no_link')
      // This desktop's own pass, offering another Mac's pass to stand on.
      const swapped = await renew(old, linePass({ dev: OTHER_MAC, sid }))
      expect(swapped.status).toBe(403)
      expect(errorOf(swapped)).toBe('renewal_refused')
      expect(JSON.parse(swapped.body)).not.toHaveProperty('reason')
      await later(line, RENEW_EVERY_MS)
      // …or another account's.
      const stolen = await renew(old, linePass({ sub: 'intruder', sid }))
      expect(stolen.status).toBe(403)
      expect(errorOf(stolen)).toBe('renewal_refused')
      // Still on the old pass: it ends when that runs out.
      await later(line, 1_000 + PASS_SKEW_MS + 100 - RENEW_EVERY_MS)
      await endedOnSweep(line)
    } finally {
      await line.close()
    }
  })

  it('takes no name: a renewed line is still refused a second claim, and another account’s claim is its own line', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    const next = linePass({ sid, exp: clock() + 900_000 })
    let second: HeldStream | null = null
    try {
      expect((await renew(old, next)).status).toBe(200)
      second = holdDownlink(at.https.port, `/v2/canvas/link/${DESKTOP}`, { authorization: `Bearer ${next}` }, tls.ca)
      await until(() => second!.ended(), 'the second claim to be refused')
      expect(second.lines.map((one) => decodeFrame(one))).toContainEqual({ t: 'abort', id: 'x', reason: 'name-taken' })
      holds(line)
    } finally {
      second?.close()
      await line.close()
    }
  })

  it('is refused without a Bearer, and with one for another relay', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    try {
      const bare = await ask('https', at.https.port, `/v2/canvas/link/${DESKTOP}/pass`, {
        ca: tls.ca,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pass: linePass({ sid }) })
      })
      expect(bare.status).toBe(401)
      const elsewhere = await renew(linePass({ sid, aud: 'relay:elsewhere' }), linePass({ sid }))
      expect(elsewhere.status).toBe(401)
      holds(line)
    } finally {
      await line.close()
    }
  })
})

describe('a renewal that fails', () => {
  it('leaves the line on its old pass when the new one is run out, revoked, not later, or not a pass at all', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    try {
      const now = clock()
      const runOut = await renew(old, linePass({ sid, iat: now - 3_600_000, exp: now - PASS_SKEW_MS - 1 }))
      expect(runOut.status).toBe(403)
      expect(errorOf(runOut)).toBe('renewal_refused')
      holds(line)

      await later(line, RENEW_EVERY_MS)
      const revokedJti = randomUUID()
      doc.revoked = [revokedJti]
      await keys.refresh()
      try {
        const revoked = await renew(old, linePass({ sid, jti: revokedJti, exp: clock() + 900_000 }))
        expect(revoked.status).toBe(403)
        holds(line)
      } finally {
        doc.revoked = []
        await keys.refresh()
      }

      await later(line, RENEW_EVERY_MS)
      const sameEnd = await renew(old, linePass({ sid, exp: expOf(old) }))
      expect(sameEnd.status).toBe(403)

      await later(line, RENEW_EVERY_MS)
      const garbage = await renew(old, 'not-a-pass')
      expect(garbage.status).toBe(403)
      expect(errorOf(garbage)).toBe('renewal_refused')

      await later(line, RENEW_EVERY_MS)
      const unreadable = await renew(old, null, { body: 'not json' })
      expect(unreadable.status).toBe(400)
      expect(errorOf(unreadable)).toBe('bad_renewal')

      await later(line, RENEW_EVERY_MS)
      const empty = await renew(old, null, { body: '{}' })
      expect(empty.status).toBe(400)

      await later(line, RENEW_EVERY_MS)
      const huge = await renew(old, null, { body: JSON.stringify({ pass: 'x'.repeat(64 * 1024) }) })
      expect(huge.status).toBe(413)
      holds(line)

      // The old pass is still the seat: it is what renews the line now.
      await later(line, RENEW_EVERY_MS)
      expect((await renew(old, linePass({ sid, exp: clock() + 900_000 }))).status).toBe(200)
      holds(line)
    } finally {
      await line.close()
    }
  })

  it('with the seated pass already run out, is refused, and the line is not dropped by it but ends on the sweep', async () => {
    const sid = randomUUID()
    const start = clock()
    const old = linePass({ sid, exp: start + 1_000 })
    const line = await holdLine(old)
    try {
      await later(line, 1_000 + PASS_SKEW_MS + 100)
      const late = await renew(old, linePass({ sid }))
      expect(late.status).toBe(401)
      expect(errorOf(late)).toBe('unauthenticated')
      // The refusal ended nothing; the sweep does, as it always has.
      expect(line.down.ended()).toBe(false)
      expect(linesHeld()).toBe(1)
      await endedOnSweep(line)
    } finally {
      await line.close()
    }
  })

  it('answers a GET with 405, and a line nobody holds with 409', async () => {
    const lone = await renew(linePass(), linePass())
    expect(lone.status).toBe(409)
    expect(errorOf(lone)).toBe('no_link')
    const old = linePass()
    const line = await holdLine(old)
    try {
      const got = await renew(old, null, { method: 'GET', body: '' })
      expect(got.status).toBe(405)
    } finally {
      await line.close()
    }
  })
})

describe('a renewed line, asked again', () => {
  it('ends on the next sweep once the new pass’s token id is revoked, and not for the old pass’s', async () => {
    const sid = randomUUID()
    const oldJti = randomUUID()
    const newJti = randomUUID()
    const old = linePass({ sid, jti: oldJti })
    const line = await holdLine(old)
    try {
      expect((await renew(old, linePass({ sid, jti: newJti, exp: clock() + 900_000 }))).status).toBe(200)
      doc.revoked = [oldJti]
      await keys.refresh()
      holds(line)
      doc.revoked = [newJti]
      await keys.refresh()
      await endedOnSweep(line)
    } finally {
      doc.revoked = []
      await keys.refresh()
      await line.close()
    }
  })

  it('ends on the next sweep once its sitting is revoked', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    try {
      expect((await renew(old, linePass({ sid, exp: clock() + 900_000 }))).status).toBe(200)
      doc.revoked = [sid]
      await keys.refresh()
      await endedOnSweep(line)
    } finally {
      doc.revoked = []
      await keys.refresh()
      await line.close()
    }
  })
})

describe('how often a line may renew', () => {
  it('is once every 30 s: a busier one is told when to ask again, and the seat is the first renewal’s', async () => {
    expect(RENEW_EVERY_MS).toBe(30_000)
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    try {
      const first = linePass({ sid, exp: clock() + 700_000 })
      expect((await renew(old, first)).status).toBe(200)
      const busy = await renew(first, linePass({ sid, exp: clock() + 800_000 }))
      expect(busy.status).toBe(429)
      expect(errorOf(busy)).toBe('too_many_renewals')
      expect(Number(busy.headers['retry-after'])).toBeGreaterThan(0)
      expect(Number(busy.headers['retry-after'])).toBeLessThanOrEqual(30)
      await later(line, RENEW_EVERY_MS)
      // The first renewal holds the seat: it is the pass that renews next.
      expect((await renew(first, linePass({ sid, exp: clock() + 800_000 }))).status).toBe(200)
      holds(line)
    } finally {
      await line.close()
    }
  })

  it('lets one of two renewals asked at once through', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    try {
      const both = await Promise.all([renew(old, linePass({ sid, exp: clock() + 700_000 })), renew(old, linePass({ sid, exp: clock() + 800_000 }))])
      expect(both.map((one) => one.status).sort()).toEqual([200, 429])
      holds(line)
    } finally {
      await line.close()
    }
  })
})

describe('what is written down', () => {
  it('says a line renewed or was refused, and names no pass, old or new, in any log line', async () => {
    const sid = randomUUID()
    const old = linePass({ sid })
    const line = await holdLine(old)
    const from = logs.length
    try {
      const next = linePass({ sid, exp: clock() + 900_000 })
      expect((await renew(old, next)).status).toBe(200)
      await later(line, RENEW_EVERY_MS)
      expect((await renew(next, linePass({ sid: randomUUID(), exp: clock() + 990_000 }))).status).toBe(403)
    } finally {
      await line.close()
    }
    const said = logs.slice(from)
    expect(said.some((one) => one.includes('renewed its pass'))).toBe(true)
    expect(said.some((one) => one.includes('renewal refused'))).toBe(true)
    const signatures = minted.map((pass) => pass.split('.')[1])
    const bodies = minted.map((pass) => pass.split('.')[0])
    expect(logs.filter((line) => [...signatures, ...bodies].some((part) => line.includes(part)))).toEqual([])
  })
})

describe('a gate that cannot renew (the registry’s)', () => {
  const caller: RelayCaller = { account: 'owner', tokenDevice: DESKTOP, device: { id: DESKTOP, name: 'This Mac' }, machines: [DESKTOP, PHONE] }
  const gate: CanvasGate = { line: () => caller, caller: () => caller, isRetired: () => false, consoleOrigin: null }
  let plain: Server
  let relay: CanvasRelay
  let port: number

  beforeAll(async () => {
    relay = createCanvasRelay({ gate })
    plain = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://relay.invalid')
      if (!relay.handle(request, response, url.pathname.split('/').filter(Boolean), url)) response.writeHead(404).end()
    })
    await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', () => resolve()))
    port = (plain.address() as AddressInfo).port
  })

  afterAll(async () => {
    relay.stop()
    plain.closeAllConnections()
    await new Promise((resolve) => plain.close(() => resolve(undefined)))
  })

  it('has no renewal path at all: it is not the relay’s to answer', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const sent = httpRequest(
        { host: '127.0.0.1', port, method: 'POST', path: `/v2/canvas/link/${DESKTOP}/pass`, headers: { authorization: 'Bearer x', 'content-type': 'application/json' } },
        (answer) => {
          answer.resume()
          resolve(answer.statusCode ?? 0)
        }
      )
      sent.on('error', reject)
      sent.end(JSON.stringify({ pass: 'y' }))
    })
    expect(status).toBe(404)
  })
})
