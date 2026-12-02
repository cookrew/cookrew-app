// A PAGE REPLICA'S INPUT NEVER COMES UP THE PLAIN RELAY LINE (mobile-api.ts · POST /api/socket-bridge/<id>).
//
// Opening and resuming a replica session were refused on the plain relay line,
// but the POST that carries the phone's taps and typing was not: a session
// opened sealed could be driven from the plain line. Here the real route, the
// real bridge, and the per-launch relay-line marker the relay's own dialer adds.
import http from 'node:http'
import { Socket, type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi } from '../src/main/mobile-api'
import { relayLineHeaders } from '../src/main/seal-proof'
import { createSocketBridge, type SocketBridge } from '../src/main/socket-bridge'
import type { LoopbackSocket, LoopbackSocketDeps } from '../src/main/ws-client'

function quietResponse(): { response: http.ServerResponse; id: () => string } {
  const request = new http.IncomingMessage(new Socket())
  request.headers['accept-encoding'] = 'identity'
  const response = new http.ServerResponse(request)
  let text = ''
  response.write = ((chunk: string) => {
    text += String(chunk)
    return true
  }) as typeof response.write
  response.writeHead = (() => response) as unknown as typeof response.writeHead
  response.end = (() => response) as unknown as typeof response.end
  return { response, id: () => (JSON.parse(/event: id\ndata: (.*)\n/.exec(text)?.[1] ?? '{}') as { id: string }).id }
}

const servers: http.Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function serve(bridge: SocketBridge): Promise<(id: string, body: unknown, headers?: Record<string, string>) => Promise<number>> {
  const deps = {
    pairingToken: 'PAIR',
    store: { focusedState: { nodes: [], connections: [] } },
    ptys: { get: () => undefined },
    turns: { list: () => [], seen: () => undefined },
    agents: { list: () => [] },
    ops: {},
    presets: [],
    socketBridge: bridge
  } as never
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    void handleMobileApi(request, response, url, deps).then((handled) => {
      if (!handled) response.writeHead(404).end()
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return (id, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port, path: `/api/socket-bridge/${id}`, method: 'POST', headers: { authorization: 'Bearer PAIR', 'content-type': 'application/json', ...headers } },
        (response) => {
          response.resume()
          response.on('end', () => resolve(response.statusCode ?? 0))
        }
      )
      request.on('error', reject)
      request.end(JSON.stringify(body))
    })
}

function rig(): { bridge: SocketBridge; upstream: LoopbackSocket; opened: () => void } {
  let deps: LoopbackSocketDeps | null = null
  const upstream = { send: vi.fn(), close: vi.fn(), pause: vi.fn(), resume: vi.fn() } as unknown as LoopbackSocket
  const bridge = createSocketBridge({ dial: (d) => ((deps = d), upstream) })
  return { bridge, upstream, opened: () => deps?.onOpen() }
}

describe('POST /api/socket-bridge/<id> for a page replica', () => {
  it('is refused on the plain relay line, and nothing reaches the replica socket', async () => {
    for (const v of [1, 2]) {
      const { bridge, upstream, opened } = rig()
      const down = quietResponse()
      expect(bridge.open('/api/browser/b1/replica', down.response, 'PAIR', { v, plainLine: false })).toBe(true)
      opened()
      const post = await serve(bridge)
      expect(await post(down.id(), { s: 1, m: ['{"t":"type","id":4,"value":"x"}'] }, relayLineHeaders()), `v${v}`).toBe(404)
      expect(upstream.send, `v${v}`).not.toHaveBeenCalled()
    }
  })

  it('is taken on the sealed or direct line, as before', async () => {
    for (const v of [1, 2]) {
      const { bridge, upstream, opened } = rig()
      const down = quietResponse()
      expect(bridge.open('/api/browser/b1/replica', down.response, 'PAIR', { v })).toBe(true)
      opened()
      const post = await serve(bridge)
      expect(await post(down.id(), { s: 1, m: ['{"t":"tap","id":4}'] }), `v${v}`).toBe(204)
      expect(upstream.send, `v${v}`).toHaveBeenCalledWith('{"t":"tap","id":4}')
    }
  })

  it('a live view is still driven from the plain line', async () => {
    const { bridge, upstream, opened } = rig()
    const down = quietResponse()
    expect(bridge.open('/api/browser/b1/stream', down.response, 'PAIR', { v: 2, plainLine: true })).toBe(true)
    opened()
    const post = await serve(bridge)
    expect(await post(down.id(), { s: 1, m: ['{"t":"key"}'] }, relayLineHeaders())).toBe(204)
    expect(upstream.send).toHaveBeenCalledWith('{"t":"key"}')
  })

  it('a forged relay-line marker is not the relay line (the sealed path is unaffected)', async () => {
    const { bridge, upstream, opened } = rig()
    const down = quietResponse()
    expect(bridge.open('/api/browser/b1/replica', down.response, 'PAIR', { v: 2 })).toBe(true)
    opened()
    const post = await serve(bridge)
    const [name] = Object.keys(relayLineHeaders())
    expect(await post(down.id(), { s: 1, m: ['{"t":"tap","id":5}'] }, { [name as string]: 'not-the-launch-value' })).toBe(204)
    expect(upstream.send).toHaveBeenCalledWith('{"t":"tap","id":5}')
  })
})
