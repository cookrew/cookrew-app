// A COMPRESSED ANSWER INSIDE A SEAL HIDES ITS LENGTH (main/seal-pad.ts), and is read by every gzip reader as before.
import http from 'node:http'
import type net from 'node:net'
import { randomBytes } from 'node:crypto'
import { createGunzip, gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { dynamicCompressionStats, sendBody, sendTagged } from '../src/main/http-compress'
import { padded, padLength, SEAL_PAD_SPAN, SEALED_COMPRESS_MIN } from '../src/main/seal-pad'
import { sealProofHeaders } from '../src/main/seal-proof'

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })))
})

const JSON_TYPE = { 'content-type': 'application/json' }
const words = (n: number): Buffer => Buffer.from(JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `agent-${i}`, state: 'working' }))))
const LONG = words(2000)

interface Got { status: number; headers: http.IncomingHttpHeaders; raw: Buffer }

async function serve(answer: http.RequestListener) {
  const server = http.createServer(answer)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  /** The answer as it crossed, nothing undone. */
  return (headers: Record<string, string> = {}): Promise<Got> =>
    new Promise((resolve, reject) => {
      http.get({ port, headers: { 'accept-encoding': 'gzip', ...headers } }, (res) => {
        const raw: Buffer[] = []
        res.on('data', (piece: Buffer) => raw.push(piece))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, raw: Buffer.concat(raw) }))
      }).on('error', reject)
    })
}

const ways: [string, (body: Buffer) => http.RequestListener][] = [
  ['named by its own hash', (body) => (q, a) => sendBody(a, 200, JSON_TYPE, body, q.headers['accept-encoding'], { ifNoneMatch: q.headers['if-none-match'] })],
  ['an error', (body) => (q, a) => sendBody(a, 500, JSON_TYPE, body, q.headers['accept-encoding'])],
  ['kept under its caller’s key', (body) => (q, a) => sendBody(a, 200, JSON_TYPE, body, q.headers['accept-encoding'], { cacheKey: `k${body.length}`, changing: true })],
  ['under its caller’s tag', (body) => (q, a) => sendTagged(a, JSON_TYPE, body, q.headers['accept-encoding'], `t${body.length}`, undefined)]
]

describe('a compressed answer inside a seal', () => {
  it.each(ways)('differs in length each time and reads the same (%s)', async (_name, way) => {
    const ask = await serve(way(LONG))
    // One after another: of a dozen connections opened at once, one now and then never reaches the server.
    const got: Got[] = []
    for (let n = 0; n < 12; n += 1) got.push(await ask(sealProofHeaders()))
    for (const one of got) {
      expect(one.headers['content-encoding']).toBe('gzip')
      expect(one.headers['content-length']).toBe(String(one.raw.length))
      expect(gunzipSync(one.raw).equals(LONG)).toBe(true)
    }
    expect(new Set(got.map((one) => one.raw.length)).size).toBeGreaterThan(6)
  })

  it.each(ways)('is byte for byte what it was without the seal’s proof (%s)', async (_name, way) => {
    const ask = await serve(way(LONG))
    await ask(sealProofHeaders())
    const plain = gzipSync(LONG, { level: 3 })
    const unproved: Record<string, string>[] = [{}, { 'x-cookrew-sealed': 'not the proof' }]
    for (const headers of unproved) expect((await ask(headers)).raw.equals(plain)).toBe(true)
    expect((await ask({ 'accept-encoding': 'gzip, br' })).headers['content-encoding']).toBe('br')
  })

  it('is kept for the next reader without a pad', async () => {
    const body = words(2100)
    const ask = await serve(ways[0][1](body))
    const before = dynamicCompressionStats()
    for (let n = 0; n < 5; n += 1) await ask(sealProofHeaders())
    const after = dynamicCompressionStats()
    expect([after.misses - before.misses, after.hits - before.hits, after.bytes - before.bytes]).toEqual([1, 4, gzipSync(body, { level: 3 }).length])
  })

  it('is gzip or plain whatever is offered, since only gzip has room for a pad', async () => {
    const ask = await serve(ways[0][1](LONG))
    expect((await ask({ ...sealProofHeaders(), 'accept-encoding': 'br, gzip' })).headers['content-encoding']).toBe('gzip')
    for (const offer of ['br', 'identity', 'gzip;q=0']) {
      const got = await ask({ ...sealProofHeaders(), 'accept-encoding': offer })
      expect([got.headers['content-encoding'], got.raw.equals(LONG)]).toEqual([undefined, true])
    }
  })

  it('is plain when it is short, by its plain length alone', async () => {
    for (const [length, encoding] of [[SEALED_COMPRESS_MIN - 1, undefined], [SEALED_COMPRESS_MIN, 'gzip']] as const) {
      const ask = await serve(ways[0][1](Buffer.alloc(length, 'a')))
      expect((await ask(sealProofHeaders())).headers['content-encoding']).toBe(encoding)
      expect((await ask()).headers['content-encoding']).toBe('gzip')
    }
  })

  it('that its reader holds is still a 304 with nothing in it', async () => {
    const ask = await serve(ways[0][1](LONG))
    const etag = (await ask(sealProofHeaders())).headers.etag ?? ''
    const again = await ask({ ...sealProofHeaders(), 'if-none-match': etag })
    expect([again.status, again.raw.length]).toEqual([304, 0])
  })
})

describe('the pad', () => {
  const body = randomBytes(5000)

  it('is skipped at every length, by a reader fed a byte at a time too', async () => {
    const zipped = gzipSync(body)
    const before = Buffer.from(zipped)
    for (const pad of [0, 1, 255, 256, SEAL_PAD_SPAN - 1]) {
      const out = padded(zipped, pad)
      expect(out.length).toBe(zipped.length + 6 + pad)
      expect(gunzipSync(out).equals(body)).toBe(true)
    }
    expect(zipped.equals(before)).toBe(true)
    const gunzip = createGunzip()
    const read: Buffer[] = []
    gunzip.on('data', (piece: Buffer) => read.push(piece))
    for (const byte of padded(gzipSync('short'), 300)) gunzip.write(Buffer.of(byte))
    await new Promise<void>((resolve) => gunzip.end(resolve))
    expect(Buffer.concat(read).toString()).toBe('short')
  })

  it('is read by the reader browsers have, which takes nothing after the data', async () => {
    const plain = new Response(new Blob([new Uint8Array(padded(gzipSync(body), 9000))]).stream().pipeThrough(new DecompressionStream('gzip')))
    expect(Buffer.from(await plain.arrayBuffer()).equals(body)).toBe(true)
  })

  it('refuses a header that has fields already', () => {
    expect(() => padded(padded(gzipSync(body)))).toThrow()
  })

  it('has no edge: its lengths thin out to nothing at both ends', () => {
    const drawn = Array.from({ length: 40_000 }, () => padLength())
    expect(Math.min(...drawn)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...drawn)).toBeLessThan(SEAL_PAD_SPAN)
    const mean = drawn.reduce((sum, n) => sum + n, 0) / drawn.length
    expect(Math.abs(mean / SEAL_PAD_SPAN - 0.5)).toBeLessThan(0.01)
    // An even spread would have 800 in each fiftieth; here the first and the last hold about two together.
    const edge = SEAL_PAD_SPAN / 50
    expect(drawn.filter((n) => n < edge || n >= SEAL_PAD_SPAN - edge).length).toBeLessThan(20)
    expect(drawn.filter((n) => Math.abs(n - SEAL_PAD_SPAN / 2) < edge / 2).length).toBeGreaterThan(1200)
  })
})
