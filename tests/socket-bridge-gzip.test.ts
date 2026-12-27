import http from 'node:http'
import type net from 'node:net'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { STREAM_GZIP_HEADER } from '../src/main/mobile-http'
import { SOCKET_BRIDGE_HIGH, createSocketBridge } from '../src/main/socket-bridge'
import type { LoopbackSocket, LoopbackSocketDeps } from '../src/main/ws-client'

/**
 * The live view's stream through a compressor, over a real socket: what the compressor still holds is
 * neither lost at the end nor left out of the count that stops the socket's reading.
 */
describe('a bridged stream that is compressed', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => cleanup.splice(0).forEach((run) => run()))

  const open = async (v: number, headers: Record<string, string>) => {
    let upstream!: LoopbackSocketDeps
    const state = { paused: 0, resumed: 0 }
    const socket = { send: () => undefined, close: () => undefined, pause: () => void (state.paused += 1), resume: () => void (state.resumed += 1) }
    const bridge = createSocketBridge({ dial: (deps) => ((upstream = deps), socket as unknown as LoopbackSocket) })
    const server = http.createServer((_request, response) => void bridge.open('/api/browser/b1/stream', response, 'tok', { v }))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/', headers }, resolve)
      request.on('error', reject)
      cleanup.push(() => request.destroy())
    })
    cleanup.push(() => server.close())
    return { upstream, state, response }
  }
  const whole = (response: http.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const parts: Buffer[] = []
      response.on('data', (part: Buffer) => parts.push(part))
      response.on('end', () => resolve(Buffer.concat(parts)))
      response.on('error', reject)
    })

  for (const v of [1, 2]) {
    for (const [name, headers] of [['its own header', { [STREAM_GZIP_HEADER]: '1' }], ['accept-encoding', { 'accept-encoding': 'gzip' }]] as const) {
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

  it('is plain for a caller that asks for nothing', async () => {
    const { response } = await open(2, {})
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('stops reading the socket for a reader that has stalled, and goes on when it reads', async () => {
    const { upstream, state, response } = await open(2, { [STREAM_GZIP_HEADER]: '1' })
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
