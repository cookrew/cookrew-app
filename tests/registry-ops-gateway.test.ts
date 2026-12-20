import { afterEach, describe, expect, it } from 'vitest'
import http, { type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fetchOpsUsage, readModelsOrigin } from '../registry/src/ops-gateway'

/** The registry's client for the gateway's ops read (security review L2): https only, never a redirect. */

describe('readModelsOrigin', () => {
  it('takes an https origin, off, and plain loopback only in dev', () => {
    expect(readModelsOrigin('https://models.cookrew.dev', false)).toEqual({ ok: true, origin: 'https://models.cookrew.dev' })
    expect(readModelsOrigin('off', false)).toEqual({ ok: true, origin: null })
    expect(readModelsOrigin('http://127.0.0.1:8790', true)).toEqual({ ok: true, origin: 'http://127.0.0.1:8790' })
    for (const bad of ['http://models.cookrew.dev', 'http://127.0.0.1:8790', 'https://models.cookrew.dev/x', 'https://a:b@models.cookrew.dev', 'ftp://x', 'nonsense']) {
      expect(readModelsOrigin(bad, false)).toEqual({ ok: false })
    }
    expect(readModelsOrigin('http://evil.example', true)).toEqual({ ok: false })
  })
})

describe('fetchOpsUsage', () => {
  let servers: Server[] = []
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise((resolve) => { s.closeAllConnections(); s.close(resolve) })))
    servers = []
  })
  const serve = async (handler: http.RequestListener): Promise<string> => {
    const server = http.createServer(handler)
    servers = [...servers, server]
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  it('does not follow a redirect, so the pass never reaches another origin', async () => {
    let elsewhere: string | undefined
    const other = await serve((req, res) => {
      elsewhere = req.headers.authorization ?? 'asked without a pass'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
    const gateway = await serve((_req, res) => {
      res.writeHead(302, { location: `${other}/cookrew/ops/usage` })
      res.end()
    })
    expect(await fetchOpsUsage(gateway, 'body.signature', ['alice'])).toBeNull()
    expect(elsewhere).toBeUndefined()
  })
})
