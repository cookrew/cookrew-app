// WHAT CALLS TO A SERVED DOOR MAY MAKE THE REGISTRY HOLD (registry/src/relay-http.ts): the canvas
// path's bounds, on a registry and doors of this test's own.
import http, { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { IdentityService } from '../registry/src/identity'
import { CALL_BODY_DEADLINE_MS, CALL_HEAD_DEADLINE_MS, createRelayHttp } from '../registry/src/relay-http'
import { BODY_BUDGET, EXCHANGES_PER_LINK, LINE_QUEUE_MAX } from '../relay/src/canvas-policy'
import { decodeFrame, encodeFrame, type RelayFrame } from '../src/shared/relay-frame'

const identity = { assert: () => ({ ok: true as const, sub: 'drej', token: 'tok' }) } as unknown as IdentityService
const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

const until = async (what: () => boolean, why: string): Promise<void> => {
  for (const deadline = Date.now() + 4_000; !what(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > deadline) throw new Error(`timed out waiting for ${why}`)
}

async function registry(limits: Partial<Parameters<typeof createRelayHttp>[0]> = {}) {
  const relay = createRelayHttp({ identity, ...limits })
  const server = createServer({ requestTimeout: 0 }, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://relay.local')
    if (!relay.handle(request, response, url.pathname.split('/').filter(Boolean), url)) response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))))
  const port = (server.address() as AddressInfo).port

  /** A door that hears what it is asked and says what the test has it say. `deaf`: it stops reading its line. */
  const door = async (team: string, { deaf = false } = {}) => {
    const answer = await fetch(`http://127.0.0.1:${port}/v1/relay/ticket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `@drej/${team}`, assertion: {} }) })
    const { ticket } = (await answer.json()) as { ticket: string }
    const heard: RelayFrame[] = []
    const down = http.get({ port, path: `/v1/relay/door?ticket=${ticket}` })
    down.on('error', () => undefined)
    down.on('response', (res) => {
      if (deaf) return void res.pause()
      let held = ''
      res.on('data', (chunk: Buffer) => {
        const lines = `${held}${chunk}`.split('\n')
        held = lines.pop() ?? ''
        heard.push(...lines.flatMap((line) => decodeFrame(line) ?? []))
      })
    })
    await until(() => relay.hub.has(`@drej/${team}`), 'the door')
    const up = http.request({ port, method: 'POST', path: `/v1/relay/uplink?ticket=${ticket}` })
    up.on('error', () => undefined)
    up.write('\n')
    return { heard, says: (frame: RelayFrame): boolean => up.write(`${encodeFrame(frame)}\n`), asks: () => heard.filter((frame) => frame.t === 'open'), taken: (n: number) => until(() => heard.filter((frame) => frame.t === 'open').length === n, `the door asked ${n} times`) }
  }

  /** A call whose request is written as the test likes; `status` is 0 when it was cut off. */
  const call = (team: string, { method = 'POST', headers = {} } = {}) => {
    const request = http.request({ port, method: 'POST', path: `/v1/relay/call/${encodeURIComponent('@drej')}/${team}`, headers: { 'x-relay-op': Buffer.from(JSON.stringify({ id: 'c1', method, path: '/ask', headers })).toString('base64url') } })
    let said = ''
    const status = new Promise<number>((resolve) => {
      request.on('error', () => resolve(0))
      request.on('response', (res) => {
        res.on('data', (chunk) => (said += String(chunk)))
        res.on('error', () => undefined)
        resolve(res.statusCode ?? 0)
      })
    })
    cleanup.push(() => request.destroy())
    return { request, status, said: () => said }
  }
  return { relay, door, call }
}

describe('a call to a door', () => {
  it('has the canvas path’s caps, and clocks an honest answer fits in', () => {
    expect([EXCHANGES_PER_LINK, LINE_QUEUE_MAX, BODY_BUDGET]).toEqual([64, 16 * 1024 * 1024, 64 * 1024 * 1024])
    // 256 KB at 9 KB/s; and an `/ask` may take the crew ten minutes (main/ask.ts · askTerminal).
    expect(CALL_BODY_DEADLINE_MS).toBe(30_000)
    expect(CALL_HEAD_DEADLINE_MS).toBeGreaterThan(11 * 60_000)
  })

  it('is one of so many in flight at one door; a place is free again when one ends or its caller leaves', async () => {
    const { door, call } = await registry({ callsPerDoor: 2 })
    const [alpha, beta] = [await door('alpha'), await door('beta')]
    const [one, two] = [call('alpha'), call('alpha')]
    one.request.end('a')
    await alpha.taken(1)
    two.request.end('b')
    await alpha.taken(2)
    const third = call('alpha')
    third.request.end('c')
    expect(await third.status).toBe(503)
    await until(() => third.said().includes('too_many_exchanges'), 'the reason')
    // Another door has its own places.
    const elsewhere = call('beta')
    elsewhere.request.end('d')
    await beta.taken(1)
    two.request.destroy()
    await until(() => alpha.heard.some((frame) => frame.t === 'end'), 'the door told of it')
    const [first] = alpha.asks()
    if (first?.t !== 'open') throw new Error('not asked')
    alpha.says({ t: 'end', id: first.id })
    await until(() => one.said().includes('"end"'), 'the end of the first')
    const next = [call('alpha'), call('alpha')]
    for (const one of next) one.request.end('e')
    await alpha.taken(4)
  })

  it('has so long to arrive, and is told when it did not', async () => {
    const { door, call } = await registry({ bodyDeadlineMs: 80 })
    const alpha = await door('alpha')
    const slow = call('alpha')
    slow.request.write('part of it')
    expect(await slow.status).toBe(408)
    // One that arrived in time is not cut however long its answer takes.
    const asked = call('alpha')
    asked.request.end('all of it')
    await alpha.taken(1)
    await new Promise((r) => setTimeout(r, 250))
    const open = alpha.asks().at(-1)
    if (open?.t !== 'open') throw new Error('not asked')
    alpha.says({ t: 'head', id: open.id, status: 200, headers: {} })
    alpha.says({ t: 'chunk', id: open.id, data: 'the reply' })
    await until(() => asked.said().includes('the reply'), 'the reply')
  })

  it('ends when the door never answers it, and not after its head', async () => {
    const { door, call } = await registry({ headDeadlineMs: 150 })
    const alpha = await door('alpha')
    const line = call('alpha', { method: 'GET' })
    line.request.end()
    await alpha.taken(1)
    const open = alpha.asks()[0]
    if (open.t !== 'open') throw new Error('not asked')
    alpha.says({ t: 'head', id: open.id, status: 200, headers: {} })
    const unanswered = call('alpha')
    unanswered.request.end('x')
    await until(() => unanswered.said().includes('timed-out'), 'the end of the one never answered')
    await new Promise((r) => setTimeout(r, 200))
    alpha.says({ t: 'chunk', id: open.id, data: 'a quiet terminal spoke' })
    await until(() => line.said().includes('a quiet terminal spoke'), 'the line going on')
  })

  it('says an empty body as one, so that a door waiting for it can answer', async () => {
    const { door, call } = await registry()
    const alpha = await door('alpha')
    call('alpha').request.end()
    await until(() => alpha.heard.some((frame) => frame.t === 'body' && frame.data === '' && frame.done === true), 'the empty body')
  })
})

describe('what waits for a door', () => {
  it('is bounded, still arriving or not yet read, and one door’s is not another’s', async () => {
    const { door, call } = await registry({ doorQueueMax: 300 * 1024 })
    const [alpha, beta] = [await door('alpha'), await door('beta')]
    // Two still arriving, 200 KB together.
    const parts = [call('alpha'), call('alpha')]
    for (const one of parts) one.request.write('x'.repeat(100 * 1024))
    await new Promise((r) => setTimeout(r, 100))
    const more = call('alpha')
    more.request.end('x'.repeat(200 * 1024))
    expect(await more.status).toBe(503)
    const elsewhere = call('beta')
    elsewhere.request.end('x'.repeat(200 * 1024))
    await beta.taken(1)
    // Given back: once those are in and read, the same call goes.
    for (const one of parts) one.request.end()
    await until(() => alpha.heard.filter((frame) => frame.t === 'body').length === 2, 'both read')
    const again = call('alpha')
    again.request.end('x'.repeat(200 * 1024))
    await alpha.taken(3)
  })

  it('is bounded for a door that stopped reading its line', async () => {
    const { door, call } = await registry({ doorQueueMax: 1024 * 1024, callsPerDoor: 1000 })
    await door('alpha', { deaf: true })
    const refused = async (method: string, body: string, headers = {}): Promise<boolean> => {
      const one = call('alpha', { method, headers })
      one.request.end(body)
      return (await Promise.race([one.status, new Promise<string>((r) => setTimeout(() => r('waiting'), 15))])) === 503
    }
    // What the kernel's own buffers take comes first; then it waits here.
    let full = false
    for (let n = 0; n < 60 && !full; n += 1) full = await refused('POST', 'x'.repeat(200 * 1024))
    expect(full).toBe(true)
    // A call with no body waits there too: its headers are up to 8 KB.
    let bare = false
    for (let n = 0; n < 60 && !bare; n += 1) bare = await refused('GET', '', { 'x-sealed': 'x'.repeat(5_500) })
    expect(bare).toBe(true)
  })

  it('is bounded over every door together, and given back when a caller leaves', async () => {
    const { door, call } = await registry({ bodyBudget: 150 * 1024 })
    await door('alpha')
    const beta = await door('beta')
    const part = call('alpha')
    part.request.write('x'.repeat(100 * 1024))
    await new Promise((r) => setTimeout(r, 100))
    const other = call('beta')
    other.request.end('x'.repeat(100 * 1024))
    expect(await other.status).toBe(503)
    part.request.destroy()
    await new Promise((r) => setTimeout(r, 100))
    const again = call('beta')
    again.request.end('x'.repeat(100 * 1024))
    await beta.taken(1)
  })
})
