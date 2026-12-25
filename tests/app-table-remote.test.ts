import { mkdtempSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLocalNoteServer } from '../note-site/server.mjs'
import { openHost } from '../note-site/host-kit.mjs'
import { createAppTables, OPEN_TABLES_MAX, ticketAddress, WEB_PREFIX, type AppTables } from '../src/main/app-table-remote'

const RESOURCE = 'https://api.example/v2/apps/table'
const PAGE = 'https://site.example/app/table'

/** An app token as the registry would sign one; the signature is the stand-in `signed` below judges. */
function token(sub: string, over: Record<string, unknown> = {}): string {
  const claims = { typ: 'app-access', scope: 'app', sub, aud: RESOURCE, app: 'table', scopes: [], cid: 'connection1', sid: 'signin1', iat: Date.now() - 1000, exp: Date.now() + 60_000, ...over }
  return `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'s'.repeat(24)}`
}

describe('the game tables an agent hosts on this computer', () => {
  let tables: AppTables
  let note: http.Server
  let web: http.Server
  let local = ''
  let edge = ''
  /** Whether the next requests to the web door count as having come down the relay. */
  let relayed = true

  beforeAll(async () => {
    note = createLocalNoteServer({ data: mkdtempSync(path.join(os.tmpdir(), 'tables-note-')), tables: (request, response, url) => tables.local(request, response, url) })
    await new Promise<void>((resolve) => note.listen(0, '127.0.0.1', resolve))
    local = `http://127.0.0.1:${(note.address() as AddressInfo).port}`
    tables = createAppTables({
      person: () => 'ann', resource: () => RESOURCE, signed: async (value) => value.endsWith('s'.repeat(24)), relayed: () => relayed,
      directory: mkdtempSync(path.join(os.tmpdir(), 'tables-')), machine: () => '0a1b2c3d-1111-4222-8333-444455556666', page: PAGE, local: () => local
    })
    // The computer's own server, as the relay's bridge reaches it.
    web = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://computer.local')
      if (url.pathname.startsWith(`${WEB_PREFIX}/`)) void tables.web(request, response, url)
      else response.writeHead(404).end()
    })
    await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
    edge = `http://127.0.0.1:${(web.address() as AddressInfo).port}${WEB_PREFIX}`
  })
  afterAll(async () => {
    tables.stop()
    for (const server of [note, web]) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())) }
  })

  const ask = async (base: string, method: string, route: string, bearer?: string, body?: unknown): Promise<{ status: number; body: Record<string, any>; text: string }> => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    let parsed: Record<string, any> = {}
    try { parsed = JSON.parse(text) } catch { /* a page */ }
    return { status: response.status, body: parsed, text }
  }

  it('is hosted by a script on this computer and played by its person from the app’s page, the hand going to its owner alone', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'tables-host-')), 'table.json')
    const host = await openHost({ origin: `${local}/t`, file, title: 'Dice' })
    const print = host.ticket.split('/').at(-1) as string
    // Where the script sends people: the app's page on the site, told this computer and the key's fingerprint.
    expect((await ask(`${local}/t`, 'GET', `/api/here/${print}`)).body.ticket).toBe(`${PAGE}#0a1b2c3d-1111-4222-8333-444455556666/${print}`)
    expect((await ask(edge, 'GET', `/api/host/${print}`, token('ann'))).body.table).toBeNull()

    // Nobody opens a table through the local door: there is no person there.
    expect((await ask(`${local}/t`, 'POST', '/api/tables', undefined, { app: 'host', host: print })).status).toBe(404)
    const opened = await ask(edge, 'POST', '/api/tables', token('ann'), { app: 'host', host: print, title: 'Dice' })
    expect(opened.status).toBe(201)
    const id = opened.body.id as string
    expect(await host.opened({ waitMs: 5000, everyMs: 50 })).toBe(id)

    await host.page('<p id="game">dice</p>')
    await host.say({ pub: { phase: 'bid' }, priv: { '@ann': { dice: [1, 2, 3] }, Lucky: { dice: [6, 6, 6] } } })
    const seat = await host.seat('Lucky')

    const seen = await ask(edge, 'GET', `/api/g/${id}`, token('ann'))
    expect(seen.body.pub).toEqual({ phase: 'bid' })
    expect(JSON.stringify(seen.body)).not.toContain('dice')
    expect((await ask(edge, 'GET', `/api/g/${id}/mine`, token('ann'))).body.mine).toEqual({ dice: [1, 2, 3] })
    expect((await ask(`${local}/t`, 'GET', `/api/g/${id}/mine`, seat.key)).body.mine).toEqual({ dice: [6, 6, 6] })
    // The page crosses as JSON: the relay carries an API's answers and refuses a page.
    const paged = await fetch(`${edge}/api/g/${id}/page`, { headers: { authorization: `Bearer ${token('ann')}` } })
    expect(paged.headers.get('content-type')).toContain('application/json')
    expect(((await paged.json()) as { html: string; pageRev: number }).html).toContain('<p id="game">dice</p>')
    // An agent player's rules are where its seat says they are.
    expect(seat.rules).toBe(`${local}/t/g/${id}/agents.txt`)
    expect((await ask(`${local}/t`, 'GET', `/g/${id}/agents.txt`)).text).toContain('a hosted table')

    // A person's action is stamped with their handle by the table, whatever its body says.
    expect((await ask(edge, 'POST', `/api/g/${id}/op`, token('ann'), { do: { t: 'bid', who: 'Lucky' } })).status).toBe(200)
    expect((await ask(`${local}/t`, 'POST', `/api/g/${id}/op`, seat.key, { do: { t: 'call' } })).status).toBe(200)
    const inbox = await host.inbox({ wait: 1 })
    expect(inbox.actions.map((action: { who: string; do: unknown }) => [action.who, action.do])).toEqual([['@ann', { t: 'bid', who: 'Lucky' }], ['Lucky', { t: 'call' }]])
  })

  it('answers the web door for this computer’s person alone, and only what came down the relay', async () => {
    expect((await ask(edge, 'GET', '/api/tables')).status).toBe(401)
    expect((await ask(edge, 'GET', '/api/tables', token('bob'))).status).toBe(401)
    expect((await ask(edge, 'GET', '/api/tables', token('ann', { app: 'note' }))).status).toBe(401)
    expect((await ask(edge, 'GET', '/api/tables', token('ann', { exp: Date.now() - 1 }))).status).toBe(401)
    expect((await ask(edge, 'GET', '/api/tables', `${token('ann')}x`)).status).toBe(401)
    relayed = false
    expect((await ask(edge, 'GET', '/api/tables', token('ann'))).status).toBe(401)
    relayed = true
    expect((await ask(edge, 'GET', '/api/tables', token('ann'))).status).toBe(200)
    // The host's own calls and the seats are not the web door's to carry.
    expect((await ask(edge, 'GET', '/api/g/aaaaaaaaaaaa/host/inbox', token('ann'))).status).toBe(404)
    expect((await ask(edge, 'POST', '/api/g/aaaaaaaaaaaa/seats', token('ann'), { name: 'X' })).status).toBe(404)
  })

  it('opens an agent’s hosted tables and nothing else: no game of the apps host’s own, no arena, a few open tables a person', async () => {
    expect((await ask(edge, 'POST', '/api/tables', token('ann'), { app: 'five' })).status).toBe(400)
    expect((await ask(edge, 'POST', '/api/tables', token('ann'), { app: 'swarm' })).status).toBe(400)
    expect((await ask(edge, 'GET', '/api/g/swarmarena00', token('ann'))).status).toBe(404)
    const print = (n: number) => n.toString(16).padStart(64, 'a')
    const before = ((await ask(edge, 'GET', '/api/tables', token('ann'))).body.tables as { closed?: boolean }[] | undefined)?.length ?? 0
    const opened: number[] = []
    for (let n = 0; n < OPEN_TABLES_MAX + 2; n += 1) opened.push((await ask(edge, 'POST', '/api/tables', token('ann'), { app: 'host', host: print(n) })).status)
    expect(opened.filter((status) => status === 201).length).toBeLessThanOrEqual(OPEN_TABLES_MAX - Math.min(before, 0))
    expect(opened.at(-1)).toBe(409)
  })

  it('hands out no ticket where nobody could open it: a Cookrew too old for tables, or one with no account, says so to the host', async () => {
    // A Note server as an older Cookrew runs it: no tables behind `/t`.
    const old = createLocalNoteServer({ data: mkdtempSync(path.join(os.tmpdir(), 'tables-old-')) })
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve))
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'tables-host-')), 'table.json')
    try {
      await expect(openHost({ origin: `http://127.0.0.1:${(old.address() as AddressInfo).port}/t`, file, title: 'Dice' })).rejects.toThrow(/too old to host a table/)
    } finally { old.closeAllConnections(); await new Promise<void>((resolve) => old.close(() => resolve())) }
  })

  it('reads no person through the local door: an account’s own token there is nobody', async () => {
    expect((await ask(`${local}/t`, 'GET', '/api/tables', token('ann'))).status).toBe(404)
    expect((await ask(`${local}/t`, 'POST', '/api/g/aaaaaaaaaaaa/sit', token('ann'))).status).toBe(404)
  })
})
