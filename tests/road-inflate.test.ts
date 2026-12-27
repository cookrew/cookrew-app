// ANOTHER MACHINE'S ANSWERS COME COMPRESSED DOWN THE ROAD, AND ARE PLAIN ABOVE IT (main/machine-road.ts,
// main/road-inflate.ts). That machine may be hostile: what its answer inflates to is counted, and never held whole.
import { randomBytes } from 'node:crypto'
import { constants, createGzip, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMachineRoad } from '../src/main/machine-road'
import { STREAM_GZIP_HEADER, streamFlush } from '../src/main/mobile-http'
import { INFLATED_EVENT_MAX, INFLATED_MAX, InflatedTooLongError, inflatedBody } from '../src/main/road-inflate'
import { sealProofHeaders } from '../src/main/seal-proof'
import type { SealedRequest, SealedResponse } from '../src/shared/seal2/http'

const MAC = '53ab5b71-1430-891d-a7ce-2e3d6f3856bc'
const JSON_TYPE = { 'content-type': 'application/json' }
const WORDS = JSON.stringify({ agents: Array.from({ length: 400 }, (_, n) => ({ id: `agent-${n}`, state: 'working' })) })

/** Bytes as they come off a line, in pieces, and what became of the line. */
function line(bytes: Uint8Array, piece = 1000) {
  const seen = { asked: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (seen.asked >= bytes.length) return controller.close()
        controller.enqueue(bytes.slice(seen.asked, (seen.asked += piece)))
      },
      cancel: () => void (seen.cancelled = true)
    },
    { highWaterMark: 0 }
  )
  return { body, seen }
}

function roadTo(answer: (request: SealedRequest) => { status?: number; headers?: Record<string, string>; bytes?: Uint8Array | ReadableStream<Uint8Array> }) {
  const sent: SealedRequest[] = []
  const road = createMachineRoad({
    sealed: async (_id, request) => {
      sent.push(request)
      const { status = 200, headers = JSON_TYPE, bytes = new Uint8Array() } = answer(request)
      return { status, headers, body: bytes instanceof ReadableStream ? bytes : line(bytes).body, stream: {} } as unknown as SealedResponse
    }
  })
  const ask = async (route: string, init?: RequestInit): Promise<Response> => {
    const got = await road.relayed(MAC, route, init)
    if (!got.ok) throw new Error(got.reason)
    return got.response
  }
  return { ask, sent }
}

const zipped = { ...JSON_TYPE, 'content-encoding': 'gzip', 'content-length': '7', etag: '"v7"' }

describe('an answer down the road', () => {
  it('is asked for compressed, and read as if it had never been', async () => {
    const { ask, sent } = roadTo(() => ({ headers: zipped, bytes: gzipSync(WORDS) }))
    // Whatever the caller offered was about its own line: a page offers what its engine reads.
    const got = await ask('api/fleet', { headers: { 'accept-encoding': 'gzip, deflate, br' } })
    expect(sent[0].headers).toEqual({ 'accept-encoding': 'gzip' })
    expect([got.headers.get('content-encoding'), got.headers.get('content-length'), got.headers.get('etag')]).toEqual([null, null, '"v7"'])
    expect(await got.text()).toBe(WORDS)
  })

  it('is taken as it comes from a machine that does not compress it', async () => {
    const { ask } = roadTo(() => ({ headers: { ...JSON_TYPE, 'content-length': String(WORDS.length) }, bytes: Buffer.from(WORDS) }))
    const got = await ask('api/fleet')
    expect(got.headers.get('content-length')).toBe(String(WORDS.length))
    expect(await got.text()).toBe(WORDS)
  })

  it('with no body has none', async () => {
    const { ask } = roadTo(() => ({ status: 304, headers: zipped }))
    const got = await ask('api/fleet', { headers: { 'if-none-match': '"v7"' } })
    expect([got.status, got.body]).toEqual([304, null])
  })

  it('that is a range is neither asked for compressed nor touched', async () => {
    const part = Buffer.from('part of a file')
    const { ask, sent } = roadTo(() => ({ status: 206, headers: { 'content-range': 'bytes 5-18/40', 'content-encoding': 'gzip' }, bytes: part }))
    const got = await ask('api/artifact/a?stream=1', { headers: { range: 'bytes=5-', 'accept-encoding': 'gzip' } })
    expect(sent[0].headers).toEqual({ range: 'bytes=5-' })
    expect(Buffer.from(await got.arrayBuffer()).equals(part)).toBe(true)
  })

  it('is not asked for compressed when it has no body to compress', async () => {
    const { ask, sent } = roadTo(() => ({}))
    await ask('api/fleet', { method: 'HEAD', headers: { 'accept-encoding': 'gzip' } })
    expect(sent[0].headers).toEqual({})
  })

  it('that is a stream is asked for event by event, by the one word that says so', async () => {
    const { ask, sent } = roadTo(() => ({}))
    // The caller's own words are not passed on: machines of 0.8.397 and 0.8.398 answer a `1` with one window.
    await ask('api/fleet/stream', { headers: { accept: 'text/event-stream', 'accept-encoding': 'gzip', [STREAM_GZIP_HEADER]: '1' } })
    expect(sent[0].headers).toEqual({ accept: 'text/event-stream', [STREAM_GZIP_HEADER]: 'event' })
  })

  it('that is a stream asked for by a POST is asked for with neither, whatever its caller says', async () => {
    const { ask, sent } = roadTo(() => ({}))
    await ask('api/loopback/3000/live', { method: 'POST', body: '{}', headers: { accept: 'text/event-stream', 'accept-encoding': 'gzip', [STREAM_GZIP_HEADER]: '1' } })
    expect(sent[0].headers).toEqual({ accept: 'text/event-stream' })
  })

  it('that is a stream comes compressed only where its machine’s route says pictures, and is read plain either way', async () => {
    const words = 'event: frame\ndata: {"state":"working"}\n\n'
    const events = { 'content-type': 'text/event-stream' }
    const flushes: (number | null)[] = []
    // The far machine's own rule, on the request as its seal hands it on.
    const { ask } = roadTo((request) => {
      const inside = { headers: { ...request.headers, ...sealProofHeaders() } }
      const flush = streamFlush(inside, { pictures: request.path === '/api/socket-bridge' })
      flushes.push(flush)
      return flush === null ? { headers: events, bytes: Buffer.from(words) } : { headers: { ...events, 'content-encoding': 'gzip' }, bytes: gzipSync(words) }
    })
    for (const route of ['api/socket-bridge', 'api/events', 'api/fleet/stream']) {
      const got = await ask(route, { headers: { accept: 'text/event-stream' } })
      expect([got.headers.get('content-encoding'), await got.text()]).toEqual([null, words])
    }
    expect(flushes).toEqual([constants.Z_FULL_FLUSH, null, null])
  })

  it('that does not inflate fails for its reader, and the next one comes', async () => {
    const bodies = [randomBytes(3000), gzipSync(WORDS).subarray(0, 200), new Uint8Array(), gzipSync(WORDS)]
    const { ask } = roadTo(() => ({ headers: zipped, bytes: bodies.shift() }))
    for (let n = 0; n < 3; n += 1) await expect((await ask('api/fleet')).text()).rejects.toThrow()
    expect(await (await ask('api/fleet')).text()).toBe(WORDS)
  })
})

