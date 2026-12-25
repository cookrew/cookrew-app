// AN APP OF COOKREW.DEV/APPS, SIGNED IN (shared/app-access.ts), end to end on loopback: the auth host's
// pages for an app (registry/src/apps-auth.ts), the API host's edge (registry/src/apps-edge.ts) behind its
// own door (api-host.ts), and coboard's route on each of the person's computers
// (src/main/app-board-remote.ts) over real Note hosts. tests/support/coboard-stage.ts sets the stage.

import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyOp, emptyDoc } from '../note-site/board.mjs'
import { APP_ROOM_PASS_MS, APP_TOKEN_TTL_MS, appResourceFor, appRoomResourceFor, readAppClaims, type AppAccessClaims } from '../src/shared/app-access'
import { readMcpClaims } from '../src/shared/mcp-access'
import { registryClaimsFor } from '../src/main/registry-token'
import { dispatchWords } from '../src/main/app-board-remote'
import { RELAY_MARKER } from '../src/main/relay-base'
import { ROOM_EXCHANGES_MAX } from '../registry/src/apps-edge'
import { startCoboardStage, type Stage, type StageComputer } from './support/coboard-stage'

const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const STATE = 's'.repeat(24)
const MAC = '11111111-1111-4111-8111-111111111111'
const LINUX = '22222222-2222-4222-8222-222222222222'
const OTHERS = '33333333-3333-4333-8333-333333333333'

let stage: Stage
let mac: StageComputer
let linux: StageComputer
beforeEach(async () => {
  stage = await startCoboardStage()
  mac = await stage.addComputer({
    id: MAC, name: 'MacBook', person: 'anna',
    workspaces: [{ id: 'w1', doc: 'cookrew', name: 'Cookrew', agents: [{ id: 'card-atlas', agent: { name: 'Atlas', state: 'working', tail: 'reading the relay' } }, { id: 'card-moss', agent: { name: 'Moss' } }] }]
  })
  linux = await stage.addComputer({
    id: LINUX, name: 'Linux box', person: 'anna',
    workspaces: [{ id: 'w9', doc: 'infra', name: 'Infra', agents: [{ id: 'card-remy', agent: { name: 'Remy' } }] }]
  })
  await stage.addComputer({ id: OTHERS, name: 'Ben’s Mac', person: 'ben', workspaces: [{ id: 'wb', doc: 'private', name: 'Private' }] })
})
afterEach(() => stage.stop())

const authGet = (path: string) => fetch(`${stage.auth}${path}`, { redirect: 'manual' })
/** Anna signs in on the auth host, allows coboard, and the page spends the code: the token. */
async function signIn(as = 'anna'): Promise<string> {
  await authGet(`/stage/sign-in?as=${as}`)
  const opened = await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}`)
  const ticketPath = opened.headers.get('location') ?? ''
  const allowed = await fetch(`${stage.auth}${ticketPath}`, { method: 'POST', headers: { origin: stage.auth, 'content-type': 'application/x-www-form-urlencoded' }, body: 'decision=allow' })
  const back = /url=([^"]+)"/.exec(await allowed.text())?.[1].replace(/&amp;/g, '&') ?? ''
  const code = new URLSearchParams(new URL(back).hash.slice(1)).get('code') ?? ''
  const spent = await fetch(`${stage.auth}/apps/token`, { method: 'POST', headers: { origin: stage.site, 'content-type': 'application/json' }, body: JSON.stringify({ app: 'note', code, verifier: VERIFIER }) })
  return ((await spent.json()) as { access_token: string }).access_token
}
const edge = (token: string | null, path: string, init: { method?: string; body?: unknown; origin?: string | null } = {}) =>
  fetch(`${stage.api}/v2/apps/note${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(init.origin === null ? {} : { origin: init.origin ?? stage.site }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  })
const json = async (response: Response): Promise<Record<string, any>> => (await response.json()) as Record<string, any>
const sheetOf = (computer: StageComputer, doc: string) => computer.note.sheet(doc)!
const say = (computer: StageComputer, doc: string, input: string, value: string) => computer.note.apply(doc, { input, value })

