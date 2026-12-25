// A WHOLE COBOARD, SIGNED IN, ON LOOPBACK: the site's page, the auth host's app sign-in, the API host's
// edge, and any number of "computers", each with a real Note host's sheets and the real route the daemon
// answers (src/main/app-board-remote.ts). Three origins, as in production (they differ by port here), so
// the page's cross-origin calls, their preflights and the redirect back are the real ones.
//
// The relay is the one stand-in: where the registry would carry an exchange down a computer's line, this
// asks that computer's own server over HTTP with the bridge's mark on it, which is what the daemon sees.

import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createLocalNoteServer, type NoteAgent } from '../../note-site/server.mjs'
import { agentRules } from '../../note-site/rules.mjs'
import { emptyDoc } from '../../note-site/board.mjs'
import { enterApiHost } from '../../registry/src/api-host'
import { createAppsAuth } from '../../registry/src/apps-auth'
import { handleAppsEdge, type AppsEdgeDeps } from '../../registry/src/apps-edge'
import type { V2Identity } from '../../registry/src/v2-http'
import { appsPolicy, noteApp, tableApp, TABLE_APP_PATH, TABLE_FRAME_PATH, TABLE_FRAME_POLICY } from '../../registry/src/site-static'
import { createAppBoard, type RemoteBoard } from '../../src/main/app-board-remote'
import { createAppTables, roomGuests, type AppTables } from '../../src/main/app-table-remote'
import { isPageType } from '../../relay/src/canvas-policy'
import { relayedRequest } from '../../src/main/host-gate'
import { RELAY_MARKER } from '../../src/main/relay-base'
import { appResourceFor, type AppAccessClaims } from '../../src/shared/app-access'

export interface StageComputer {
  readonly id: string
  readonly name: string
  online: boolean
  /** Whose computer the registry says it is. */
  readonly owner: string
  /** The person this computer itself is signed in as. */
  person: string | null
  readonly boards: RemoteBoard[]
  /** Its workspaces' agents by sheet: name, card id, and what the sheet shows of each. */
  readonly crew: Map<string, { id: string; agent: NoteAgent }[]>
  /** Every task handed to an agent here: which agent, and the words it was sent. */
  readonly dispatched: { agent: string; text: string }[]
  /** What the dispatch engine answers; 202 by default. */
  dispatchAnswer: { status: number; body: Record<string, unknown> }
  readonly note: ReturnType<typeof createLocalNoteServer>
  readonly port: number
  /** A sandbox: the guest list on its row at the registry, which the edge and the sandbox itself both read. Null: a person's computer. */
  guests: string[] | null
  /** How long this computer takes to answer down the relay; 0 by default. */
  slowMs: number
  /** What this computer was last sent in Authorization down the relay. */
  lastBearer: string | null
  /**
   * Opens this computer's doors to the tables an agent hosts on it, and answers where scripts here
   * reach its own Note server (the host of a table, its agent players). The Note server listens for it.
   */
  hostTables(): Promise<string>
}

export interface Stage {
  readonly site: string
  readonly auth: string
  readonly api: string
  /** Who is signed in on the auth host in "this browser"; null for nobody. */
  who: { username: string; session: string } | null
  /** The sign-ins that still stand, by person. */
  readonly sessions: Map<string, Set<string>>
  readonly computers: StageComputer[]
  addComputer(spec: { id: string; name: string; person: string; sandbox?: { guests: string[] }; workspaces: { id: string; doc: string; name: string; agents?: { id: string; agent: Partial<NoteAgent> & { name: string } }[] }[] }): Promise<StageComputer>
  /** A token as the registry signs one, for a test that needs one made its own way. */
  signClaims(claims: AppAccessClaims): string
  now: number
  stop(): Promise<void>
}

const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
const close = (server: http.Server): Promise<void> => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()) })
const body = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
  })

