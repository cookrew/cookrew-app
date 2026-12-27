import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { SSE_RETRY_MS, firstDataEventEnd, sseCut, forwardLoopback, loopbackPortAllowed, readLoopbackRequest } from '../src/main/loopback-forward'
import { EventEmitter } from 'node:events'

/**
 * THE MAC'S LOOPBACK, ON THE PHONE (owner 12-08): the phone app serves
 * 127.0.0.1:<port> on the phone and every request comes here, to the Mac's own
 * loopback port, over the console's line to the Mac. Only user ports, never the
 * phone API's own, and only what the phone sent.
 */
const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })))
})
async function app(answer: http.RequestListener): Promise<{ port: number; seen: http.IncomingMessage[] }> {
  const seen: http.IncomingMessage[] = []
  const server = http.createServer((req, res) => {
    seen.push(req)
    answer(req, res)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as net.AddressInfo).port, seen }
}

describe('the Mac’s loopback', () => {
  it('forwards a request to its port and carries the answer back byte for byte, every Set-Cookie apart', async () => {
    const { port, seen } = await app((req, res) => {
      res.writeHead(201, [['content-type', 'application/json'], ['set-cookie', 'a=1; Path=/'], ['set-cookie', 'b=2; Path=/; HttpOnly']])
      res.end(JSON.stringify({ path: req.url, method: req.method, cookie: req.headers.cookie, body: '' }))
    })
    const answer = await forwardLoopback(port, {
      method: 'POST',
      path: '/api/x?y=1',
      headers: [['cookie', 'sid=abc'], ['content-type', 'application/json'], ['connection', 'keep-alive']],
      body: Buffer.from('{"n":1}').toString('base64')
    })
    expect('error' in answer).toBe(false)
    if ('error' in answer) return
    expect(answer.status).toBe(201)
    expect(answer.headers.filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v)).toEqual(['a=1; Path=/', 'b=2; Path=/; HttpOnly'])
    const body = JSON.parse(Buffer.from(answer.body, 'base64').toString())
    expect(body).toEqual({ path: '/api/x?y=1', method: 'POST', cookie: 'sid=abc', body: '' })
    expect(seen[0].headers.host).toBe(`127.0.0.1:${port}`)
    expect(seen[0].headers['content-length']).toBe('7')
  })

  it('says so when nothing listens, and gives up on a server that never answers', async () => {
    const dead = await app((_req, res) => res.end())
    const { port } = dead
    servers.pop()?.close()
    expect(await forwardLoopback(port, { method: 'GET', path: '/', headers: [] })).toMatchObject({ error: 'unreachable', status: 502 })
  })

  it('answers an event stream that never ends with its opening burst of events and a retry (L281: the coboard stayed blank on the phone)', async () => {
    const { port } = await app((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write('event: skin\ndata: "paper"\n\n')
      res.write('data: {"rows":1}\n\n')
      res.write(': ping\n\n')
      // a later change waits for the page's next visit; the stream never ends, as the Note host's /stream
      setTimeout(() => res.write('data: {"rows":2}\n\n'), 600)
    })
    const started = Date.now()
    const answer = await forwardLoopback(port, { method: 'GET', path: '/api/d/room/stream', headers: [['accept', 'text/event-stream']] })
    expect(Date.now() - started).toBeLessThan(2000)
    expect('error' in answer).toBe(false)
    if ('error' in answer) return
    expect(answer.status).toBe(200)
    expect(answer.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1]).toBe('text/event-stream')
    expect(Buffer.from(answer.body, 'base64').toString()).toBe(`retry: ${SSE_RETRY_MS}\n\nevent: skin\ndata: "paper"\n\ndata: {"rows":1}\n\n: ping\n\n`)
  })

  it('keeps only whole events of a stream', () => {
    expect(sseCut(Buffer.from('data: 1\n\ndata: {"half')).toString()).toBe(`retry: ${SSE_RETRY_MS}\n\ndata: 1\n\n`)
    expect(sseCut(Buffer.from(': hi')).toString()).toBe(`retry: ${SSE_RETRY_MS}\n\n: hi`)
  })

  it('finds the end of a stream’s first data event, across line endings', () => {
    expect(firstDataEventEnd(': ping\n\n')).toBe(0)
    expect(firstDataEventEnd('data: {"a"')).toBe(0)
    expect(firstDataEventEnd(': ping\n\ndata: x\n\nmore')).toBe(17)
    expect(firstDataEventEnd('id: 1\r\ndata: x\r\n\r\n')).toBe(18)
    expect(firstDataEventEnd('event: e\ndata\n\n')).toBe(15)
  })

  it('takes user ports of this Mac only', () => {
    expect(loopbackPortAllowed(5417, [])).toBe(true)
    expect(loopbackPortAllowed(80, [])).toBe(false)
    expect(loopbackPortAllowed(0, [])).toBe(false)
    expect(loopbackPortAllowed(70000, [])).toBe(false)
    expect(loopbackPortAllowed(54795, [54795])).toBe(false)
    expect(loopbackPortAllowed(54795, [54796])).toBe(true)
  })

  it('refuses anything that is not a plain request', () => {
    expect(readLoopbackRequest({ method: 'GET', path: '/a', headers: [] })).toMatchObject({ method: 'GET', path: '/a' })
    for (const bad of [
      { method: 'TRACE', path: '/', headers: [] },
      { method: 'GET', path: 'http://evil/', headers: [] },
      { method: 'GET', path: '//evil', headers: [] },
      { method: 'GET', path: '/\r\nHost: evil', headers: [] },
      { method: 'GET', path: '/', headers: [['a', 'b\r\nX: y']] },
      { method: 'GET', path: '/', headers: 'nope' },
      // What Node refuses to build a request of: asked for, it threw.
      { method: 'GET', path: '/a b', headers: [] },
      { method: 'GET', path: '/a\tb', headers: [] },
      { method: 'GET', path: '/路', headers: [] }
    ]) expect(readLoopbackRequest(bad), JSON.stringify(bad)).toBeNull()
  })
})

