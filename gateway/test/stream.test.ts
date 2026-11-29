import { afterEach, describe, expect, it } from 'vitest'
import http, { type IncomingMessage } from 'node:http'
import { chat, makeWorld, type World } from './support/world'

/**
 * SSE GOES THROUGH UNBUFFERED: the first event reaches the client while the
 * upstream is still holding the stream open, and only then does the test let
 * the upstream finish. A buffering gateway would hang here.
 */

let world: World | null = null
afterEach(async () => {
  await world?.close()
  world = null
})

interface Streaming {
  readonly response: Promise<IncomingMessage>
  readonly request: http.ClientRequest
}

const stream = (origin: string, route: string, headers: Record<string, string>, body: unknown): Streaming => {
  const url = new URL(route, origin)
  let resolve: (answer: IncomingMessage) => void = () => undefined
  const response = new Promise<IncomingMessage>((done) => (resolve = done))
  const request = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, resolve)
  request.on('error', () => undefined)
  request.end(JSON.stringify(body))
  return { response, request }
}

const nextChunk = (answer: IncomingMessage): Promise<string> => new Promise((resolve) => answer.once('data', (chunk: Buffer) => resolve(chunk.toString('utf8'))))
const rest = (answer: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let text = ''
    answer.on('data', (chunk: Buffer) => void (text += chunk.toString('utf8')))
    answer.on('end', () => resolve(text))
    answer.on('error', () => resolve(text))
    answer.on('close', () => resolve(text))
  })

describe('streaming', () => {
  for (const [surface, route, headers] of [
    ['openai', '/v1/chat/completions', (pass: string) => ({ authorization: `Bearer ${pass}` })],
    ['anthropic', '/anthropic/v1/messages', (pass: string) => ({ 'x-api-key': pass, 'anthropic-version': '2023-06-01' })]
  ] as const) {
    it(`passes ${surface} SSE chunk by chunk, before the stream ends`, async () => {
      world = await makeWorld()
      let finish: () => void = () => undefined
      const finished = new Promise<void>((resolve) => (finish = resolve))
      world.upstream((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('event: one\ndata: {"n":1}\n\n')
        void finished.then(() => res.end('event: two\ndata: {"n":2}\n\n'))
      })
      const { response } = stream(world.origin, route, headers(world.signer.mint()), chat(undefined, { stream: true }))
      const answer = await response
      expect(answer.statusCode).toBe(200)
      expect(answer.headers['content-type']).toBe('text/event-stream')
      expect(await nextChunk(answer)).toBe('event: one\ndata: {"n":1}\n\n')
      const remaining = rest(answer)
      finish()
      expect(await remaining).toBe('event: two\ndata: {"n":2}\n\n')
    })
  }

  it('stops the upstream when the client goes away', async () => {
    world = await makeWorld()
    let upstreamClosed: () => void = () => undefined
    const closed = new Promise<void>((resolve) => (upstreamClosed = resolve))
    world.upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: 1\n\n')
      res.on('close', () => upstreamClosed())
    })
    const { response, request } = stream(world.origin, '/v1/chat/completions', { authorization: `Bearer ${world.signer.mint()}` }, chat(undefined, { stream: true }))
    await nextChunk(await response)
    request.destroy()
    await closed
  })

  it('ends a stream the upstream left idle, and answers 502 when nothing came at all', async () => {
    world = await makeWorld({ idleMs: 150 })
    world.upstream((req, res) => {
      if (req.url === '/v1/responses') return
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: 1\n\n')
    })
    const pass = world.signer.mint()
    const idle = await stream(world.origin, '/v1/chat/completions', { authorization: `Bearer ${pass}` }, chat(undefined, { stream: true })).response
    expect(await rest(idle)).toBe('data: 1\n\n')
    const silent = await stream(world.origin, '/v1/responses', { authorization: `Bearer ${pass}` }, { model: 'DeepSeek-V4.1-Flash-HS', input: 'x' }).response
    expect(silent.statusCode).toBe(502)
  })
})
