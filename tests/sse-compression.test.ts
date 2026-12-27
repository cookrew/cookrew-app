import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { createGunzip, gunzipSync } from 'node:zlib'
import { Writable } from 'node:stream'
import { respondJson, SSE_HEARTBEAT_MS, startSse, STREAM_GZIP_EVENT, STREAM_GZIP_HEADER, type SseSend, type StreamKind } from '../src/main/mobile-http'
import { OPENING_MAX, packedOpeningFrame } from '../src/main/opening-snapshot'
import { sealProofHeaders } from '../src/main/seal-proof'

/**
 * Measured on a working canvas, 30 s of /api/events to one phone:
 *
 *   activity    102 events   227 KB   (every one distinct)
 *   board        44 events   146 KB   (TWO distinct — 42 exact repeats)
 *   workspace     1 event    180 KB
 *   ─────────────────────────────────
 *   total                    557 KB   uncompressed  →  87 KB compressed
 *
 * Over a DERP relay at 293 ms–2.5 s round trip that is the whole difference
 * between a live canvas and a stale one. Two independent fixes: compress the
 * stream, and stop re-sending snapshots that have not changed.
 *
 * These run against a real http.Server through a real socket, because the
 * failure mode that matters is not "wrong bytes" — it is a compressor that
 * BUFFERS, so events arrive only when the stream ends and the phone looks
 * frozen. Only a real decoder reading a live socket can catch that.
 */

interface Harness {
  port: number
  /** Resolves with the emitter once a client has connected. */
  connected: Promise<SseSend>
}

describe('startSse', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  const startServer = async (): Promise<Harness> => {
    let announce: (send: SseSend) => void = () => undefined
    const connected = new Promise<SseSend>((resolve) => (announce = resolve))
    const server = http.createServer((_request, response) => announce(startSse(response)))
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as net.AddressInfo).port, connected }
  }

  /** Open a stream and yield decoded frames as they genuinely arrive. */
  const openStream = (
    port: number,
    acceptEncoding: string | undefined
  ): Promise<{ headers: http.IncomingHttpHeaders; frames: string[]; close: () => void }> =>
    new Promise((resolve, reject) => {
      const request = http.get(
        { host: '127.0.0.1', port, path: '/api/events', headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} },
        (response) => {
          const frames: string[] = []
          const source =
            response.headers['content-encoding'] === 'gzip'
              ? response.pipe(createGunzip())
              : response
          source.on('data', (chunk: Buffer) => frames.push(chunk.toString('utf8')))
          resolve({
            headers: response.headers,
            frames,
            close: () => request.destroy()
          })
        }
      )
      request.on('error', reject)
    })

  /** Wait until `check` holds, or fail — never a bare sleep on a real socket. */
  const until = async (check: () => boolean, what: string): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (check()) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`timed out waiting for ${what}`)
  }

  it('compresses the stream and still delivers each event as it happens', async () => {
    const { port, connected } = await startServer()
    const stream = await openStream(port, 'gzip, deflate, br')
    cleanup.push(stream.close)
    const send = await connected

    expect(stream.headers['content-encoding']).toBe('gzip')
    // `origin` too: the stream's allow-origin header varies per caller now
    // that the companion at cookrew.dev reads it cross-origin.
    expect(stream.headers.vary).toBe('accept-encoding, origin')

    send('activity', { terminalId: 'a', phase: 'working' })
    // THE regression this guards: without Z_SYNC_FLUSH after every event the
    // frame sits inside the compressor and the phone shows nothing at all.
    await until(() => stream.frames.join('').includes('"terminalId":"a"'), 'the first event')

    send('activity', { terminalId: 'b', phase: 'idle' })
    await until(() => stream.frames.join('').includes('"terminalId":"b"'), 'the second event')

    const text = stream.frames.join('')
    expect(text).toContain('event: activity')
    expect(text.startsWith(':ok')).toBe(true)
  })

  it('drops a snapshot event whose payload has not changed', async () => {
    const { port, connected } = await startServer()
    const stream = await openStream(port, 'gzip')
    cleanup.push(stream.close)
    const send = await connected

    const board = { rows: [{ id: 'x', task: 'build' }] }
    send('board', board)
    await until(() => stream.frames.join('').includes('event: board'), 'the first board')

    // 42 of 44 observed board pushes were byte-identical to one already sent.
    send('board', { ...board })
    send('board', { rows: [{ id: 'x', task: 'build' }] })
    send('activity', { terminalId: 'z' })
    await until(() => stream.frames.join('').includes('event: activity'), 'the activity marker')

    const boards = stream.frames.join('').match(/event: board/g) ?? []
    expect(boards).toHaveLength(1)
  })

  it('sends a snapshot again once it really changes', async () => {
    const { port, connected } = await startServer()
    const stream = await openStream(port, 'gzip')
    cleanup.push(stream.close)
    const send = await connected

    send('board', { rows: [1] })
    send('board', { rows: [1] })
    send('board', { rows: [1, 2] })
    await until(
      () => (stream.frames.join('').match(/event: board/g) ?? []).length === 2,
      'the changed board'
    )
    expect(stream.frames.join('')).toContain('[1,2]')
  })

  it('never drops an activity event — those are notifications, not snapshots', async () => {
    const { port, connected } = await startServer()
    const stream = await openStream(port, 'gzip')
    cleanup.push(stream.close)
    const send = await connected

    // Identical activity payloads are still two real occurrences; suppressing
    // the second would lose a turn boundary the phone is waiting on.
    send('activity', { terminalId: 'a', phase: 'working' })
    send('activity', { terminalId: 'a', phase: 'working' })
    await until(
      () => (stream.frames.join('').match(/event: activity/g) ?? []).length === 2,
      'both activity events'
    )
  })

  it('serves a client that cannot decompress, uncompressed', async () => {
    const { port, connected } = await startServer()
    const stream = await openStream(port, 'identity')
    cleanup.push(stream.close)
    const send = await connected

    expect(stream.headers['content-encoding']).toBeUndefined()
    send('activity', { terminalId: 'a' })
    await until(() => stream.frames.join('').includes('"terminalId":"a"'), 'the plain event')
  })
})

