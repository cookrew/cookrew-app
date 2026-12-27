// GET /api/hitl/cutoff and POST /api/hitl/marks (mobile-api.ts): the HITL
// book's machine half, as MyGo, a phone and another machine's bar reach it
// (design docs/hitl-clear-2026-12-05). A write is the paired owner's only.
import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import type { HitlMark } from '../src/shared/hitl-book'

const TOKEN = 'hitl-pairing'
const servers: http.Server[] = []
afterEach(async () => {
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

async function start() {
  const written: HitlMark[][] = []
  let asked = 0 // how many times the book was made
  const state = { name: 'W', dir: '/tmp', dirs: ['/tmp'], connections: [], nodes: [] }
  const deps = {
    pairingToken: TOKEN,
    store: Object.assign(new EventEmitter(), { focusedState: state, workspaceState: () => state }),
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) },
    hitl: { cutoff: () => 1234, book: () => ((asked += 1), { cutoff: 1234, rows: [] }), mark: (marks: HitlMark[]) => (written.push(marks), marks.length) }
  } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    void handleMobileApi(request, response, url, deps).then((served) => {
      if (!served) response.writeHead(404).end()
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, written, books: () => asked }
}

const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
const post = (origin: string, body: unknown, headers: Record<string, string> = auth) =>
  fetch(`${origin}/api/hitl/marks`, { method: 'POST', headers, body: JSON.stringify(body) })

describe('the HITL book over HTTP', () => {
  it('answers the one starting point', async () => {
    const { origin } = await start()
    const answer = await fetch(`${origin}/api/hitl/cutoff`, { headers: auth })
    expect(await answer.json()).toEqual({ cutoff: 1234 })
  })

  it('answers the folded book', async () => {
    const { origin } = await start()
    expect(await (await fetch(`${origin}/api/hitl/book`, { headers: auth })).json()).toEqual({ cutoff: 1234, rows: [] })
  })

  // It rode every stream's opening frames, 48 KB a dial, and no client read it there.
  it('is not sent with a stream that opens: the book is read by its own route', async () => {
    const { origin, books } = await start()
    const answer = await fetch(`${origin}/api/events`, { headers: auth })
    const reader = answer.body!.getReader()
    let text = ''
    while (!text.includes('event: workspaces\n')) text += new TextDecoder().decode((await reader.read()).value)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await reader.cancel()
    expect(text).toContain('event: workspace\n')
    expect(text).not.toContain('hitl-book')
    expect(books()).toBe(0)
    expect(await (await fetch(`${origin}/api/hitl/book`, { headers: auth })).json()).toEqual({ cutoff: 1234, rows: [] })
    expect(books()).toBe(1)
  })

  it('writes good marks and refuses a bad write whole', async () => {
    const { origin, written } = await start()
    const ok = await post(origin, { marks: [{ kind: 'read', what: 'item', id: 'n1', at: 5 }, { kind: 'snooze', what: 'agent', id: 'a1', at: 5, until: 9 }] })
    expect(await ok.json()).toEqual({ written: 2 })
    expect((await post(origin, { marks: [{ kind: 'read', what: 'reply', id: 'a1', at: 5 }] })).status).toBe(400)
    expect((await post(origin, 'nonsense')).status).toBe(400)
    expect(written).toHaveLength(1)
  })

  it('an unpaired caller writes nothing', async () => {
    const { origin, written } = await start()
    const answer = await post(origin, { marks: [{ kind: 'read', what: 'item', id: 'n1', at: 5 }] }, { 'content-type': 'application/json' })
    expect(answer.status).toBeGreaterThanOrEqual(400)
    expect(written).toHaveLength(0)
  })
})
