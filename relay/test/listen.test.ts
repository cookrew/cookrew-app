import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { listen } from '../src/server'

/**
 * A LISTENER OF THE RELAY HEARS ITS OWN ERRORS ONCE BOUND: one nobody hears is
 * thrown, and that ended the relay with every line it held.
 */

const open: http.Server[] = []
afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections()
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
const made = (): http.Server => {
  const server = http.createServer((_request, response) => response.end('ok'))
  open.push(server)
  return server
}

describe('a bound listener', () => {
  it('logs an error of its own and takes the next connection', async () => {
    const lines: string[] = []
    const server = made()
    const bound = await listen(server, { host: '127.0.0.1', port: 0 }, 'listen.test', (line) => lines.push(line))
    expect(() => server.emit('error', Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' }))).not.toThrow()
    expect(() => server.emit('error', new Error('no code on this one'))).not.toThrow()
    expect(lines).toEqual(['listen.test: EMFILE', 'listen.test: no code on this one'])
    expect(await (await fetch(`http://127.0.0.1:${bound.port}/`)).text()).toBe('ok')
  })

  it('still refuses to start on a port that is taken, and says which', async () => {
    const bound = await listen(made(), { host: '127.0.0.1', port: 0 }, 'listen.first', () => undefined)
    await expect(listen(made(), { host: '127.0.0.1', port: bound.port }, 'listen.second', () => undefined)).rejects.toThrow(
      `listen.second: cannot listen on 127.0.0.1:${bound.port} (EADDRINUSE)`
    )
  })
})
