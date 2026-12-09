import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { createHandoffBook } from '../src/main/browser-handoff'
import { readHandoffs, type BrowserHandoff } from '../src/shared/browser-handoff'


/**
 * THE CONSOLE'S HALF OF A BROWSER HANDOFF: the owner's devices list the agents
 * waiting in a browser, live on the stream, and hand a card back; nobody else
 * does. The bar's rows and the card's own bar say who asks, where and what.
 */
const TOKEN = 'pairing-token-1234567890'
const handoff: BrowserHandoff = { id: 'h1', cardId: 'card1', cardName: 'GitHub', workspaceId: 'w', agentId: 'a1', agentName: 'Atlas', reason: 'Sign in to GitHub', startedAt: Date.now(), expiresAt: Date.now() + 60_000, kind: 'agent' }

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })))
})

async function start() {
  const bus = new EventEmitter()
  const book = createHandoffBook({ newId: () => 'h1', opened: () => bus.emit('change'), closed: () => bus.emit('change') })
  const deps = {
    pairingToken: TOKEN,
    store: Object.assign(new EventEmitter(), { focusedState: { nodes: [] }, workspaceState: () => ({ nodes: [] }) }),
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) },
    handoffs: { list: () => book.open(), finish: (id: string, o: 'done' | 'declined', by: string) => book.finish(id, o, by), bus }
  } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    void handleMobileApi(request, response, url, deps).then((served) => { if (!served) response.writeHead(404).end() })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, book }
}
const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }

describe('the phone API', () => {
  it('lists the handoffs to the owner, takes the hand-back, and refuses anyone else', async () => {
    const { origin, book } = await start()
    const waiting = book.begin({ cardId: 'card1', cardName: 'GitHub', workspaceId: 'w', agentId: 'a1', agentName: 'Atlas', reason: 'Sign in to GitHub', kind: 'agent' })
    const list = await fetch(`${origin}/api/browser/handoffs`, { headers: auth })
    expect(readHandoffs(await list.json())).toEqual([expect.objectContaining({ cardId: 'card1', agentName: 'Atlas' })])
    expect((await fetch(`${origin}/api/browser/handoffs`)).status).not.toBe(200)
    expect((await fetch(`${origin}/api/browser/card1/handback`, { method: 'POST', headers: auth, body: JSON.stringify({ outcome: 'maybe' }) })).status).toBe(400)
    const back = await fetch(`${origin}/api/browser/card1/handback`, { method: 'POST', headers: auth, body: JSON.stringify({ outcome: 'done' }) })
    expect(await back.json()).toEqual({ ok: true })
    expect(await waiting).toMatchObject({ outcome: 'done', by: 'console' })
    const again = await fetch(`${origin}/api/browser/card1/handback`, { method: 'POST', headers: auth, body: JSON.stringify({ outcome: 'done' }) })
    expect(await again.json()).toEqual({ ok: false })
  })
})

describe('the console', () => {
  it('pops the browser’s own artifact card in the HITL box, and hands it back when its full view closes; no other UI', () => {
    const bar = readFileSync('src/renderer/src/zoom/BarGroups.tsx', 'utf8')
    expect(bar).toContain("barCard.open({ kind: 'item', id })")
    expect(bar).toContain("cookrew().handBack?.(was, 'done')")
    expect(bar).toContain('[...handedHere, ...oneOrder(')
    expect(readFileSync('src/renderer/src/BrowserLayer.tsx', 'utf8')).not.toContain('HandoffBar')
    expect(readHandoffs([handoff, { cardId: 1 }, null])).toEqual([handoff])
    expect(readHandoffs('nope')).toEqual([])
  })
})