describe('respondJson', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  it('compresses without any call site asking it to', async () => {
    // /api/state measured 230 KB and /api/agents 149 KB on a working canvas.
    // There are 88 respondJson call sites; threading an encoding through all
    // of them is 88 chances to forget one, so it reads response.req itself.
    const body = { rows: Array.from({ length: 400 }, (_, at) => ({ id: at, task: 'a task' })) }
    const server = http.createServer((_request, response) => respondJson(response, 200, body))
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port

    const [packed, plain] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/`, { headers: { 'accept-encoding': 'br' } }),
      fetch(`http://127.0.0.1:${port}/`, { headers: { 'accept-encoding': 'identity' } })
    ])
    expect(packed.headers.get('content-encoding')).toBe('br')
    expect(plain.headers.get('content-encoding')).toBeNull()
    // fetch decodes transparently — the payload must survive the round trip.
    expect(await packed.json()).toEqual(body)

    // A page that keeps its own tag (`?etag=`, bytes 0.6.2): a 304 for it, and an answer the browser
    // does not keep as well (review); its own If-None-Match decides when it sends one.
    const tag = packed.headers.get('etag') as string
    const byAddress = await fetch(`http://127.0.0.1:${port}/x?etag=${encodeURIComponent(tag)}`)
    expect(byAddress.status).toBe(304)
    const stale = await fetch(`http://127.0.0.1:${port}/x?etag=${encodeURIComponent('W/"other"')}`)
    expect(stale.status).toBe(200)
    expect(stale.headers.get('cache-control')).toBe('no-store')
    await stale.arrayBuffer()
    const headerWins = await fetch(`http://127.0.0.1:${port}/x?etag=${encodeURIComponent(tag)}`, { headers: { 'if-none-match': 'W/"other"' } })
    expect(headerWins.status).toBe(200)
    await headerWins.arrayBuffer()
    expect(plain.headers.get('cache-control')).toBeNull()
    expect(Number(packed.headers.get('content-length'))).toBeLessThan(
      Number(plain.headers.get('content-length')) / 3
    )
  })
})

