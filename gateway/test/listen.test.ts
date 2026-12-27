import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { listenOn } from '../src/listen'

/**
 * THE GATEWAY'S SERVER HEARS ITS OWN ERRORS ONCE BOUND: one nobody hears is
 * thrown, and that ended the gateway under every call in flight.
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

describe('the bound server', () => {
  it('hands on each error of its own and takes the next connection', async () => {
    const codes: string[] = []
    const server = made()
    const port = await listenOn(server, 0, '127.0.0.1', (code) => codes.push(code))
    for (const code of ['EMFILE', 'ENFILE']) expect(() => server.emit('error', Object.assign(new Error(`accept ${code}`), { code }))).not.toThrow()
    expect(() => server.emit('error', new Error('no code on this one'))).not.toThrow()
    expect(codes).toEqual(['EMFILE', 'ENFILE', 'unknown'])
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ok')
  })

  it('still refuses to start on a port that is taken', async () => {
    const port = await listenOn(made(), 0, '127.0.0.1', () => undefined)
    await expect(listenOn(made(), port, '127.0.0.1', () => undefined)).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })
})
