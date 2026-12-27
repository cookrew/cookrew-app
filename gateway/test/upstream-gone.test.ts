import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createUpstream, type Forwarded } from '../src/upstream'

/**
 * A CLIENT THAT LEFT BEFORE ITS CALL WENT UPSTREAM. The gateway learns it while
 * it waits for the account's key; what it forwards after that has nobody to
 * answer, and the answer's own end is the only thing that settled a call.
 */

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

const open: http.Server[] = []
afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('a client that left before its call went upstream', () => {
  it('is not asked for upstream, and the call is settled', async () => {
    let asked = 0
    const model = http.createServer((_request, response) => {
      asked += 1
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {}\n\n')
    })
    open.push(model)
    const upstream = createUpstream({ base: `http://127.0.0.1:${await listen(model)}`, idleMs: 600_000, totalMs: 3_600_000 })

    const settled = new Promise<Forwarded | 'never'>((resolve) => {
      const front = http.createServer((request, response) => {
        // The gateway's place: the client is gone, and only then is its call forwarded.
        response.on('close', () => {
          const input = { surface: 'openai' as const, path: '/v1/chat/completions', body: Buffer.from('{}'), clientHeaders: request.headers, apiKey: 'a-test-key' }
          void Promise.race([upstream.forward(input, response), new Promise<'never'>((wait) => setTimeout(() => wait('never'), 1_500))]).then(resolve)
        })
      })
      open.push(front)
      void listen(front).then((port) => {
        const leaving = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions' })
        leaving.on('error', () => undefined)
        leaving.end('{}', () => setTimeout(() => leaving.destroy(), 20))
      })
    })

    expect(await settled).toEqual({ kind: 'unavailable', charge: { kind: 'none' } })
    expect(asked).toBe(0)
  })
})
