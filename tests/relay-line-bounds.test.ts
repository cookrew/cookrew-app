// WHAT ONE LINE MAY MAKE THE RELAY HOLD (relay/src/canvas.ts), on a relay, machines and callers of this test's own.
import http, { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { BODY_BUDGET, BODY_DEADLINE_MS, CANVAS_BODY_MAX, canvasName, createCanvasRelay, SEALED_ANSWER_MAX, SEALED_LINE_MAX, UPLINKS_PER_LINE, type CanvasRelayDeps } from '../relay/src/canvas'
import type { CanvasGate, RelayCaller } from '../relay/src/gate'
import { SEAL_BODY_MS, SEAL_MAX_SESSIONS, SEAL_OUTBOX_HARD, SEAL_OUTBOX_HIGH } from '../src/main/canvas-seal-terminus'
import { decodeFrame, encodeFrame, type RelayFrame } from '../src/shared/relay-frame'
import { HARD_LIMIT, HIGH_WATER } from '../src/shared/seal2/spec'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (what: () => boolean, why: string): Promise<void> => {
  for (const deadline = Date.now() + 4_000; !what(); await pause(5)) if (Date.now() > deadline) throw new Error(`timed out waiting for ${why}`)
}

/** One machine id for each account of the test. */
const MACHINES = { ann: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', bob: '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b' } as const
type Account = keyof typeof MACHINES

const callerOf = (request: IncomingMessage): RelayCaller | null => {
  const account = request.headers['x-test-account'] as Account | undefined
  if (account === undefined) return null
  const id = MACHINES[account]
  return { account, tokenDevice: id, device: { id, name: 'one' }, machines: [id] }
}
const gate: CanvasGate = { line: callerOf, caller: callerOf, isRetired: () => false, consoleOrigin: null }

async function stand(bounds: Partial<CanvasRelayDeps> = {}) {
  const relay = createCanvasRelay({ gate, ...bounds })
  const server = createServer({ requestTimeout: 0 }, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://relay.local')
    if (!relay.handle(request, response, url.pathname.split('/').filter(Boolean), url)) response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise<void>((resolve) => (relay.stop(), server.closeAllConnections(), server.close(() => resolve()))))
  const port = (server.address() as AddressInfo).port
  const headersOf = (account: Account) => ({ authorization: 'Bearer test', 'x-test-account': account })

  /** One more uplink for the account's line: its status is 0 when it was cut off, null while it is held. */
  const uplink = (account: Account) => {
    const request = http.request({ port, method: 'POST', path: `/v2/canvas/link/${MACHINES[account]}`, headers: headersOf(account) })
    let status: number | null = null
    let said = ''
    request.on('error', () => (status ??= 0))
    request.on('response', (res) => {
      status = res.statusCode ?? 0
      res.on('data', (chunk) => (said += String(chunk)))
    })
    request.write('\n')
    return { request, status: () => status, said: () => said, says: (frame: RelayFrame): boolean => request.write(`${encodeFrame(frame)}\n`) }
  }

  /** A machine that hears what it is asked and says what the test has it say. `deaf`: it stops reading its line. */
  const machine = async (account: Account, { deaf = false } = {}) => {
    const heard: RelayFrame[] = []
    const down = http.get({ port, path: `/v2/canvas/link/${MACHINES[account]}`, headers: headersOf(account) })
    down.on('error', () => undefined)
    down.on('response', (res) => {
      res.on('error', () => undefined)
      if (deaf) return void res.pause()
      let held = ''
      res.on('data', (chunk: Buffer) => {
        const lines = `${held}${chunk}`.split('\n')
        held = lines.pop() ?? ''
        heard.push(...lines.flatMap((line) => decodeFrame(line) ?? []))
      })
    })
    await until(() => relay.hub.has(canvasName(account, MACHINES[account])), 'the line')
    const up = uplink(account)
    const opens = (): string[] => heard.flatMap((frame) => (frame.t === 'open' ? [frame.id] : []))
    return { down, up, heard, opens, says: up.says }
  }

  /** A request whose body is written as the test likes; `status` is 0 when it was cut off. */
  const ask = (account: Account, { method = 'POST', route = 'api/x' } = {}) => {
    const request = http.request({ port, method, path: `/api/m/${MACHINES[account]}/${route}`, headers: headersOf(account) })
    let said = ''
    const answer = new Promise<IncomingMessage | null>((resolve) => {
      request.on('error', () => resolve(null))
      request.on('response', (res) => (res.on('error', () => undefined), resolve(res)))
    })
    const status = answer.then((res) => {
      if (res !== null && res.statusCode !== 200) res.on('data', (chunk) => (said += String(chunk)))
      return res?.statusCode ?? 0
    })
    cleanup.push(() => request.destroy())
    return { request, answer, status, said: () => said }
  }
  return { relay, machine, uplink, ask }
}

describe('what waits for a machine that stopped reading its line', () => {
  it('is bounded for a request with no body too, and another line has its own room', async () => {
    const { machine, ask } = await stand({ lineQueueMax: 1024 * 1024 })
    await machine('ann', { deaf: true })
    const refused = async (method: string, body: string, route: string): Promise<boolean> => {
      const one = ask('ann', { method, route })
      one.request.end(body)
      const status = await Promise.race([one.status, pause(15)])
      if (status === undefined) one.request.destroy()
      return status === 503
    }
    // What the kernel's own buffers take comes first; then it waits here.
    let full = false
    for (let n = 0; n < 60 && !full; n += 1) full = await refused('POST', 'x'.repeat(200 * 1024), 'api/x')
    expect(full).toBe(true)
    let bare = false
    for (let n = 0; n < 60 && !bare; n += 1) bare = await refused('GET', '', `api/x?q=${'x'.repeat(12 * 1024)}`)
    expect(bare).toBe(true)
    const bob = await machine('bob')
    ask('bob', { method: 'GET' }).request.end()
    await until(() => bob.opens().length === 1, 'the other line asked')
  })
})

describe('the uplinks of a line', () => {
  it('are so many at once, and one more is refused with the line as it was', async () => {
    expect(UPLINKS_PER_LINE).toBe(2)
    const { relay, machine, uplink, ask } = await stand()
    const ann = await machine('ann')
    const spare = uplink('ann')
    await pause(50)
    const third = uplink('ann')
    await until(() => third.said().includes('too_many_uplinks'), 'the refusal')
    expect([third.status(), spare.status(), ann.up.status()]).toEqual([429, null, null])
    // Another account's line has its own places.
    const bob = await machine('bob')
    await pause(50)
    expect(bob.up.status()).toBe(null)
    // The refused one took nothing from the line: it still answers.
    const read = ask('ann', { method: 'GET' })
    read.request.end()
    await until(() => ann.opens().length === 1, 'the machine asked')
    ann.says({ t: 'head', id: ann.opens()[0], status: 200, headers: {} })
    ann.says({ t: 'end', id: ann.opens()[0] })
    expect(await read.status).toBe(200)
    expect(relay.live('ann', MACHINES.ann)).toBe(true)
  })

  it('end with their line, so the next line has its places', async () => {
    const { relay, machine, uplink } = await stand()
    const first = await machine('ann')
    const spare = uplink('ann')
    await pause(50)
    first.down.destroy()
    await until(() => !relay.live('ann', MACHINES.ann), 'the end of the line')
    await until(() => first.up.status() !== null && spare.status() !== null, 'the end of its uplinks')
    const next = await machine('ann')
    const another = uplink('ann')
    await pause(50)
    expect([next.up.status(), another.status()]).toEqual([null, null])
  })
})

describe('a sealed answer its reader takes slowly', () => {
  /** A read of the sealed session that is headed and has taken nothing yet, and a way to answer it `n` MB more. */
  const open = async (bounds: Partial<CanvasRelayDeps>) => {
    const { relay, machine, ask } = await stand(bounds)
    const ann = await machine('ann')
    const read = ask('ann', { method: 'GET', route: '~seal/v2/down' })
    read.request.end()
    await until(() => ann.opens().length === 1, 'the machine asked')
    const id = ann.opens()[0]
    ann.says({ t: 'head', id, status: 200, headers: {} })
    const piece = Buffer.alloc(256 * 1024, 7).toString('base64')
    const more = (mb: number): void => {
      for (let n = 0; n < mb * 4; n += 1) ann.says({ t: 'chunk', id, data: piece })
    }
    more(1)
    const res = await read.answer
    if (res === null) throw new Error('no answer')
    return { relay, ann, id, more, res }
  }

  it('has room for twice what a sealed session lets stand before it ends itself', () => {
    expect(SEALED_ANSWER_MAX).toBe(2 * HARD_LIMIT)
    expect(SEALED_ANSWER_MAX).toBe(2 * SEAL_OUTBOX_HARD)
  })

  it('comes whole when what waits is inside the bound', async () => {
    const { ann, id, more, res } = await open({ sealedAnswerMax: 24 * 1024 * 1024 })
    more(19)
    ann.says({ t: 'end', id })
    await pause(300)
    let got = 0
    res.on('data', (chunk: Buffer) => (got += chunk.byteLength))
    await until(() => res.complete, 'the end of it')
    expect(got).toBe(20 * 1024 * 1024)
  })

  it('is given up past the bound: its machine is told, and what waited is let go', async () => {
    const { relay, ann, id, more, res } = await open({ sealedAnswerMax: 2 * 1024 * 1024 })
    more(19)
    await until(() => ann.heard.some((frame) => frame.t === 'end' && frame.id === id), 'the machine told')
    await until(() => relay.stats().open === 0, 'the exchange let go')
    let got = 0
    res.on('data', (chunk: Buffer) => (got += chunk.byteLength))
    await until(() => res.destroyed, 'the reader told')
    expect(res.complete).toBe(false)
    expect(got).toBeLessThan(19 * 1024 * 1024)
    // The line goes on.
    expect(relay.live('ann', MACHINES.ann)).toBe(true)
  })

  it('shares its line’s room with the others there: the one that would pass it is given up', async () => {
    // Every session a machine holds at once, each at the mark where its writers wait.
    expect(SEALED_LINE_MAX).toBe(SEAL_MAX_SESSIONS * HIGH_WATER)
    expect(SEALED_LINE_MAX).toBe(SEAL_MAX_SESSIONS * SEAL_OUTBOX_HIGH)
    const { relay, machine, ask } = await stand({ sealedLineMax: 16 * 1024 * 1024 })
    const [ann, bob] = [await machine('ann'), await machine('bob')]
    const piece = Buffer.alloc(256 * 1024, 7).toString('base64')
    /** One more sealed read, headed, its reader taking nothing. */
    const read = async (at: typeof ann, account: Account) => {
      const before = at.opens().length
      const one = ask(account, { method: 'GET', route: '~seal/v2/down' })
      one.request.end()
      await until(() => at.opens().length === before + 1, 'the machine asked')
      const id = at.opens()[before]
      at.says({ t: 'head', id, status: 200, headers: {} })
      const more = (mb: number): void => {
        for (let n = 0; n < mb * 4; n += 1) at.says({ t: 'chunk', id, data: piece })
      }
      more(1)
      const res = await one.answer
      if (res === null) throw new Error('no answer')
      return { id, more, res, told: () => at.heard.some((frame) => frame.t === 'end' && frame.id === id) }
    }
    const [first, second] = [await read(ann, 'ann'), await read(ann, 'ann')]
    first.more(11)
    await pause(100)
    second.more(11)
    await until(second.told, 'the one that passed it given up')
    // Another line has its own room; and the first, which kept inside it, comes whole.
    const other = await read(bob, 'bob')
    other.more(11)
    ann.says({ t: 'end', id: first.id })
    let got = 0
    first.res.on('data', (chunk: Buffer) => (got += chunk.byteLength))
    await until(() => first.res.complete, 'the first')
    expect(got).toBe(12 * 1024 * 1024)
    expect([first.told(), other.told()]).toEqual([false, false])
    // Its room is free again.
    const next = await read(ann, 'ann')
    next.more(11)
    await pause(100)
    expect(next.told()).toBe(false)
    expect(relay.live('ann', MACHINES.ann)).toBe(true)
  })
})

describe('a request still arriving', () => {
  const MB = 1024 * 1024

  it('has so long to arrive, is told when it did not, and gives its room back', async () => {
    // 4 MB, the most a body may be, on a line of 35 KB/s; the machine gives a sealed one the same.
    expect(BODY_DEADLINE_MS).toBe(SEAL_BODY_MS)
    const { machine, ask } = await stand({ bodyDeadlineMs: 250, bodyBudget: 4 * MB })
    const ann = await machine('ann')
    const slow = ask('ann')
    slow.request.write(Buffer.alloc(3 * MB))
    expect(await slow.status).toBe(408)
    await until(() => slow.said().includes('timed_out'), 'the reason')
    // One that arrived in time is not cut however long its answer takes.
    const whole = ask('ann')
    whole.request.end(Buffer.alloc(3 * MB))
    await until(() => ann.opens().length === 1, 'the machine asked')
    await pause(400)
    const id = ann.opens()[0]
    ann.says({ t: 'head', id, status: 200, headers: {} })
    ann.says({ t: 'end', id })
    expect(await whole.status).toBe(200)
  })

  it('takes no more than its account’s share of what may arrive for everybody', async () => {
    const { machine, ask } = await stand()
    const [ann, bob] = [await machine('ann'), await machine('bob')]
    // A quarter of it: four of the largest bodies.
    expect(BODY_BUDGET / 4).toBe(4 * CANVAS_BODY_MAX)
    const held = [1, 2, 3, 4].map(() => ask('ann'))
    for (const one of held) one.request.write(Buffer.alloc(3.5 * MB))
    await pause(200)
    const fifth = ask('ann')
    fifth.request.end(Buffer.alloc(3 * MB))
    expect(await fifth.status).toBe(503)
    await until(() => fifth.said().includes('busy'), 'the reason')
    // Another account has its own share.
    ask('bob').request.end(Buffer.alloc(3 * MB))
    await until(() => bob.opens().length === 1, 'the other machine asked')
    // The four are whole now, and their room is free again.
    for (const [n, one] of held.entries()) {
      one.request.end()
      await until(() => ann.opens().length === n + 1, 'the machine asked')
    }
    ask('ann').request.end(Buffer.alloc(3 * MB))
    await until(() => ann.opens().length === 5, 'the next one asked')
  })
})
