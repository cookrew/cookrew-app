import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { pipeLoopbackLive } from '../src/main/loopback-live'
import type { LoopbackRequest } from '../src/main/loopback-forward'

/**
 * THE MAC'S LOOPBACK, LIVE (owner 12-18, L281): the page's answer crosses to the phone as it
 * comes, framed as an event stream (head, base64 pieces, end), so a stream that never ends
 * (the coboard's /stream) is live on the phone, and a page's bytes come through unchanged.
 */
const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })))
})

async function listen(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as net.AddressInfo).port
}

type Frame = { event: string; data: string }

/** Read the live route's frames as they come; `until` says when to stop reading. */
async function frames(routePort: number, until: (got: Frame[]) => boolean, signal?: AbortSignal): Promise<Frame[]> {
  const res = await fetch(`http://127.0.0.1:${routePort}/`, { method: 'POST', signal })
  expect(res.headers.get('content-type')).toBe('text/event-stream')
  const reader = res.body!.getReader()
  const got: Frame[] = []
  let text = ''
  while (!until(got)) {
    const { value, done } = await reader.read()
    if (done) break
    text += new TextDecoder().decode(value)
    let cut = text.indexOf('\n\n')
    while (cut >= 0) {
      const block = text.slice(0, cut)
      text = text.slice(cut + 2)
      cut = text.indexOf('\n\n')
      if (block.startsWith(':')) continue
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message'
      const data = /^data: (.*)$/m.exec(block)?.[1] ?? ''
      got.push({ event, data })
    }
  }
  await reader.cancel().catch(() => {})
  return got
}

const route = (port: number, ask: LoopbackRequest) => listen((_req, res) => pipeLoopbackLive(port, ask, res))
const bytesOf = (got: Frame[]) => Buffer.concat(got.filter((f) => f.event === 'message').map((f) => Buffer.from(f.data, 'base64')))

describe('the Mac’s loopback, live', () => {
  it('says the request was bad when Node refuses to build it, and ends: nothing is thrown, no ping is left', async () => {
    const refuses = (() => { throw new TypeError('Invalid character in header content') }) as unknown as typeof http.request
    let thrown: unknown = null
    const routePort = await listen((_req, res) => {
      try {
        pipeLoopbackLive(9, { method: 'GET', path: '/', headers: [['x-note', 'caf\u00e9 \u8def']] }, res, refuses)
      } catch (error) {
        thrown = error
        res.destroy()
      }
    })
    const got = await frames(routePort, (seen) => seen.some((f) => f.event === 'fail'))
    expect(thrown).toBeNull()
    expect(got).toEqual([{ event: 'fail', data: JSON.stringify({ error: 'bad_request', status: 400 }) }])
  })

  it('carries a stream that never ends as it comes, each event the moment the page writes it', async () => {
    let later: NodeJS.Timeout | undefined
    const page = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"rows":1}\n\n')
      later = setTimeout(() => res.write('data: {"rows":2}\n\n'), 300)
    })
    const started = Date.now()
    const got = await frames(await route(page, { method: 'GET', path: '/api/d/room/stream', headers: [] }), (g) => bytesOf(g).toString().includes('"rows":2'))
    clearTimeout(later)
    expect(got[0].event).toBe('head')
    const head = JSON.parse(got[0].data)
    expect(head.status).toBe(200)
    expect(head.headers).toContainEqual(['content-type', 'text/event-stream'])
    expect(bytesOf(got).toString()).toBe('data: {"rows":1}\n\ndata: {"rows":2}\n\n')
    expect(got.some((f) => f.event === 'end')).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('carries a page’s bytes unchanged, its request body and headers to the page, and says when the answer is whole', async () => {
    const blob = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7) % 256))
    let seen: { method?: string; cookie?: string; body?: string } = {}
    const page = await listen((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        seen = { method: req.method, cookie: req.headers.cookie, body: Buffer.concat(chunks).toString() }
        res.writeHead(201, [['content-type', 'application/octet-stream'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']])
        res.end(blob)
      })
    })
    const got = await frames(await route(page, { method: 'POST', path: '/x', headers: [['cookie', 'sid=1']], body: Buffer.from('hi').toString('base64') }), (g) => g.some((f) => f.event === 'end'))
    expect(seen).toEqual({ method: 'POST', cookie: 'sid=1', body: 'hi' })
    const head = JSON.parse(got[0].data)
    expect(head.status).toBe(201)
    expect(head.headers.filter(([k]: [string]) => k === 'set-cookie')).toEqual([['set-cookie', 'a=1'], ['set-cookie', 'b=2']])
    expect(bytesOf(got).equals(blob)).toBe(true)
    expect(got.at(-1)?.event).toBe('end')
  })

  it('says so when nothing listens on the port', async () => {
    const dead = await listen((_req, res) => res.end())
    const gone = servers.pop()!
    await new Promise<void>((resolve) => gone.close(() => resolve()))
    const got = await frames(await route(dead, { method: 'GET', path: '/', headers: [] }), (g) => g.some((f) => f.event === 'fail'))
    expect(got.find((f) => f.event === 'fail')?.data).toContain('unreachable')
  })

  it('ends the request to the page when the phone goes', async () => {
    let closed: () => void = () => {}
    const pageGone = new Promise<void>((resolve) => { closed = resolve })
    const page = await listen((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': open\n\n')
      req.socket.on('close', () => closed())
    })
    const phone = new AbortController()
    await frames(await route(page, { method: 'GET', path: '/s', headers: [] }), (g) => g.length > 0, phone.signal)
    phone.abort()
    await expect(Promise.race([pageGone.then(() => 'gone'), new Promise((r) => setTimeout(() => r('still open'), 2000))])).resolves.toBe('gone')
  })
})