describe('signing in to an app, on the auth host', () => {
  it('takes an app of the site by its id, a challenge and a state, and nothing that says where to go back', async () => {
    expect((await authGet('/apps/authorize?app=evil&code_challenge=' + CHALLENGE + '&state=' + STATE)).status).toBe(400)
    expect((await authGet('/apps/authorize?app=note&code_challenge=short&state=' + STATE)).status).toBe(400)
    expect((await authGet('/apps/authorize?app=note&code_challenge=' + CHALLENGE + '&state=x')).status).toBe(400)
    const opened = await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}&redirect_uri=https://evil.example/`)
    expect(opened.status).toBe(303)
    // The ticket is a path and nothing else: the sign-in page comes back to a path (auth-site.ts · safeReturnPath).
    expect(opened.headers.get('location')).toMatch(/^\/apps\/authorize\/[A-Za-z0-9_-]{32}$/)
  })

  it('shows the way in to somebody signed out, and to somebody signed in what the app asks, by name', async () => {
    const ticket = (await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}`)).headers.get('location') ?? ''
    const out = await authGet(ticket)
    expect(out.status).toBe(401)
    const signedOut = await out.text()
    expect(signedOut).toContain('data-signin')
    expect(signedOut).toContain('/assets/site.js')
    expect(signedOut).not.toContain('name="decision"')
    await authGet('/stage/sign-in?as=anna')
    const asked = await authGet(ticket)
    expect(asked.status).toBe(200)
    expect(asked.headers.get('x-frame-options')).toBe('DENY')
    // Found in a real browser: under `no-referrer` the form below is sent with `Origin: null`, and refused.
    expect(asked.headers.get('referrer-policy')).toBe('same-origin')
    const consent = await asked.text()
    expect(consent).toContain('coboard wants to work with your computers')
    expect(consent).toContain('@anna')
    expect(consent).toContain('Send a task to an agent on any of those computers')
    expect(consent).toContain(`action="${ticket}"`)
    expect((await authGet('/apps/authorize/' + 'x'.repeat(32))).status).toBe(400)
  })

  it('takes the answer from its own page only, and sends the browser to the app’s own address with the code in the fragment', async () => {
    await authGet('/stage/sign-in?as=anna')
    const ticket = (await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}`)).headers.get('location') ?? ''
    const post = (origin: string, decision: string) => fetch(`${stage.auth}${ticket}`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: `decision=${decision}` })
    expect((await post('https://evil.example', 'allow')).status).toBe(403)
    const page = await (await post(stage.auth, 'allow')).text()
    const back = /url=([^"]+)"/.exec(page)?.[1].replace(/&amp;/g, '&') ?? ''
    expect(back.startsWith(`${stage.site}/app/note#`)).toBe(true)
    const params = new URLSearchParams(new URL(back).hash.slice(1))
    expect(params.get('state')).toBe(STATE)
    expect(params.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Answered once: the ticket is gone.
    expect((await post(stage.auth, 'allow')).status).toBe(400)
    // Deny goes back saying so, with no code.
    const again = (await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}`)).headers.get('location') ?? ''
    const denied = await (await fetch(`${stage.auth}${again}`, { method: 'POST', headers: { origin: stage.auth }, body: 'decision=deny' })).text()
    expect(/url=([^"]+)"/.exec(denied)?.[1].replace(/&amp;/g, '&')).toBe(`${stage.site}/app/note#error=access_denied&state=${STATE}`)
  })

  it('spends a code once, for the app it was made for, with the verifier, and only the site’s page may read the answer', async () => {
    await authGet('/stage/sign-in?as=anna')
    const codeFor = async (): Promise<string> => {
      const ticket = (await authGet(`/apps/authorize?app=note&code_challenge=${CHALLENGE}&state=${STATE}`)).headers.get('location') ?? ''
      const page = await (await fetch(`${stage.auth}${ticket}`, { method: 'POST', headers: { origin: stage.auth }, body: 'decision=allow' })).text()
      return new URLSearchParams(new URL(/url=([^"]+)"/.exec(page)![1].replace(/&amp;/g, '&')).hash.slice(1)).get('code') ?? ''
    }
    const spend = (payload: unknown, origin: string | null = stage.site) =>
      fetch(`${stage.auth}/apps/token`, { method: 'POST', headers: { ...(origin ? { origin } : {}), 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    const preflight = await fetch(`${stage.auth}/apps/token`, { method: 'OPTIONS', headers: { origin: stage.site, 'access-control-request-method': 'POST' } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(stage.site)
    expect((await fetch(`${stage.auth}/apps/token`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect((await spend({ app: 'note', code: await codeFor(), verifier: VERIFIER }, 'https://evil.example')).status).toBe(403)
    // A wrong verifier spends the code: the right one is too late.
    const guessed = await codeFor()
    expect((await spend({ app: 'note', code: guessed, verifier: 'w'.repeat(50) })).status).toBe(400)
    expect((await spend({ app: 'note', code: guessed, verifier: VERIFIER })).status).toBe(400)
    expect((await spend({ app: 'other', code: await codeFor(), verifier: VERIFIER })).status).toBe(400)
    const good = await spend({ app: 'note', code: await codeFor(), verifier: VERIFIER })
    expect(good.status).toBe(200)
    expect(good.headers.get('access-control-allow-origin')).toBe(stage.site)
    const body = await json(good)
    expect(body).toMatchObject({ token_type: 'Bearer', username: 'anna', expires_in: APP_TOKEN_TTL_MS / 1000 })
    const claims = readAppClaims(body.access_token, { aud: appResourceFor(stage.api, 'note'), now: Date.now() })
    expect(claims).toMatchObject({ typ: 'app-access', scope: 'app', sub: 'anna', app: 'note', scopes: ['board:read', 'board:write', 'dispatch'], sid: stage.who?.session })
    // No other reader of the registry's key takes it: not a person's MCP endpoint, not a door's call.
    expect(readMcpClaims(body.access_token, { aud: appResourceFor(stage.api, 'note'), sub: 'anna', now: Date.now() })).toBeNull()
    expect(registryClaimsFor(body.access_token, appResourceFor(stage.api, 'note'), Date.now())).toBeNull()
  })
})

describe('the app’s resource on the API host', () => {
  it('answers the site’s preflight and no other origin’s, and reads no answer to a page elsewhere', async () => {
    const preflight = await fetch(`${stage.api}/v2/apps/note/m/${MAC}/board`, { method: 'OPTIONS', headers: { origin: stage.site, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(stage.site)
    expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization')
    // The console's page is the API's one page everywhere else, and is not let in here; nor is anybody else's.
    expect((await fetch(`${stage.api}/v2/apps/note`, { method: 'OPTIONS', headers: { origin: 'http://console.invalid' } })).status).toBe(403)
    expect((await fetch(`${stage.api}/v2/me`, { method: 'OPTIONS', headers: { origin: stage.site } })).status).toBe(403)
    const token = await signIn()
    expect((await edge(token, '', { origin: 'https://evil.example' })).status).toBe(403)
  })

  it('refuses no token, a forged one, one for another app, and one whose sign-in ended', async () => {
    const none = await edge(null, '')
    expect(none.status).toBe(401)
    // Said to be the edge's own: the page signs out on this one, and not on a computer's 401 carried back.
    expect(await json(none)).toEqual({ error: 'unauthorized', at: 'edge' })
    const token = await signIn()
    expect((await edge(`${token.slice(0, -4)}AAAA`, '')).status).toBe(401)
    const claims = readAppClaims(token, { aud: appResourceFor(stage.api, 'note'), now: Date.now() }) as AppAccessClaims
    expect((await edge(stage.signClaims({ ...claims, aud: appResourceFor(stage.api, 'other'), app: 'other' }), '')).status).toBe(401)
    expect((await edge(stage.signClaims({ ...claims, exp: Date.now() - 1 }), '')).status).toBe(401)
    expect((await edge(token, '')).status).toBe(200)
    // Signing out on the auth host (or "not me") ends the sitting: the app reaches nothing from the next request on.
    stage.sessions.get('anna')?.clear()
    expect((await edge(token, '')).status).toBe(401)
    expect((await edge(token, `/m/${MAC}/board`)).status).toBe(401)
  })

  it('lists the person’s own computers, and carries a request to one of them only', async () => {
    linux.online = false
    const token = await signIn()
    const who = await edge(token, '')
    expect(who.headers.get('access-control-allow-origin')).toBe(stage.site)
    expect(await json(who)).toMatchObject({ username: 'anna', machines: [{ id: MAC, name: 'MacBook', online: true }, { id: LINUX, name: 'Linux box', online: false }] })
    expect((await edge(token, `/m/${LINUX}/board`)).status).toBe(503)
    // Ben's computer is not there for Anna, and neither is one that does not exist, nor a path that climbs.
    expect((await edge(token, `/m/${OTHERS}/board`)).status).toBe(404)
    expect((await edge(token, '/m/not-a-machine/board')).status).toBe(404)
    expect((await edge(token, `/m/${MAC}/..%2f..%2fapi%2fworkspace`)).status).toBe(404)
    const board = await edge(token, `/m/${MAC}/board`)
    expect(board.status).toBe(200)
    expect(board.headers.get('access-control-allow-origin')).toBe(stage.site)
    expect(await json(board)).toMatchObject({ name: 'MacBook', workspaces: [{ doc: 'cookrew', name: 'Cookrew' }] })
  })
})

describe('an app that reaches shared sandboxes (the game table)', () => {
  const ROOM = '44444444-4444-4444-8444-444444444444'
  let room: StageComputer
  /** A person's own token for an app, as the auth host signs one. */
  const tokenOf = async (who: string, app: 'table' | 'note'): Promise<string> => {
    await authGet(`/stage/sign-in?as=${who}`)
    const session = [...(stage.sessions.get(who) ?? [])].at(-1) ?? ''
    return stage.signClaims({ typ: 'app-access', scope: 'app', sub: who, aud: appResourceFor(stage.api, app), app, scopes: [], cid: 'connection-1', sid: session, iat: Date.now() - 1000, exp: Date.now() + APP_TOKEN_TTL_MS })
  }
  const at = (token: string, app: string, path: string, method = 'GET') =>
    fetch(`${stage.api}/v2/apps/${app}${path}`, { method, headers: { origin: stage.site, authorization: `Bearer ${token}` } })
  beforeEach(async () => {
    // Anna's sandbox, shared with Ben.
    room = await stage.addComputer({ id: ROOM, name: 'Game night', person: 'anna', sandbox: { guests: ['ben'] }, workspaces: [] })
    await room.hostTables()
    await mac.hostTables()
  })

  it('lets a member of the room in to its sandbox, and nobody else, asking the list at each request', async () => {
    const ben = await tokenOf('ben', 'table')
    expect(await json(await at(ben, 'table', ''))).toMatchObject({ username: 'ben', rooms: [{ id: ROOM, name: 'Game night', online: true }] })
    expect((await at(ben, 'table', `/m/${ROOM}/api/tables`)).status).toBe(200)
    // Anna's own computer is still hers alone, and Carl is no member.
    expect((await at(ben, 'table', `/m/${MAC}/api/tables`)).status).toBe(404)
    const carl = await tokenOf('carl', 'table')
    expect((await at(carl, 'table', `/m/${ROOM}/api/tables`)).status).toBe(404)
    expect((await json(await at(carl, 'table', ''))).rooms).toEqual([])
    // The owner reaches their own sandbox the same way.
    expect((await at(await tokenOf('anna', 'table'), 'table', `/m/${ROOM}/api/tables`)).status).toBe(200)
    // Taken off the list: refused at the edge from the next request.
    room.guests = []
    expect((await at(ben, 'table', `/m/${ROOM}/api/tables`)).status).toBe(404)
    // A sandbox that is offline says so to a member, as a computer does to its person.
    room.guests = ['ben']
    room.online = false
    expect((await at(ben, 'table', `/m/${ROOM}/api/tables`)).status).toBe(503)
  })

  it('never hands a sandbox the person’s token: a pass for that one sandbox, a minute long, which opens nothing at the edge', async () => {
    const ben = await tokenOf('ben', 'table')
    expect((await at(ben, 'table', `/m/${ROOM}/api/tables`)).status).toBe(200)
    const pass = room.lastBearer ?? ''
    expect(pass).not.toBe(ben)
    const claims = readAppClaims(pass, { aud: appRoomResourceFor(stage.api, 'table', ROOM), now: Date.now() }) as AppAccessClaims
    expect(claims).toMatchObject({ sub: 'ben', app: 'table' })
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(APP_ROOM_PASS_MS + 30_000)
    // Neither Ben's sign-in nor his connection is named to somebody else's sandbox as his own computers know them.
    const own = readAppClaims(ben, { aud: appResourceFor(stage.api, 'table'), now: Date.now() }) as AppAccessClaims
    expect([claims.sid, claims.cid]).not.toContain(own.sid)
    expect(claims.cid).not.toBe(own.cid)
    // What the sandbox was sent is no token to the edge: not for Ben's listing, not for the sandbox again.
    expect((await at(pass, 'table', '')).status).toBe(401)
    expect((await at(pass, 'table', `/m/${ROOM}/api/tables`)).status).toBe(401)
    // The person's own computer is still sent the person's own token, unchanged.
    const anna = await tokenOf('anna', 'table')
    expect((await at(anna, 'table', `/m/${MAC}/api/tables`)).status).toBe(200)
    expect(mac.lastBearer).toBe(anna)
  })

  it('lets one person hold only so many exchanges into one sandbox at once, so a member cannot fill its owner’s line', async () => {
    const ben = await tokenOf('ben', 'table')
    const anna = await tokenOf('anna', 'table')
    room.slowMs = 200
    const [burst, owners] = await Promise.all([
      Promise.all(Array.from({ length: 30 }, () => at(ben, 'table', `/m/${ROOM}/api/tables`).then((r) => r.status))),
      Promise.all(Array.from({ length: 4 }, () => at(anna, 'table', `/m/${ROOM}/api/tables`).then((r) => r.status)))
    ])
    expect(new Set(burst)).toEqual(new Set([200, 429]))
    expect(burst.filter((status) => status === 200).length).toBeGreaterThanOrEqual(ROOM_EXCHANGES_MAX)
    // The owner's own few are counted apart from the member's.
    expect(owners).toEqual([200, 200, 200, 200])
    room.slowMs = 0
    // Nothing stays counted once they ended.
    expect((await at(ben, 'table', `/m/${ROOM}/api/tables`)).status).toBe(200)
  })

  it('opens no sandbox to an app that does not say it reaches rooms', async () => {
    const ben = await tokenOf('ben', 'note')
    expect((await at(ben, 'note', `/m/${ROOM}/board`)).status).toBe(404)
    expect((await at(await tokenOf('anna', 'note'), 'note', `/m/${ROOM}/board`)).status).toBe(404)
    expect((await json(await at(ben, 'note', ''))).rooms).toBeUndefined()
  })

  it('is checked again by the sandbox itself: its own look at the guest list, its own id, and a pass seats nobody on a person’s computer', async () => {
    const pass = (sub: string, machine: string, over: Partial<AppAccessClaims> = {}) =>
      stage.signClaims({ typ: 'app-access', scope: 'app', sub, aud: appRoomResourceFor(stage.api, 'table', machine), app: 'table', scopes: [], cid: 'connection-1', sid: 'x', iat: Date.now(), exp: Date.now() + 30_000, ...over })
    // Down the line, as the relay's bridge delivers it (the edge is not in the way here).
    const direct = async (computer: StageComputer, bearer: string) =>
      (await fetch(`http://127.0.0.1:${computer.port}/api/apps/table/api/tables`, { headers: { [RELAY_MARKER]: '1', authorization: `Bearer ${bearer}` } })).status
    expect(await direct(room, pass('ben', ROOM))).toBe(200)
    expect(await direct(room, pass('anna', ROOM))).toBe(200)
    // Signed by the registry, for this sandbox, naming somebody its list does not hold.
    expect(await direct(room, pass('carl', ROOM))).toBe(401)
    // A pass for another computer, one that claims an hour, and a member's own token are nothing here.
    expect(await direct(room, pass('ben', MAC))).toBe(401)
    expect(await direct(room, pass('ben', ROOM, { exp: Date.now() + 3_600_000 }))).toBe(401)
    expect(await direct(room, await tokenOf('ben', 'table'))).toBe(401)
    // A person's computer has no room: a pass for it seats its person and nobody else.
    expect(await direct(mac, pass('ben', MAC))).toBe(401)
    expect(await direct(mac, pass('anna', MAC))).toBe(200)
    // Off the sandbox's list once its copy is 30 s old; a list that cannot be read seats no guest, and still its owner.
    room.guests = []
    stage.now = Date.now() + 31_000
    const later = { iat: stage.now, exp: stage.now + 30_000 }
    expect(await direct(room, pass('ben', ROOM, later))).toBe(401)
    room.guests = null
    stage.now += 31_000
    expect(await direct(room, pass('ben', ROOM, { iat: stage.now, exp: stage.now + 30_000 }))).toBe(401)
    expect(await direct(room, pass('anna', ROOM, { iat: stage.now, exp: stage.now + 30_000 }))).toBe(200)
  })
})

describe('coboard’s route on the person’s computer', () => {
  const direct = (computer: StageComputer, token: string, path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${computer.port}/api/apps/note/${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } })

  it('answers only what came down the relay, for this computer’s own person', async () => {
    const token = await signIn()
    // On the LAN, with a good token and no relay behind it: the edge is where a sign-in that ended stops the app.
    expect((await direct(mac, token, 'board')).status).toBe(401)
    expect((await direct(mac, token, 'board', { 'x-cookrew-relay': '1' })).status).toBe(200)
    // Ben signs in to coboard and reaches his own computer; his token is nothing on Anna's, relay or not.
    const bens = await signIn('ben')
    expect((await direct(mac, bens, 'board', { 'x-cookrew-relay': '1' })).status).toBe(401)
    mac.person = null
    expect((await direct(mac, token, 'board', { 'x-cookrew-relay': '1' })).status).toBe(401)
    // That computer's refusal, carried back through the edge, is not the edge's.
    const carried = await edge(token, `/m/${MAC}/board`)
    expect(carried.status).toBe(401)
    expect((await json(carried)).at).toBeUndefined()
  })

  it('needs each route’s scope', async () => {
    const token = await signIn()
    const claims = readAppClaims(token, { aud: appResourceFor(stage.api, 'note'), now: Date.now() }) as AppAccessClaims
    const reader = stage.signClaims({ ...claims, scopes: ['board:read'] })
    expect((await edge(reader, `/m/${MAC}/board`)).status).toBe(200)
    expect((await edge(reader, `/m/${MAC}/op`, { body: { doc: 'cookrew', input: 'new', command: 'x' } })).status).toBe(403)
    expect((await edge(reader, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', agent: 'card-moss', text: 'x' } })).status).toBe(403)
    expect(sheetOf(mac, 'cookrew').lines).toHaveLength(0)
    expect(mac.dispatched).toHaveLength(0)
  })

  it('shows every sheet with its crew, the newest finished lines, and says "same" when nothing changed', async () => {
    say(mac, 'cookrew', 'new', 'Atlas: Carry the board over the relay')
    for (let i = 0; i < 34; i++) {
      say(mac, 'cookrew', 'new', `Moss: chore ${i}`)
      say(mac, 'cookrew', `L${i + 2}`, 'Moss: done ok')
    }
    const token = await signIn()
    const first = await json(await edge(token, `/m/${MAC}/board`))
    const sheet = first.workspaces[0]
    expect(sheet.agents).toMatchObject([{ name: 'Atlas', state: 'working', tail: 'reading the relay' }, { name: 'Moss', state: 'idle' }])
    expect(sheet.agentIds).toEqual({ Atlas: 'card-atlas', Moss: 'card-moss' })
    expect(sheet.lines.filter((l: { status: string }) => l.status !== 'done')).toMatchObject([{ id: 'L1', claim: 'Atlas', status: 'doing' }])
    // Thirty finished lines cross, the newest; the count says how many there are.
    expect(sheet.lines.filter((l: { status: string }) => l.status === 'done')).toHaveLength(30)
    expect(sheet.lines.at(-1)).toMatchObject({ id: 'L35', status: 'done' })
    expect(sheet.doneCount).toBe(34)
    expect(await json(await edge(token, `/m/${MAC}/board?known=${first.tag}`))).toEqual({ same: true, tag: first.tag })
    say(mac, 'cookrew', 'L1', 'Atlas: wait which relay?')
    const next = await json(await edge(token, `/m/${MAC}/board?known=${first.tag}`))
    expect(next.same).toBeUndefined()
    expect(next.workspaces[0].lines[0]).toMatchObject({ id: 'L1', status: 'waiting' })
  })

  it('takes the person’s commands as "You", and never a name of the page’s choosing', async () => {
    say(mac, 'cookrew', 'new', 'Moss: Draft the notes')
    say(mac, 'cookrew', 'L1', 'Moss: review Drafted')
    const token = await signIn()
    const op = (payload: unknown) => edge(token, `/m/${MAC}/op`, { body: payload })
    expect(await json(await op({ doc: 'cookrew', input: 'L1', command: 'accept' }))).toMatchObject({ ok: true })
    expect(sheetOf(mac, 'cookrew').lines[0]).toMatchObject({ status: 'done', doneBy: 'Moss', note: 'accepted by You' })
    // A to-do the person leaves: a line nobody holds.
    expect(await json(await op({ doc: 'cookrew', input: 'new', command: 'Check the boot log' }))).toMatchObject({ ok: true, line: 'L2' })
    expect(sheetOf(mac, 'cookrew').lines[1]).toMatchObject({ text: 'Check the boot log', claim: null, status: 'open', by: 'You' })
    // "Atlas: done" typed into the command is the person saying those words, not Atlas.
    await op({ doc: 'cookrew', input: 'new', command: 'Atlas: take over' })
    expect(sheetOf(mac, 'cookrew').lines[2]).toMatchObject({ by: 'You', claim: null })
    expect((await op({ doc: 'cookrew', input: 'join', command: 'coordinator test' })).status).toBe(400)
    expect((await op({ doc: 'nowhere', input: 'new', command: 'x' })).status).toBe(404)
    expect((await op({ doc: 'cookrew', input: 'L99', command: 'accept' })).status).toBe(404)
  })

  it('hands a task to an agent: a line on its sheet, given to it, and the words sent to it', async () => {
    const token = await signIn()
    const sent = await edge(token, `/m/${LINUX}/dispatch`, { body: { doc: 'infra', agent: 'card-remy', text: 'Rotate the staging certificates' } })
    expect(sent.status).toBe(202)
    expect(await json(sent)).toMatchObject({ ok: true, line: 'L1', agent: 'Remy', assigned: true })
    expect(sheetOf(linux, 'infra').lines[0]).toMatchObject({ id: 'L1', text: 'Rotate the staging certificates', claim: 'Remy', claimId: 'card-remy', status: 'doing', by: 'You', note: 'assigned by You' })
    expect(linux.dispatched).toEqual([{ agent: 'card-remy', text: dispatchWords('Rotate the staging certificates', 'L1') }])
    expect(linux.dispatched[0].text).toContain('line L1 on the TODO board, already assigned to you')
    // Nothing reached the other computer.
    expect(mac.dispatched).toHaveLength(0)
    expect(sheetOf(mac, 'cookrew').lines).toHaveLength(0)
  })

  it('gives a to-do that is already on the sheet to an agent, and refuses one somebody holds or finished', async () => {
    mac.note.apply('cookrew', { input: 'new', value: 'You: Tidy the cache keys', owner: true })
    say(mac, 'cookrew', 'new', 'Atlas: Mine')
    const token = await signIn()
    const give = (payload: unknown) => edge(token, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', ...(payload as object) } })
    expect((await give({ agent: 'card-moss', line: 'L2' })).status).toBe(409)
    expect((await give({ agent: 'card-moss', line: 'L9' })).status).toBe(404)
    expect((await give({ agent: 'card-nobody', line: 'L1' })).status).toBe(404)
    expect((await give({ agent: 'card-moss', line: 'L1' })).status).toBe(202)
    expect(sheetOf(mac, 'cookrew').lines[0]).toMatchObject({ claim: 'Moss', status: 'doing' })
    expect(mac.dispatched).toEqual([{ agent: 'card-moss', text: dispatchWords('Tidy the cache keys', 'L1') }])
  })

  it('leaves the task as a to-do when the agent could not be given it', async () => {
    mac.dispatchAnswer = { status: 409, body: { error: 'agent has no live pane' } }
    const token = await signIn()
    const sent = await edge(token, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', agent: 'card-moss', text: 'Write the postmortem' } })
    expect(sent.status).toBe(409)
    expect(await json(sent)).toMatchObject({ error: 'not_sent', line: 'L1', message: 'agent has no live pane' })
    expect(sheetOf(mac, 'cookrew').lines[0]).toMatchObject({ text: 'Write the postmortem', claim: null, status: 'open' })
  })

  it('lets a sign-in hand out sixty tasks an hour, and no more', async () => {
    const token = await signIn()
    stage.now = Date.now()
    for (let i = 0; i < 60; i++) expect((await edge(token, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', agent: 'card-moss', text: `t${i}` } })).status).toBe(202)
    expect((await edge(token, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', agent: 'card-moss', text: 'one more' } })).status).toBe(429)
    stage.now += 61 * 60 * 1000
    // An hour on the token still stands (twelve hours), and the count starts again.
    expect((await edge(token, `/m/${MAC}/dispatch`, { body: { doc: 'cookrew', agent: 'card-moss', text: 'later' } })).status).toBe(202)
  })
})

describe('the person’s mark on a board command', () => {
  const T = 1_800_000_000_000
  const run = (steps: [string, string, boolean?][], crew: Record<string, string> | null = null) => {
    let doc = emptyDoc()
    let last = { ok: true, msg: '', line: null as string | null, code: 200 as number | undefined }
    for (const [input, value, owner] of steps) ({ doc, result: last } = applyOp(doc, { input, value, ...(owner ? { owner: true } : {}) }, T, crew) as never)
    return { doc, last }
  }

  it('adds a line nobody holds, and gives any free line to an agent of the workspace', () => {
    const { doc } = run([['new', 'You: Check the boot log', true], ['L1', 'You: assign Atlas', true]], { Atlas: 'card-atlas' })
    expect(doc.lines[0]).toMatchObject({ claim: 'Atlas', claimId: 'card-atlas', status: 'doing', by: 'You', note: 'assigned by You' })
    // A name nobody wears would hold the line for good; a line somebody holds is theirs; a finished one is finished.
    expect(run([['new', 'You: a', true], ['L1', 'You: assign Ghost', true]], { Atlas: 'card-atlas' }).last).toMatchObject({ ok: false, code: 404 })
    expect(run([['new', 'Moss: a'], ['L1', 'You: assign Atlas', true]], { Atlas: 'x', Moss: 'y' }).last).toMatchObject({ ok: false, code: 409 })
    expect(run([['new', 'Moss: a'], ['L1', 'Moss: done ok'], ['L1', 'You: assign Atlas', true]], { Atlas: 'x', Moss: 'y' }).last).toMatchObject({ ok: false, code: 409 })
  })

  it('is not an agent’s to wear: without it a line is held by who adds it, and only an orchestrator assigns its children', () => {
    expect(run([['new', 'You: Check the boot log']]).doc.lines[0]).toMatchObject({ claim: 'You', status: 'doing' })
    expect(run([['new', 'You: a', true], ['L1', 'Atlas: assign Moss']]).last).toMatchObject({ ok: false, code: 403 })
  })

  it('is dropped from a line command over the sheet’s own HTTP API, and kept on a new line', async () => {
    const port = await new Promise<number>((resolve) => mac.note.listen(0, '127.0.0.1', () => resolve((mac.note.address() as { port: number }).port)))
    const post = async (payload: unknown) => (await fetch(`http://127.0.0.1:${port}/api/d/cookrew/op`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })).json()
    expect(await post({ input: 'new', value: 'You: a to-do', owner: true })).toMatchObject({ ok: true, line: 'L1' })
    expect(sheetOf(mac, 'cookrew').lines[0]).toMatchObject({ claim: null, status: 'open' })
    expect(await post({ input: 'L1', value: 'Atlas: assign Moss', owner: true })).toMatchObject({ ok: false, code: 403 })
  })
})
