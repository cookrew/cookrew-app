import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createOwnerDoor, fromOwnerDoor, ownerDoorPathOf, OWNER_DOOR_SCHEME } from '../src/main/owner-door'

/**
 * THE OWNER'S OWN DOOR (main/owner-door.ts): the machine's HTTP API answered in
 * process for the owner's window, on no port, known by the stream it came on.
 */

const AT = `${OWNER_DOOR_SCHEME}://this`

const servers: http.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

/** A server with a handler and no listener, as mobile-server's is for the door. */
function serverWith(handler: http.RequestListener): http.Server {
  const server = http.createServer(handler)
  servers.push(server)
  return server
}

const readBody = async (request: http.IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

describe('an own-door address', () => {
  it('names an /api path of this machine and nothing else', () => {
    expect(ownerDoorPathOf(`${AT}/api/workspace`)).toBe('/api/workspace')
    expect(ownerDoorPathOf(`${AT}/api/terminal/a%2Fb/turns?after=3&limit=20`)).toBe('/api/terminal/a%2Fb/turns?after=3&limit=20')
    expect(ownerDoorPathOf(`${AT}/api`)).toBe('/api')
    expect(ownerDoorPathOf(`${AT}/`)).toBeNull()
    expect(ownerDoorPathOf(`${AT}/index.html`)).toBeNull()
    expect(ownerDoorPathOf(`${AT}/apiary`)).toBeNull()
    expect(ownerDoorPathOf(`${OWNER_DOOR_SCHEME}://other/api/workspace`)).toBeNull()
    expect(ownerDoorPathOf(`${OWNER_DOOR_SCHEME}://user@this/api/workspace`)).toBeNull()
    expect(ownerDoorPathOf('http://127.0.0.1:8639/api/workspace')).toBeNull()
    expect(ownerDoorPathOf('cookrew-machine://0f8c7b1e-1234-4abc-9def-0123456789ab/api/m/x')).toBeNull()
    expect(ownerDoorPathOf('not a url')).toBeNull()
  })
})

describe('a request through the door', () => {
  it('reaches the machine’s handler as this machine talking to itself, marked as the owner’s', async () => {
    const seen: Array<Record<string, unknown>> = []
    const door = createOwnerDoor(
      serverWith(async (request, response) => {
        seen.push({
          method: request.method,
          url: request.url,
          host: request.headers.host,
          owner: fromOwnerDoor(request),
          peer: request.socket.remoteAddress,
          relay: request.headers['x-cookrew-relay'],
          origin: request.headers.origin,
          cookie: request.headers.cookie,
          auth: request.headers.authorization,
          body: await readBody(request)
        })
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ ok: true }))
      })
    )
    const answer = await door.handle(
      new Request(`${AT}/api/nodes/n1?seat=w1`, {
        method: 'POST',
        // What only a bridge may say, and what a browser would add, never pass the door.
        headers: { 'content-type': 'application/json', authorization: 'Bearer x', 'x-cookrew-relay': '1', origin: 'https://evil.example', cookie: 'a=b' },
        body: JSON.stringify({ name: 'Scout' })
      })
    )
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-type')).toBe('application/json')
    expect(await answer.json()).toEqual({ ok: true })
    expect(seen).toEqual([
      {
        method: 'POST',
        url: '/api/nodes/n1?seat=w1',
        host: '127.0.0.1',
        owner: true,
        peer: '127.0.0.1',
        relay: undefined,
        origin: undefined,
        cookie: undefined,
        auth: 'Bearer x',
        body: '{"name":"Scout"}'
      }
    ])
  })

  it('a request off a listener is never the owner’s', async () => {
    let owner: boolean | null = null
    const server = serverWith((request, response) => {
      owner = fromOwnerDoor(request)
      response.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    await fetch(`http://127.0.0.1:${port}/api/workspace`)
    expect(owner).toBe(false)
    expect(fromOwnerDoor({ socket: null })).toBe(false)
    expect(fromOwnerDoor({})).toBe(false)
  })

  it('carries the answer’s status and words, a refusal as it is', async () => {
    const door = createOwnerDoor(
      serverWith((_request, response) => {
        response.writeHead(409, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'That name is taken.' }))
      })
    )
    const answer = await door.handle(new Request(`${AT}/api/workspaces/rename`, { method: 'POST', body: '{}' }))
    expect(answer.status).toBe(409)
    expect(await answer.json()).toEqual({ error: 'That name is taken.' })
  })

  it('an answer with no body has none', async () => {
    const door = createOwnerDoor(
      serverWith((_request, response) => {
        response.writeHead(204)
        response.end()
      })
    )
    const answer = await door.handle(new Request(`${AT}/api/nodes/n1`, { method: 'DELETE' }))
    expect(answer.status).toBe(204)
    expect(answer.body).toBeNull()
  })

  it('what is not an /api address is refused before the handler', async () => {
    let asked = 0
    const door = createOwnerDoor(serverWith((_request, response) => {
      asked += 1
      response.end('page')
    }))
    for (const url of [`${AT}/`, `${AT}/assets/app.wasm`, `${OWNER_DOOR_SCHEME}://other/api/workspace`]) {
      expect((await door.handle(new Request(url))).status).toBe(404)
    }
    expect(asked).toBe(0)
  })

  it('a large body crosses whole, both ways', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 7)
    const door = createOwnerDoor(
      serverWith(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        response.writeHead(200, { 'content-type': 'application/octet-stream' })
        response.end(Buffer.concat(chunks))
      })
    )
    const answer = await door.handle(new Request(`${AT}/api/attachments?name=a.bin`, { method: 'POST', body: big }))
    const back = Buffer.from(await answer.arrayBuffer())
    expect(back.byteLength).toBe(big.byteLength)
    expect(back.equals(big)).toBe(true)
  })

  it('requests do not wait on one another: a stream left open holds nothing up', async () => {
    let streams = 0
    const door = createOwnerDoor(
      serverWith((request, response) => {
        if (request.url === '/api/events') {
          streams += 1
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          response.write('event: workspace\ndata: {"n":1}\n\n')
          return // left open
        }
        response.end('quick')
      })
    )
    const stream = await door.handle(new Request(`${AT}/api/events`))
    const reader = stream.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('event: workspace')
    // While it stays open, others are answered.
    for (let i = 0; i < 5; i += 1) expect(await (await door.handle(new Request(`${AT}/api/skin`))).text()).toBe('quick')
    expect(streams).toBe(1)
    await reader.cancel()
  })

  it('letting go of an answer ends the request under it', async () => {
    let closed = false
    let opened: () => void = () => undefined
    const open = new Promise<void>((resolve) => (opened = resolve))
    const door = createOwnerDoor(
      serverWith((request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(':ok\n\n')
        request.on('close', () => {
          closed = true
        })
        opened()
      })
    )
    const answer = await door.handle(new Request(`${AT}/api/events`))
    await open
    await answer.body!.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(closed).toBe(true)
  })

  it('an abort before the answer ends the request, and says so', async () => {
    let closed = false
    const door = createOwnerDoor(
      serverWith((request) => {
        request.on('close', () => {
          closed = true
        })
        // never answers
      })
    )
    const cut = new AbortController()
    const pending = door.handle(new Request(`${AT}/api/slow`, { signal: cut.signal }))
    await new Promise((resolve) => setTimeout(resolve, 10))
    cut.abort()
    expect((await pending).status).toBe(499)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(closed).toBe(true)
  })

  it('a handler that throws is a 5xx, not a hung call', async () => {
    const server = http.createServer((request, response) => {
      void (async () => {
        throw new Error('boom')
      })().catch((error: Error) => {
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: error.message }))
      })
      void request
    })
    servers.push(server)
    const answer = await createOwnerDoor(server).handle(new Request(`${AT}/api/x`))
    expect(answer.status).toBe(500)
    expect(await answer.json()).toEqual({ error: 'boom' })
  })
})
