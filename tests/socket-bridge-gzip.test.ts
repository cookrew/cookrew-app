import http from 'node:http'
import type net from 'node:net'
import { randomBytes } from 'node:crypto'
import { createGunzip, gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { STREAM_GZIP_EVENT, STREAM_GZIP_HEADER } from '../src/main/mobile-http'
import { sealProofHeaders } from '../src/main/seal-proof'
import { SOCKET_BRIDGE_HIGH, createSocketBridge } from '../src/main/socket-bridge'
import type { LoopbackSocket, LoopbackSocketDeps } from '../src/main/ws-client'

/**
 * The live view's stream through a compressor, over a real socket: what the compressor still holds is
 * neither lost at the end nor left out of the count that stops the socket's reading.
 */
describe('a bridged stream that is compressed', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => cleanup.splice(0).forEach((run) => run()))

  const open = async (v: number, headers: Record<string, string>, path = '/api/browser/b1/stream?w=390&h=700') => {
    let upstream!: LoopbackSocketDeps
    const state = { paused: 0, resumed: 0 }
    const socket = { send: () => undefined, close: () => undefined, pause: () => void (state.paused += 1), resume: () => void (state.resumed += 1) }
    const bridge = createSocketBridge({ dial: (deps) => ((upstream = deps), socket as unknown as LoopbackSocket) })
    const server = http.createServer((request, response) => {
      const after = /resume=(.*)/.exec(request.url ?? '')
      if (after) bridge.resume(after[1], 0, response, 'tok')
      else bridge.open(path, response, 'tok', { v })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/', headers }, resolve)
      request.on('error', reject)
      cleanup.push(() => request.destroy())
    })
    cleanup.push(() => server.close())
    return { upstream, state, response, port }
  }
  const whole = (response: http.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const parts: Buffer[] = []
      response.on('data', (part: Buffer) => parts.push(part))
      response.on('end', () => resolve(Buffer.concat(parts)))
      response.on('error', reject)
    })

  for (const v of [1, 2]) {
    for (const [name, headers] of [['its own header', { [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT }], ['accept-encoding', { 'accept-encoding': 'gzip' }]] as const) {
      it(`v${v}, asked by ${name}: the last words before the end arrive, and the gzip is whole`, async () => {
        const { upstream, response } = await open(v, headers)
        expect(response.headers['content-encoding']).toBe('gzip')
        const body = whole(response)
        upstream.onOpen()
        upstream.onMessage('{"t":"error","message":"the page is gone"}')
        upstream.onClose()
        // gunzipSync refuses a stream that was cut.
        expect(gunzipSync(await body).toString()).toContain('the page is gone')
      })
    }
  }

  it('inside a seal: the pictures for either word, never for an offer of gzip; the page layout for none', async () => {
    const seal = sealProofHeaders()
    const encoding = async (...asked: Parameters<typeof open>) => (await open(...asked)).response.headers['content-encoding']
    for (const v of [1, 2]) {
      for (const word of [STREAM_GZIP_EVENT, '1']) {
        expect(await encoding(v, { ...seal, [STREAM_GZIP_HEADER]: word }), `v${v} ${word}`).toBe('gzip')
        expect(await encoding(v, { ...seal, [STREAM_GZIP_HEADER]: word }, '/api/browser/b1/layout'), `v${v} ${word}, layout`).toBeUndefined()
      }
      expect(await encoding(v, { ...seal, 'accept-encoding': 'gzip' }), `v${v} offered`).toBeUndefined()
      expect(await encoding(v, { ...seal, 'accept-encoding': 'gzip' }, '/api/browser/b1/layout'), `v${v} offered, layout`).toBeUndefined()
    }
  })

  it.each([['stream', 'gzip'], ['layout', undefined]])('a %s picked up again is as it was opened', async (what, expected) => {
    const headers = { ...sealProofHeaders(), [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT }
    const { upstream, response, port } = await open(2, headers, `/api/browser/b1/${what}`)
    const plain = expected === 'gzip' ? response.pipe(createGunzip()) : response
    let text = ''
    plain.on('data', (part: Buffer) => (text += part.toString()))
    upstream.onOpen()
    await expect.poll(() => /"id":"([^"]+)"/.exec(text)?.[1]).toBeTruthy()
    const id = /"id":"([^"]+)"/.exec(text)![1]
    const again = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: `/?resume=${id}`, headers }, resolve)
      request.on('error', reject)
      cleanup.push(() => request.destroy())
    })
    expect(again.statusCode).toBe(200)
    expect(again.headers['content-encoding']).toBe(expected)
  })

  /** What is on the line for one message of the upstream's, after the stream has opened. */
  const costOf = async (v: number, message: string): Promise<number> => {
    const { upstream, response } = await open(v, { ...sealProofHeaders(), [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT })
    const plain = createGunzip()
    let [bytes, text] = [0, '']
    plain.on('data', (part: Buffer) => (text += part.toString()))
    response.on('data', (part: Buffer) => ((bytes += part.length), plain.write(part)))
    upstream.onOpen()
    await expect.poll(() => text).toMatch(/event: id\n.*\n\n/)
    const before = bytes
    upstream.onMessage(message)
    // Read whole with nothing behind it.
    await expect.poll(() => text).toMatch(/event: (?:m|c|v|f)\ndata: .*\n\n/)
    return bytes - before
  }

  it.each([1, 2])('v%s: words are as long on the line as they are, whatever they say; a picture is packed', async (v) => {
    const copied = (text: string): string => JSON.stringify({ t: 'copy', text })
    const [same, mixed] = ['a'.repeat(4000), Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 7919) % 251)).toString('hex')]
    expect(same.length).toBe(mixed.length)
    expect(await costOf(v, copied(same))).toBe(await costOf(v, copied(mixed)))
    expect(await costOf(v, copied(same))).toBeGreaterThan(4000)
    for (const t of ['status', 'error']) expect(await costOf(v, JSON.stringify({ t, message: same })), t).toBeGreaterThan(4000)
    for (const t of ['vframe', 'frame']) {
      const picture = JSON.stringify({ t, seq: 1, n: 1, data: randomBytes(12_000).toString('base64'), meta: { revision: 1 } })
      expect(await costOf(v, picture), t).toBeLessThan(picture.length * 0.8)
    }
  })

  it('is plain for a caller that asks for nothing', async () => {
    const { response } = await open(2, {})
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('stops reading the socket for a reader that has stalled, and goes on when it reads', async () => {
    const { upstream, state, response } = await open(2, { [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT })
    upstream.onOpen()
    // What no compressor makes small, so that the backlog is real.
    const chunk = (): string => JSON.stringify({ t: 'vframe', data: Buffer.from(Array.from({ length: 96 * 1024 }, () => Math.random() * 256)).toString('base64') })
    let sent = 0
    while (state.paused === 0 && sent < 16 * SOCKET_BRIDGE_HIGH) {
      const text = chunk()
      upstream.onMessage(text)
      sent += text.length
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    expect(state).toEqual({ paused: 1, resumed: 0 })
    response.resume()
    await expect.poll(() => state.resumed, { timeout: 5_000 }).toBe(1)
  })
})
