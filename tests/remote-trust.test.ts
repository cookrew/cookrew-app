import { readFileSync } from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { NODE_ROUTES } from '../src/main/mobile-slug-route'
import { remoteMachineCall } from '../src/shared/remote-machine-calls'
import { launchCheckRoute, launchFailureOf, trustCall } from '../src/renderer/src/zoom/remote-machine'

/**
 * A CARD'S TRUST THIS FOLDER, PRESSED AWAY FROM ITS MACHINE (owner 2026-11-29:
 * another machine's popped card is this machine's card, its fix button too).
 * The machine answers the question on its own API; another machine of the
 * account reaches it through the relay's allow-list; the phone, the console
 * and the guest through their remote api.
 */

const failure = { kind: 'folder-untrusted', why: 'Claude asks before it works in /home/ubuntu.', fix: 'Trust it once.', blocked: true, exitCode: null, lastLines: ['a', 'b'], at: 5 }

describe('POST /api/terminal/:id/trust (the machine answers it)', () => {
  const PAIRING = 'pairing-token-123'
  const WALL = 'wall-token-456'
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })
  const start = async (ops: Record<string, unknown>): Promise<number> => {
    const deps = { pairingToken: PAIRING, wallToken: WALL, ops } as unknown as MobileApiDeps
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
      void handleMobileApi(request, response, url, deps).then((handled) => {
        if (!handled) response.writeHead(404).end()
      })
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (server.address() as net.AddressInfo).port
  }
  const call = async (port: number, method: string, p: string, token: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
  }

  it('trusts through the card’s own op and answers what it did and what still stands', async () => {
    const trustCardFolder = vi.fn(() => ({ outcome: 'trusted', failure: null, dir: '/home/ubuntu' }))
    const port = await start({ trustCardFolder })
    expect(await call(port, 'POST', '/api/terminal/t-1/trust', PAIRING)).toEqual({ status: 200, body: { outcome: 'trusted', failure: null } })
    expect(trustCardFolder).toHaveBeenCalledWith('t-1')
  })

  it('a refusal is a 400 in the op’s words; a build without the op says so', async () => {
    const refused = await start({ trustCardFolder: () => { throw new Error("A served card's folder is its own sandbox") } })
    expect(await call(refused, 'POST', '/api/terminal/t-1/trust', PAIRING)).toEqual({ status: 400, body: { error: "A served card's folder is its own sandbox" } })
    const old = await start({})
    expect((await call(old, 'POST', '/api/terminal/t-1/trust', PAIRING)).status).toBe(501)
  })

  it('the wall’s read-only token cannot give the answer', async () => {
    const trustCardFolder = vi.fn(() => ({ outcome: 'trusted', failure: null }))
    const port = await start({ trustCardFolder })
    expect((await call(port, 'POST', '/api/terminal/t-1/trust', WALL)).status).toBeGreaterThanOrEqual(400)
    expect(trustCardFolder).not.toHaveBeenCalled()
  })

  it('never under a slug: a served caller cannot reach it', () => {
    expect(NODE_ROUTES.some((route) => route.test('/api/terminal/t-1/trust'))).toBe(false)
  })
})

describe('another machine of the account reaches it, and nothing near it', () => {
  it('asks why a card cannot start, and gives the trust, by id', () => {
    expect(remoteMachineCall('GET', launchCheckRoute('t-1'))).toEqual({ method: 'GET', route: 'api/terminal/t-1/launch-check', binary: false })
    expect(remoteMachineCall('POST', trustCall({ id: 't-1' }).route)).toEqual({ method: 'POST', route: 'api/terminal/t-1/trust', binary: false })
  })

  it('not by the other method, not an id that is not plain, not a workspace’s folders', () => {
    for (const [method, route] of [
      ['GET', 'api/terminal/t-1/trust'],
      ['POST', 'api/terminal/t-1/launch-check'],
      ['POST', 'api/terminal/../trust'],
      ['POST', 'api/terminal/t-1/trust?dir=/'],
      ['POST', 'api/terminal/t-1/cwd'],
      ['POST', 'api/workspaces/w-1/dirs']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
  })
})

describe('what that machine says, read here', () => {
  it('its block, as this machine’s card draws it', () => {
    expect(launchFailureOf({ failure })).toEqual(failure)
    expect(launchFailureOf({ failure: null })).toBeNull()
  })

  it('nothing that is not one: an unknown kind, no words, a body that is not a block', () => {
    expect(launchFailureOf({ failure: { ...failure, kind: 'rm -rf' } })).toBeNull()
    expect(launchFailureOf({ failure: { ...failure, why: 5 } })).toBeNull()
    expect(launchFailureOf('oops')).toBeNull()
    expect(launchFailureOf({ failure: { ...failure, lastLines: 'no', exitCode: 1.5 } })).toMatchObject({ lastLines: [], exitCode: null })
  })
})

describe('the card is the same card: its Trust this folder answers on the agent’s machine', () => {
  const src = (file: string): string => readFileSync(`src/renderer/src/${file}`, 'utf8')
  it('the button takes its answer from the card it stands on, else this page’s machine', () => {
    expect(src('zoom/AgentFailure.tsx')).toMatch(/useContext\(TrustFolderContext\)\s*\n\s*const trust = elsewhere \?\? cookrew\(\)\.trustCardFolder/)
  })
  it('another machine’s popped card asks that machine why it rests, and trusts there', () => {
    const card = src('zoom/RemotePickCard.tsx')
    expect(card).toContain('<TrustFolderContext.Provider value={launch.trust}>')
    expect(card).toContain('launchFailureOf(answer.body)')
  })
  // The button was never pressable on a floating card: the body takes no press unless its words fold,
  // and a failure's never do; and it stood under the fix, below the box's fold.
  it('the button stands under the reason and takes the press; the rest of the block scrolls', () => {
    const failure = src('zoom/AgentFailure.tsx')
    expect(failure.indexOf('<TrustFolder')).toBeLessThan(failure.indexOf('ag-failure-fix'))
    expect(failure.indexOf('ag-failure-why')).toBeLessThan(failure.indexOf('<TrustFolder'))
    expect(src('zoom/agent-card.css')).toMatch(/\.zv-words:has\(> \.ag-failure\) \{[^}]*overflow-y: auto;[^}]*pointer-events: auto;/)
  })
  it('a phone, the console inside a machine and the guest answer on their machine', () => {
    expect(src('remote-api.ts')).toMatch(/trustCardFolder: \(id\) => req<[^>]+>\(apiPath\(`\/api\/terminal\/\$\{encodeURIComponent\(id\)\}\/trust`\), 'POST'/)
  })
})
