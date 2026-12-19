// POST /api/forward/<port> (mobile-api.ts) and the order in mobile-server.ts:
// a claim is minted only for the owner's paired device off the plain relay
// line, and a port name is answered by the forward gate ahead of the host gate.
import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { createForwardGate, setActiveForwardGate } from '../src/main/name-forward'
import { relayLineHeaders } from '../src/main/seal-proof'

const TOKEN = 'forward-pairing'
const ID = 'abcd1234-aaaa-bbbb-cccc-000000000001'
const VIA = `192-168-2-40.${ID}.d.cookrew.dev`

const servers: http.Server[] = []
afterEach(async () => {
  setActiveForwardGate(null)
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
    )
  )
})

async function start(): Promise<string> {
  const state = { name: 'W', dir: '/tmp', dirs: ['/tmp'], connections: [], nodes: [] }
  const deps = {
    pairingToken: TOKEN,
    store: Object.assign(new EventEmitter(), { focusedState: state, workspaceState: () => state }),
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) }
  } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    void handleMobileApi(request, response, url, deps).then((served) => {
      if (!served) response.writeHead(404).end()
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
}

const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }

describe('POST /api/forward/<port>', () => {
  it('mints a claim and the names it may be spent on, for the paired owner only', async () => {
    setActiveForwardGate(
      createForwardGate({
        naming: () => ({ deviceId: ID, zone: 'd.cookrew.dev' }),
        published: () => ['localhost', VIA],
        ownPorts: () => [8639, 8643],
        tlsPort: 8643
      })
    )
    const origin = await start()
    const ok = await fetch(`${origin}/api/forward/5173`, { method: 'POST', headers: auth, body: JSON.stringify({ path: '/app' }) })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { names: string[]; port: number; claim: string }
    expect(body.names).toEqual([`p5173--${VIA}`])
    expect(body.port).toBe(8643)
    expect(body.claim).toMatch(/^\/__cookrew\/claim\?t=[\w-]+\.[\w-]+$/)

    expect((await fetch(`${origin}/api/forward/5173`, { method: 'POST' })).status).toBe(401)
    expect((await fetch(`${origin}/api/forward/5173`, { method: 'POST', headers: { ...auth, ...relayLineHeaders() } })).status).toBe(403)
    expect((await fetch(`${origin}/api/forward/8643`, { method: 'POST', headers: auth })).status).toBe(403)
    expect((await fetch(`${origin}/api/forward/5173`, { method: 'POST', headers: auth, body: JSON.stringify({ path: '//evil.example' }) })).status).toBe(400)
  })

  it('says there is no name when this Mac has none', async () => {
    const origin = await start()
    const answer = await fetch(`${origin}/api/forward/5173`, { method: 'POST', headers: auth })
    expect(answer.status).toBe(409)
  })
})

describe('mobile-server order', () => {
  it('asks the forward gate before the host gate, on requests and on upgrades', () => {
    const source = readFileSync(new URL('../src/main/mobile-server.ts', import.meta.url), 'utf8')
    const handleAt = source.indexOf('export async function handle(')
    const inHandle = source.slice(handleAt)
    expect(inHandle.indexOf('activeForwardGate()?.request(')).toBeGreaterThan(0)
    expect(inHandle.indexOf('activeForwardGate()?.request(')).toBeLessThan(inHandle.indexOf('refuseMisdirected('))
    const upgradeAt = source.indexOf('export function handleUpgrade(')
    const inUpgrade = source.slice(upgradeAt, upgradeAt + 2500)
    expect(inUpgrade.indexOf('activeForwardGate()?.upgrade(')).toBeGreaterThan(0)
    expect(inUpgrade.indexOf('activeForwardGate()?.upgrade(')).toBeLessThan(inUpgrade.indexOf('refuseMisdirectedUpgrade('))
  })
})