describe('the route', () => {
  it('is owner-only and never on the plain relay line', async () => {
    const { handleMobileApi } = await import('../src/main/mobile-api')
    const { relayLineHeaders } = await import('../src/main/seal-proof')
    const { port } = await app((_req, res) => res.end('mac'))
    const api = {
      pairingToken: 'pairing-token-1234567890',
      store: Object.assign(new EventEmitter(), { focusedState: { nodes: [] }, workspaceState: () => ({ nodes: [] }) }),
      turns: Object.assign(new EventEmitter(), { list: () => [] }),
      ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) }
    } as unknown as Parameters<typeof handleMobileApi>[3]
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
      void handleMobileApi(request, response, url, api).then((served) => { if (!served) response.writeHead(404).end() })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    const auth = { authorization: 'Bearer pairing-token-1234567890', 'content-type': 'application/json' }
    const ask = { method: 'GET', path: '/', headers: [] }
    const post = (route: string, headers: Record<string, string>) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(ask) }).then((r) => r.status)
    // The API's own gate answers first when nobody is presented: 401, or this route's 403.
    expect([401, 403], 'no credential').toContain(await post(`/api/loopback/${port}`, { 'content-type': 'application/json' }))
    expect(await post(`/api/loopback/${port}`, { ...auth, ...relayLineHeaders() }), 'plain relay line').toBe(403)
    expect(await post('/api/loopback/80', auth), 'a reserved port').toBe(403)
    const own = (server.address() as net.AddressInfo).port
    expect(await post(`/api/loopback/${own}`, auth), 'the phone API\'s own port').toBe(403)
    // Whichever of its ports the phone came in on, none of the daemon's own is forwarded to: a
    // phone on the TLS port asked for the plain one, and arrived there as this machine.
    const { OWN_PORTS } = await import('../src/main/mobile-ports')
    expect(OWN_PORTS).toHaveLength(3)
    for (const mine of OWN_PORTS) expect(await post(`/api/loopback/${mine}`, auth), `the daemon's own port ${mine}`).toBe(403)
    const ok = await fetch(`${origin}/api/loopback/${port}`, { method: 'POST', headers: auth, body: JSON.stringify(ask) })
    expect(ok.status).toBe(200)
    expect(Buffer.from((await ok.json()).body, 'base64').toString()).toBe('mac')

    // It holds what its caller sent: inside a seal it crosses as long as it is, and otherwise as every answer does.
    const { sealProofHeaders } = await import('../src/main/seal-proof')
    const long = await app((_req, res) => res.end('the same words again '.repeat(4000)))
    const encodingOf = (headers: Record<string, string>) =>
      fetch(`${origin}/api/loopback/${long.port}`, { method: 'POST', headers: { ...auth, 'accept-encoding': 'gzip', ...headers }, body: JSON.stringify(ask) }).then(async (r) => (await r.arrayBuffer(), r.headers.get('content-encoding')))
    expect(await encodingOf({})).toBe('gzip')
    expect(await encodingOf(sealProofHeaders())).toBeNull()
  })
})
