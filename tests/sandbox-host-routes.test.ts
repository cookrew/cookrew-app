import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { handleSandboxRoutes, HOST_FAILED, NOT_A_HOST } from '../src/main/sandbox-host/routes'
import type { SandboxCreateInput, SandboxHost } from '../src/main/sandbox-host/host'

/**
 * A HOST'S SANDBOXES ON ITS LOCAL API (main/sandbox-host/routes.ts): the owner's
 * pairing only, 404 on a computer that makes none, and the body cut to a name
 * and a first task.
 */

function fakeHost(available = true) {
  const asked: SandboxCreateInput[] = []
  const destroyed: unknown[] = []
  const host: SandboxHost = {
    available: () => available,
    list: async () => ({ ok: true, value: [{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready', deviceId: 'd1', error: null }] }),
    create: async (input) => {
      asked.push(input)
      return { ok: true, value: { sandboxId: 'isb-2', name: 'Sandbox 2' } }
    },
    destroy: async (id) => {
      destroyed.push(id)
      return { ok: true, value: { removedDevice: true } }
    }
  }
  return { host, asked, destroyed }
}

let server: http.Server | null = null
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
})

async function serve(host: SandboxHost | null, owner: boolean): Promise<string> {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    void handleSandboxRoutes(request, response, url, { host, owner }).then((handled) => {
      if (!handled) {
        response.statusCode = 418
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('handleSandboxRoutes', () => {
  it('lists, makes and takes away for the owner', async () => {
    const fake = fakeHost()
    const base = await serve(fake.host, true)
    const listed = await fetch(`${base}/api/sandboxes`)
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ ok: true, sandboxes: [{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready', deviceId: 'd1', error: null }] })
    const made = await fetch(`${base}/api/sandboxes`, { method: 'POST', body: JSON.stringify({ name: 'X', firstTask: 'hi', model: 'evil/model', template: 'other' }) })
    expect(made.status).toBe(201)
    expect(fake.asked).toEqual([{ name: 'X', firstTask: 'hi' }])
    const gone = await fetch(`${base}/api/sandboxes/isb-1/destroy`, { method: 'POST' })
    expect(gone.status).toBe(200)
    expect(fake.destroyed).toEqual(['isb-1'])
  })

  it('answers a fixed sentence when the host throws, never the error itself', async () => {
    const fake = fakeHost()
    const broken = { ...fake.host, list: async () => { throw new Error('require() of /home/ubuntu/secret/path failed e2b_abc123') } } as SandboxHost
    const base = await serve(broken, true)
    const answer = await fetch(`${base}/api/sandboxes`)
    expect(answer.status).toBe(500)
    const text = await answer.text()
    expect(JSON.parse(text)).toEqual(HOST_FAILED)
    expect(text).not.toContain('/home/ubuntu')
    expect(text).not.toContain('e2b_abc123')
  })

  it('refuses anyone but the owner before E2B is asked anything', async () => {
    const fake = fakeHost()
    const base = await serve(fake.host, false)
    for (const [method, route] of [['GET', '/api/sandboxes'], ['POST', '/api/sandboxes'], ['POST', '/api/sandboxes/isb-1/destroy']] as const) {
      expect((await fetch(`${base}${route}`, { method })).status, `${method} ${route}`).toBe(403)
    }
    expect(fake.asked).toEqual([])
    expect(fake.destroyed).toEqual([])
  })

  it('a computer that makes no sandboxes answers 404 not a sandbox host', async () => {
    for (const host of [null, fakeHost(false).host]) {
      const base = await serve(host, true)
      const answer = await fetch(`${base}/api/sandboxes`)
      expect(answer.status).toBe(404)
      expect(await answer.json()).toEqual(NOT_A_HOST)
      await new Promise<void>((resolve) => server?.close(() => resolve()))
      server = null
    }
  })

  it('leaves every other route alone, and answers a wrong method plainly', async () => {
    const base = await serve(fakeHost().host, true)
    expect((await fetch(`${base}/api/sandboxes/isb-1`)).status).toBe(418)
    expect((await fetch(`${base}/api/state`)).status).toBe(418)
    expect((await fetch(`${base}/api/sandboxes/isb-1/destroy`)).status).toBe(405)
    expect((await fetch(`${base}/api/sandboxes`, { method: 'DELETE' })).status).toBe(405)
  })
})