describe('startSse heartbeat', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  it('sends the keepalive THROUGH the compressor, not around it', async () => {
    // The regression: each call site ran
    //   setInterval(() => response.write(':hb\n\n'), 25000)
    // and once the stream was compressed `response` became the compressor's
    // OUTPUT. That wrote plaintext into the middle of a gzip byte stream.
    // Measured against the live server: a terminal transcript delivered 4096
    // bytes, then nothing — no heartbeat, no further output — while the phone
    // sat on a frozen transcript until EventSource gave up and reconnected,
    // only to die again 25 s later.
    //
    // With a fast heartbeat the whole cycle is observable in milliseconds.
    const server = http.createServer((_request, response) => {
      const send = startSse(response)
      // Emit a comment the same way the heartbeat does, then real events.
      const timer = setInterval(() => send('activity', { tick: true }), 5)
      response.on('close', () => clearInterval(timer))
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port

    const frames: string[] = []
    let failed: Error | null = null
    const request = http.get(
      { host: '127.0.0.1', port, path: '/api/events', headers: { 'accept-encoding': 'gzip' } },
      (response) => {
        const source = response.pipe(createGunzip())
        source.on('data', (chunk: Buffer) => frames.push(chunk.toString('utf8')))
        // A corrupted stream surfaces exactly here.
        source.on('error', (error: Error) => (failed = error))
      }
    )
    cleanup.push(() => request.destroy())

    for (let attempt = 0; attempt < 200 && frames.join('').split('event: activity').length < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(failed).toBeNull()
    expect(frames.join('').split('event: activity').length - 1).toBeGreaterThanOrEqual(19)
  })
})

describe('a stream the server ended while its reader had stalled', () => {
  /** An answer whose reader takes nothing: what is written stays queued, and `end()` does not close it. */
  const stalled = (acceptEncoding: string | undefined): http.ServerResponse => {
    const socket = new Writable({ highWaterMark: 1, write: () => undefined })
    const request = new http.IncomingMessage(socket as unknown as net.Socket)
    if (acceptEncoding) request.headers['accept-encoding'] = acceptEncoding
    const response = new http.ServerResponse(request)
    response.assignSocket(socket as unknown as net.Socket)
    return response
  }
  const aTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  // A guest taken off a room, a line taken over by a phone that came back: the server ends the stream, and a
  // reader that has stalled keeps it from closing. The beat and the route's own events then wrote into an
  // ended answer; Node says so with an 'error' on it, nobody listened, and an error nobody hears ends the daemon.
  it.each([undefined, 'gzip'])('writes nothing after the end, and raises no error (accept-encoding: %s)', async (encoding) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const response = stalled(encoding)
      const send = startSse(response)
      send('activity', { n: 1 })
      expect(response.listenerCount('error')).toBeGreaterThan(0)
      const errors: unknown[] = []
      response.on('error', (error) => errors.push(error))
      // Ended in the same turn: what the compressor was given is still with it (it works on another thread),
      // and comes out after the end. On a slow runner it did so even a turn later, and was written.
      response.end()
      const wrote = vi.spyOn(response, 'write')
      vi.advanceTimersByTime(SSE_HEARTBEAT_MS * 3)
      send('activity', { n: 2 })
      for (let turn = 0; turn < 5; turn++) await aTurn()
      expect(wrote).not.toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * Whoever carries a sealed line sees how long each event is, and compression makes that length depend on its
 * words. So inside a seal only a stream its route says is pictures is compressed, each event by itself; what the
 * reader asks turns nothing on. Outside a seal a reader that offers gzip keeps the window from event to event: it
 * is what makes a snapshot sent again small (the numbers above).
 */
describe('a compressed stream, by its route, its reader and the seal', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  /** The whole stream as it crossed the line: opened, the events sent, ended by the machine. */
  const crossed = async (headers: Record<string, string>, events: string[], kind?: StreamKind): Promise<{ encoding: string | undefined; body: Buffer }> => {
    const server = http.createServer((_request, response) => {
      const send = startSse(response, kind)
      for (const words of events) send('c', words)
      send.end()
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, path: '/', headers }, (response) => {
        const parts: Buffer[] = []
        response.on('data', (part: Buffer) => parts.push(part))
        response.on('end', () => resolve({ encoding: response.headers['content-encoding'], body: Buffer.concat(parts) }))
        response.on('error', reject)
      })
      request.on('error', reject)
    })
  }
  const words = 'a title somebody chose, and beside it a line of a terminal: 4f9c1e07a2b85d36c0de'
  /** What a first event costs, and what the same event costs again right after it. */
  const firstAndAgain = async (headers: Record<string, string>, kind?: StreamKind): Promise<[number, number]> => {
    const [none, once, twice] = [await crossed(headers, [], kind), await crossed(headers, [words], kind), await crossed(headers, [words, words], kind)]
    expect(gunzipSync(twice.body).toString().split(JSON.stringify(words)).length - 1).toBe(2)
    return [once.body.byteLength - none.body.byteLength, twice.body.byteLength - once.body.byteLength]
  }
  const seal = sealProofHeaders()
  const gzip = { 'accept-encoding': 'gzip' }
  const asks: Record<string, string>[] = [{ [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT }, { [STREAM_GZIP_HEADER]: '1' }]

  it('pictures: each event by itself for either word, sealed or not, also beside an offer of gzip', async () => {
    for (const ask of asks) {
      for (const beside of [{}, seal, { ...seal, ...gzip }]) {
        const [first, again] = await firstAndAgain({ ...ask, ...beside }, { pictures: true })
        expect(again).toBe(first)
      }
    }
  })

  it('any other stream: a header turns nothing on', async () => {
    for (const ask of asks) for (const beside of [{}, seal]) expect((await crossed({ ...ask, ...beside }, [words])).encoding).toBeUndefined()
  })

  it('inside a seal, no window for a reader that offers gzip, on any stream', async () => {
    for (const kind of [undefined, { pictures: true }]) expect((await crossed({ ...seal, ...gzip }, [words], kind)).encoding).toBeUndefined()
    for (const ask of asks) expect((await crossed({ ...seal, ...gzip, ...ask }, [words])).encoding).toBeUndefined()
  })

  it('outside one, it keeps its window: a repeat costs a fraction. A made-up proof is none', async () => {
    const made = Object.fromEntries(Object.keys(seal).map((name) => [name, 'x'.repeat(43)]))
    for (const beside of [{}, made]) {
      const [first, again] = await firstAndAgain({ ...gzip, ...beside })
      expect(again).toBeLessThan(first / 3)
    }
  })

  it('the emitter handed to every caller packs nothing, whatever else it is given', async () => {
    const server = http.createServer((_request, response) => {
      const send = startSse(response) as SseSend & { end: () => void }
      ;(send as unknown as (...given: unknown[]) => void)('workspace', words.repeat(1000), true)
      ;(send as unknown as (...given: unknown[]) => void)('activity', words.repeat(1000), true)
      send.end()
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const said = await (await fetch(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`, { headers: { ...seal, 'accept-encoding': 'identity' } })).text()
    expect([...said.matchAll(/^event: (.*)$/gm)].map((one) => one[1])).toEqual(['workspace', 'activity'])
  })

  it('only the live view says it is pictures', () => {
    const said = readdirSync(new URL('../src/main', import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && /startSse\([^)]*pictures/.test(readFileSync(new URL(`../src/main/${file}`, import.meta.url), 'utf8')))
    expect(said.sort()).toEqual(['socket-bridge-session.ts', 'socket-bridge.ts'])
  })

  it('an opening is packed up to the bound the app inflates one to (core/api/opening_snapshot.go), and plain past it', () => {
    const app = /const OpeningMax = (\d+) << 20/.exec(readFileSync(new URL('../native/core/api/opening_snapshot.go', import.meta.url), 'utf8'))
    expect(Number(app?.[1]) * 2 ** 20).toBe(OPENING_MAX)
    expect(packedOpeningFrame('workspace', `"${'x'.repeat(OPENING_MAX - 2)}"`)).toMatch(/^event: workspace-gzip\n/)
    expect(packedOpeningFrame('workspace', `"${'x'.repeat(OPENING_MAX - 1)}"`)).toBeNull()
  })

  it('the app asks in the word this machine knows (core/console/inflate.go), and not in the one 0.8.397 answers with a window', () => {
    const app = readFileSync(new URL('../native/core/console/inflate.go', import.meta.url), 'utf8')
    const said = (name: string): string | undefined => new RegExp(`${name}\\s*= "([^"]*)"`).exec(app)?.[1]
    expect(said('streamGzipHeader')).toBe(STREAM_GZIP_HEADER)
    expect(said('streamGzipEvent')).toBe(STREAM_GZIP_EVENT)
    expect(STREAM_GZIP_EVENT).not.toBe('1')
  })
})