export async function startCoboardStage(): Promise<Stage> {
  const dir = mkdtempSync(path.join(tmpdir(), 'coboard-stage-'))
  const keys = generateKeyPairSync('ed25519')
  const signClaims = (claims: AppAccessClaims): string => {
    const text = Buffer.from(JSON.stringify(claims)).toString('base64url')
    return `${text}.${sign(null, Buffer.from(text), keys.privateKey).toString('base64url')}`
  }
  const signedHere = (token: string): boolean => {
    const [text, signature, extra] = token.split('.')
    if (!text || !signature || extra !== undefined) return false
    try {
      return verify(null, Buffer.from(text), keys.publicKey, Buffer.from(signature, 'base64url'))
    } catch {
      return false
    }
  }
  const computers: StageComputer[] = []
  const sessions = new Map<string, Set<string>>()
  const servers: http.Server[] = []

  // The three origins need each other's addresses before any of them answers: listen first.
  const siteServer = http.createServer((request, response) => void serveSite(request, response))
  const authServer = http.createServer((request, response) => void serveAuth(request, response))
  const apiServer = http.createServer((request, response) => serveApi(request, response))
  servers.push(siteServer, authServer, apiServer)
  const [sitePort, authPort, apiPort] = await Promise.all([listen(siteServer), listen(authServer), listen(apiServer)])
  // Three names for one loopback, so the three are three sites to a browser as in production (cookies and all).
  const site = `http://127.0.0.1:${sitePort}`
  const auth = `http://localhost:${authPort}`
  const api = `http://127.0.0.1:${apiPort}`

  const stage: Stage = {
    site, auth, api, who: null, sessions, computers, signClaims, now: 0,
    addComputer: async (spec) => {
      const crew = new Map(spec.workspaces.map((w) => [w.doc, (w.agents ?? []).map((a) => ({
        id: a.id,
        agent: { state: 'idle', harness: 'claude', role: null, orch: false, workspace: w.name, turns: 0, since: null, tail: null, ask: null, ...a.agent } as NoteAgent
      }))]))
      // The tables an agent hosts on this computer (src/main/app-table-remote.ts), behind its two doors.
      let tables: AppTables | null = null
      const note = createLocalNoteServer({
        data: path.join(dir, spec.id),
        assets: path.resolve('note-site'),
        tables: (request, response, url) => tables?.local(request, response, url) ?? false,
        agentIds: (doc) => Object.fromEntries((crew.get(doc) ?? []).map((a) => [a.agent.name, a.id])),
        agents: (doc) => (crew.get(doc) ?? []).map((a) => a.agent)
      })
      const computer: StageComputer = {
        id: spec.id, name: spec.name, online: true, owner: spec.person, person: spec.person, crew, dispatched: [], dispatchAnswer: { status: 202, body: { id: 'd-1' } },
        boards: spec.workspaces.map((w) => ({ id: w.id, doc: w.doc, name: w.name })), note, port: 0,
        guests: spec.sandbox ? [...spec.sandbox.guests] : null, lastBearer: null, slowMs: 0,
        hostTables: async () => {
          const local = `http://127.0.0.1:${note.listening ? (note.address() as { port: number }).port : await listen(note)}`
          tables ??= createAppTables({
            person: () => computer.person,
            resource: () => appResourceFor(api, 'table'),
            signed: async (token) => signedHere(token),
            relayed: (request) => relayedRequest(request),
            directory: path.join(dir, `${spec.id}-tables`),
            machine: () => computer.id,
            // A sandbox reads its own row's guest list; a person's computer has none to read.
            ...(spec.sandbox ? { guest: roomGuests({ read: async () => computer.guests, now: () => stage.now || Date.now() }) } : {}),
            page: `${site}${TABLE_APP_PATH}`,
            local: () => local,
            now: () => stage.now || Date.now()
          })
          return local
        }
      }
      const appBoard = createAppBoard({
        person: () => computer.person,
        resource: () => appResourceFor(api, 'note'),
        signed: async (token) => signedHere(token),
        relayed: (request) => relayedRequest(request),
        machineName: () => computer.name,
        boards: () => computer.boards,
        sheet: (doc) => note.sheet(doc),
        apply: (doc, op) => note.apply(doc, op),
        dispatch: async (agent, text) => {
          if (computer.dispatchAnswer.status < 400) computer.dispatched.push({ agent, text })
          return computer.dispatchAnswer
        },
        now: () => stage.now || Date.now()
      })
      const server = http.createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://computer.local')
        computer.lastBearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? null
        if (url.pathname.startsWith('/api/apps/note/')) return void appBoard(request, response, url)
        if (url.pathname.startsWith('/api/apps/table/')) return void tables?.web(request, response, url)
        response.writeHead(404).end()
      })
      servers.push(server)
      Object.assign(computer, { port: await listen(server) })
      computers.push(computer)
      return computer
    },
    stop: async () => {
      await Promise.all(servers.map(close))
      for (const computer of computers) computer.note.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const appsAuth = createAppsAuth({
    issuer: auth, site, apiOrigin: api, console: null, sign: signClaims,
    // The stage's stand-in for the auth host's own cookie: whoever the test says is signed in "in this browser".
    signedIn: () => stage.who,
    now: () => stage.now || Date.now()
  })
  const edge: AppsEdgeDeps = {
    apiOrigin: api, site, signedHere, now: () => stage.now || Date.now(),
    sessionLive: (handle, session) => sessions.get(handle)?.has(session) === true,
    machinesOf: (handle) => computers.filter((c) => c.owner === handle && c.guests === null).map((c) => ({ id: c.id, name: c.name, online: c.online, lastSeenAt: c.online ? Date.now() : 1 })),
    roomsOf: (handle) => computers.filter((c) => c.guests !== null && (c.owner === handle || c.guests.includes(handle))).map((c) => ({ id: c.id, name: c.name, online: c.online, owner: c.owner })),
    sign: signClaims,
    // Down a computer's line, as the daemon sees it: from loopback, with the bridge's mark, the token unchanged.
    relay: (request, response, parts) => {
      const computer = computers.find((c) => c.id === parts[2])
      if (!computer) return false
      void (async () => {
        const sent = await body(request)
        if (computer.slowMs > 0) await new Promise((resolve) => setTimeout(resolve, computer.slowMs))
        const url = new URL(request.url ?? '/', 'http://x')
        const answer = await fetch(`http://127.0.0.1:${computer.port}/${parts.slice(3).join('/')}${url.search}`, {
          method: request.method,
          headers: { [RELAY_MARKER]: '1', ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}), ...(sent.length ? { 'content-type': 'application/json' } : {}) },
          ...(sent.length ? { body: sent.toString('utf8') } : {})
        })
        const type = answer.headers.get('content-type') ?? 'application/octet-stream'
        // As the relay does (relay/src/canvas.ts): an API's answers are carried, a page is refused.
        if (isPageType(type)) { response.writeHead(502, { 'content-type': 'application/json' }); return void response.end(JSON.stringify({ error: 'not_an_api' })) }
        response.writeHead(answer.status, { 'content-type': type, 'cache-control': 'private, no-store' })
        response.end(Buffer.from(await answer.arrayBuffer()))
      })()
      return true
    }
  }

  const page = readFileSync('note-site/page.html', 'utf8').replace('<body>', `<body data-doc="note" data-rules="/app/note/agents.txt" data-auth="${auth}" data-api="${api}">`)
  async function serveSite(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', site)
    const module = /^\/note-assets\/(board|rules|local)\.mjs$/.exec(url.pathname)?.[1]
    if (url.pathname === '/app/note') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src ${api} ${auth}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'` })
      return void response.end(page)
    }
    if (module) {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      return void response.end(readFileSync(`note-site/${module}.mjs`))
    }
    // A hosted table's shell and its frame, under the very policies the site ships them with (site-static.ts).
    if (url.pathname === TABLE_APP_PATH) {
      const table = tableApp({ auth, api })
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': appsPolicy(noteApp({ auth, api }).policy, table.script) })
      return void response.end(table.page)
    }
    if (url.pathname === TABLE_FRAME_PATH) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': TABLE_FRAME_POLICY })
      return void response.end(tableApp({ auth, api }).frame)
    }
    if (url.pathname === '/app/note/agents.txt') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      return void response.end(agentRules({ doc: 'note', url: `${site}/app/note`, api: null, card: 'TODO', state: emptyDoc() as unknown as Record<string, unknown> }))
    }
    response.writeHead(404).end()
  }
  async function serveAuth(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', auth)
    // The stage's own switch, standing in for the sign-in page: who "this browser" is on the auth host.
    if (url.pathname === '/stage/sign-in') {
      const username = url.searchParams.get('as')
      const session = `sitting-${username}-${(sessions.get(username ?? '')?.size ?? 0) + 1}`
      stage.who = username ? { username, session } : null
      if (username) sessions.set(username, new Set([...(sessions.get(username) ?? []), session]))
      const back = url.searchParams.get('back')
      response.writeHead(back?.startsWith('/apps/authorize/') ? 303 : 204, back?.startsWith('/apps/authorize/') ? { location: back } : {})
      return void response.end()
    }
    if (!(await appsAuth.handle(request, response, url))) response.writeHead(404).end()
  }
  function serveApi(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', api)
    // The API host's own door, as in production: which page origin may call which path, and its preflight.
    if (enterApiHost({ origin: site, consoleOrigin: 'http://console.invalid' } as unknown as V2Identity, request, response, url)) return
    if (!handleAppsEdge(request, response, url, edge)) response.writeHead(404).end()
  }
  return stage
}