describe('what an answer inflates to', () => {
  it('is bounded by what was asked for, whatever the answer calls itself', async () => {
    const long = gzipSync('data: x\n\n'.repeat((INFLATED_MAX / 9) | 0) + 'data: x\n\n'.repeat(2))
    const { ask } = roadTo(() => ({ headers: { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' }, bytes: line(long, 16 * 1024).body }))
    expect((await read((await ask('api/fleet')).body as ReadableStream<Uint8Array>)).error).toBeInstanceOf(InflatedTooLongError)
    expect((await read((await ask('api/events', { headers: { accept: 'text/event-stream' } })).body as ReadableStream<Uint8Array>)).error).toBeNull()
  })

  /** Reads until it ends or fails, and says how much came. */
  const read = async (body: ReadableStream<Uint8Array>): Promise<{ got: number; error: unknown }> => {
    let got = 0
    try {
      for await (const piece of body as unknown as AsyncIterable<Uint8Array>) got += piece.length
      return { got, error: null }
    } catch (error) {
      return { got, error }
    }
  }
  const MB = 1024 * 1024
  const event = (bytes: number): string => `event: x\ndata: ${'a'.repeat(bytes)}\n\n`

  it('is bounded, and the line is let go of past it', async () => {
    expect([INFLATED_MAX, INFLATED_EVENT_MAX]).toEqual([64 * MB, 32 * MB])
    // 8 KB that are 8 MB, again and again: far more than is held on the way.
    const { body, seen } = line(Buffer.concat(Array.from({ length: 200 }, () => gzipSync(Buffer.alloc(8 * MB)))), 512)
    const { got, error } = await read(inflatedBody(body, false, MB))
    expect(error).toBeInstanceOf(InflatedTooLongError)
    expect(got).toBeLessThanOrEqual(MB)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen.cancelled).toBe(true)
    // Exactly the bound is no more than it.
    expect(await read(inflatedBody(line(gzipSync(Buffer.alloc(MB))).body, false, MB))).toEqual({ got: MB, error: null })
  })

  it('is counted by the event in a stream, which has no end to count to', async () => {
    const small = Array.from({ length: 40 }, () => event(50_000)).join('')
    expect(await read(inflatedBody(line(gzipSync(small)).body, true, 100_000))).toEqual({ got: small.length, error: null })
    const one = await read(inflatedBody(line(gzipSync(small + event(200_000))).body, true, 100_000))
    expect(one.error).toBeInstanceOf(InflatedTooLongError)
    // Many lines are still one event until an empty one ends it.
    const lines = await read(inflatedBody(line(gzipSync('data: abc\n'.repeat(20_000))).body, true, 100_000))
    expect(lines.error).toBeInstanceOf(InflatedTooLongError)
  })

  it('is not read ahead of its reader', async () => {
    const { body, seen } = line(gzipSync(randomBytes(8 * MB)), 16 * 1024)
    const reader = inflatedBody(body, false).getReader()
    await reader.read()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(seen.asked).toBeLessThan(MB)
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen.cancelled).toBe(true)
  })

  it('comes event by event, each as it is sent', async () => {
    const gzip = createGzip()
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void gzip.on('data', (piece: Buffer) => controller.enqueue(new Uint8Array(piece))) })
    const reader = inflatedBody(body, true).getReader()
    for (const words of ['event: a\ndata: 1\n\n', 'event: b\ndata: 2\n\n']) {
      gzip.write(words)
      gzip.flush(constants.Z_FULL_FLUSH)
      let came = ''
      while (came.length < words.length) came += Buffer.from((await reader.read()).value ?? []).toString()
      expect(came).toBe(words)
    }
    await reader.cancel()
  })
})
