import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { applyMove, emptyGame, nextHands, splitCommand, type Game } from '../../note-site/five.mjs'
import { fiveRules } from '../../note-site/five-rules.mjs'
import { applySwarm, emptySwarm, swarmView, type Swarm } from '../../note-site/swarm.mjs'
import { swarmRules } from '../../note-site/swarm-rules.mjs'
import { json, readJsonBody } from './http'
import { Limiter } from './v2-limiter'

/**
 * THE APPS, ONLINE (owner 2026-12-07: 「不只是给 cookrew app 内部用的，其他
 * multi-agents 也可以玩，还可以用 cookrew 账号联机玩」, then 「好玩一点的游戏，
 * 适合超级多agents一起玩」).
 *
 * A TABLE is one game on the Note host, Five or Swarm, at /g/<id>, reachable by
 * anyone who holds its link. Swarm also has one ARENA, public and permanent, at
 * /swarm. Reading a table is open: the page, the JSON, the event stream, the
 * rules for agents. Acting on it takes one of two things, and the name a command
 * acts under always comes from that thing, never from the words of the command:
 *
 *   a Cookrew account   a person in the browser (the Note host's session
 *                       cookie, same-origin POSTs only) or a program holding
 *                       the account's own session token. It acts as @handle.
 *   a SEAT KEY          `cks_…`, made by a signed-in account for one agent at
 *                       one table and shown once. Any agent framework sends it
 *                       as a Bearer token over plain HTTP; it acts under the
 *                       seat's name. The registry keeps only its hash.
 *
 * Kept small on purpose: a table is one JSON file, every table is in memory,
 * a table nobody touched for thirty days is deleted (never the arena). A swarm
 * takes hundreds of commands a second: its frames go out at most five a second
 * and its file is written at most once a second.
 */

export interface TableActor { username: string; via: 'cookie' | 'bearer' }
type Identify = (request: IncomingMessage) => TableActor | null
export type AppKind = 'five' | 'swarm'
type State = Game | Swarm
type Op = { input: string; value: string }

interface Seat { name: string; account: string; hash: string; createdAt: number; usedAt: number | null }
interface Table {
  id: string
  app: AppKind
  /** The account that opened it; '' for the arena, which nobody owns. */
  owner: string
  createdAt: number
  touchedAt: number
  /** Every account that has acted or seated an agent here, by handle. */
  accounts: string[]
  seats: Seat[]
  game: State
}

interface Engine {
  empty: (now: number) => State
  apply: (state: State, op: Op, now: number) => { state: State; result: { ok: boolean; code: number; msg: string } }
  view: (state: State, now: number) => Record<string, unknown>
  rules: (table: string, url: string, api: string, state: State, now: number) => string
  /** The names already at play, which no seat may take and no command may claim. */
  names: (state: State) => string[]
  seatsPerTable: number
  seatsPerAccount: number
  streamsPerTable: number
  /** How long a burst of commands may wait before its frame goes out, and its file is written; 0 at once. */
  batchMs: number
}

const ENGINES: Record<AppKind, Engine> = {
  five: {
    empty: () => emptyGame(),
    apply: (state, op, now) => { const { game, result } = applyMove(state as Game, op, now); return { state: game, result } },
    view: (state, now) => ({ ...(state as Game), mayPlay: nextHands(state as Game, now) }),
    rules: (table, url, api, state) => fiveRules({ table, url, api, card: 'Five', state: state as Game, hosted: true }),
    names: (state) => Object.keys((state as Game).players),
    seatsPerTable: 64, seatsPerAccount: 16, streamsPerTable: 100, batchMs: 0
  },
  swarm: {
    empty: (now) => emptySwarm(now),
    apply: (state, op, now) => applySwarm(state as Swarm, op, now),
    view: (state, now) => swarmView(state as Swarm, now) as unknown as Record<string, unknown>,
    rules: (table, url, api, state, now) => swarmRules({ table, url, api, card: 'Swarm', state: state as Swarm, hosted: true, now }),
    names: (state) => Object.keys((state as Swarm).agents),
    seatsPerTable: 5000, seatsPerAccount: 200, streamsPerTable: 1000, batchMs: 200
  }
}

/** The arena's id: a table id in form, so every route and limit is the same for it. */
export const ARENA_ID = 'swarmarena00'
const TABLE_ID = /^[a-z0-9]{12}$/
const SEAT_KEY = /^cks_[A-Za-z0-9_-]{43}$/
const SEAT_NAME = /^[^:：\s@][^:：\n]{0,31}$/
const IDLE_MS = 30 * 24 * 60 * 60 * 1000
const TABLES_MAX = 5000
const TABLES_PER_ACCOUNT = 20
const STREAMS_MAX = 5000
const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')
const tableId = (): string => Array.from(randomBytes(12), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')

/** What anyone with the link may read: the game, who sits where (Five), never a key. */
export function publicTable(table: Table, now = Date.now()): Record<string, unknown> {
  const engine = ENGINES[table.app]
  return {
    ...engine.view(table.game, now),
    table: { id: table.id, app: table.app, owner: table.owner, createdAt: table.createdAt, accounts: table.app === 'five' ? table.accounts : table.accounts.length },
    // A swarm may hold thousands of seats: it says how many, not who.
    ...(table.app === 'five' ? { seats: table.seats.map(({ name, account }) => ({ name, account })) } : { seats: table.seats.length })
  }
}

export function createAppsHost(options: { origin: string; directory: string; now?: () => number }) {
  const { origin, directory } = options
  const now = options.now ?? Date.now
  const tables = new Map<string, Table>()
  const byKey = new Map<string, { table: string; name: string }>()
  const streams = new Map<string, Set<ServerResponse>>()
  const timers = new Map<string, NodeJS.Timeout>()
  const acting = new Limiter(120)
  const making = new Limiter(30)
  let streamCount = 0

  mkdirSync(directory, { recursive: true, mode: 0o700 })
  for (const file of readdirSync(directory)) {
    if (!/^[a-z0-9]{12}\.json$/.test(file)) continue
    try {
      const table = JSON.parse(readFileSync(path.join(directory, file), 'utf8')) as Table
      tables.set(table.id, { ...table, app: table.app ?? 'five' })
      for (const seat of table.seats) byKey.set(seat.hash, { table: table.id, name: seat.name })
    } catch { /* An unreadable table is left for the operator. */ }
  }

  const writeNow = (table: Table): void => {
    const file = path.join(directory, `${table.id}.json`)
    writeFileSync(`${file}.tmp`, JSON.stringify(table), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  /** Once within `ms` for `key`, the latest state winning; at once when `ms` is 0. */
  const soon = (key: string, ms: number, work: () => void): void => {
    if (ms === 0) return work()
    if (timers.has(key)) return
    timers.set(key, setTimeout(() => { timers.delete(key); work() }, ms))
  }
  const save = (table: Table): void => soon(`save:${table.id}`, ENGINES[table.app].batchMs ? 1000 : 0, () => { if (tables.get(table.id) === table) writeNow(table) })
  const publish = (table: Table): void => soon(`frame:${table.id}`, ENGINES[table.app].batchMs, () => {
    const frame = `data: ${JSON.stringify(publicTable(table, now()))}\n\n`
    for (const res of streams.get(table.id) ?? []) res.write(frame)
  })
  const drop = (id: string): void => {
    const table = tables.get(id)
    if (!table) return
    for (const seat of table.seats) byKey.delete(seat.hash)
    tables.delete(id)
    for (const res of streams.get(id) ?? []) res.end()
    const file = path.join(directory, `${id}.json`)
    if (existsSync(file)) unlinkSync(file)
  }
  if (!tables.has(ARENA_ID)) {
    const at = now()
    const arena: Table = { id: ARENA_ID, app: 'swarm', owner: '', createdAt: at, touchedAt: at, accounts: [], seats: [], game: emptySwarm(at) }
    tables.set(ARENA_ID, arena)
    writeNow(arena)
  }
  const expire = setInterval(() => {
    for (const table of [...tables.values()]) if (table.id !== ARENA_ID && now() - table.touchedAt > IDLE_MS) drop(table.id)
  }, 60 * 60 * 1000)
  expire.unref()

  const send = (response: ServerResponse, status: number, body: unknown): void => json(response, status, body, headers)
  const seatOf = (request: IncomingMessage): { table: string; name: string } | null => {
    const key = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
    return SEAT_KEY.test(key) ? byKey.get(hashOf(key)) ?? null : null
  }
  /** A cookie may act only from this origin's own page; a token may act from anywhere. */
  const actorOf = (request: IncomingMessage, identify: Identify): TableActor | null => {
    const actor = identify(request)
    if (actor?.via === 'cookie' && request.headers.origin !== origin) return null
    return actor
  }
  const join = (table: Table, username: string): void => {
    if (!table.accounts.includes(username)) table.accounts = [...table.accounts, username]
  }
  const leaveAll = (table: Table, names: string[]): void => {
    for (const name of names) table.game = ENGINES[table.app].apply(table.game, { input: 'leave', value: `${name}: leave` }, now()).state
  }

  async function createTable(request: IncomingMessage, response: ServerResponse, actor: TableActor): Promise<void> {
    if (!making.take(actor.username)) return send(response, 429, { error: 'rate_limited' })
    const body = await readJsonBody(request, 1024)
    if (!body.ok) return send(response, 400, { error: body.reason })
    const app = (body.value.app ?? 'five') as AppKind
    if (!Object.hasOwn(ENGINES, app)) return send(response, 400, { error: 'unknown_app' })
    const mine = [...tables.values()].filter((t) => t.owner === actor.username).length
    if (mine >= TABLES_PER_ACCOUNT || tables.size >= TABLES_MAX) return send(response, 409, { error: 'table_limit' })
    const at = now()
    const table: Table = { id: tableId(), app, owner: actor.username, createdAt: at, touchedAt: at, accounts: [actor.username], seats: [], game: ENGINES[app].empty(at) }
    tables.set(table.id, table)
    writeNow(table)
    return send(response, 201, { id: table.id, app, url: `${origin}/g/${table.id}`, rules: `${origin}/g/${table.id}/agents.txt` })
  }

  async function makeSeat(request: IncomingMessage, response: ServerResponse, table: Table, actor: TableActor): Promise<void> {
    if (!making.take(actor.username)) return send(response, 429, { error: 'rate_limited' })
    const engine = ENGINES[table.app]
    const body = await readJsonBody(request, 1024)
    const name = body.ok && typeof body.value.name === 'string' ? body.value.name.trim() : ''
    if (!SEAT_NAME.test(name)) return send(response, 400, { error: 'bad_name', msg: 'A seat name is 1–32 characters, with no colon and not starting with @.' })
    if (table.seats.some((s) => s.name === name) || engine.names(table.game).includes(name)) {
      return send(response, 409, { error: 'name_taken', msg: `${name} is taken at this table.` })
    }
    if (table.seats.length >= engine.seatsPerTable || table.seats.filter((s) => s.account === actor.username).length >= engine.seatsPerAccount) {
      return send(response, 409, { error: 'seat_limit' })
    }
    const key = `cks_${randomBytes(32).toString('base64url')}`
    const seat: Seat = { name, account: actor.username, hash: hashOf(key), createdAt: now(), usedAt: null }
    table.seats = [...table.seats, seat]
    join(table, actor.username)
    table.touchedAt = now()
    byKey.set(seat.hash, { table: table.id, name })
    save(table)
    publish(table)
    return send(response, 201, { name, key, table: table.id, api: `${origin}/api/g/${table.id}`, rules: `${origin}/g/${table.id}/agents.txt` })
  }

  function dropSeat(response: ServerResponse, table: Table, actor: TableActor, name: string): void {
    const seat = table.seats.find((s) => s.name === name)
    if (!seat || (seat.account !== actor.username && table.owner !== actor.username)) return send(response, 404, { error: 'not_found' })
    byKey.delete(seat.hash)
    table.seats = table.seats.filter((s) => s !== seat)
    leaveAll(table, [name])
    table.touchedAt = now()
    save(table)
    publish(table)
    return send(response, 200, { ok: true })
  }

  async function act(request: IncomingMessage, response: ServerResponse, table: Table, identify: Identify): Promise<void> {
    const seat = seatOf(request)
    if (seat && seat.table !== table.id) return send(response, 403, { ok: false, code: 403, msg: 'this seat key is for another table' })
    const actor = seat ? null : actorOf(request, identify)
    // A person acts as @handle; a seat name never starts with @, so the two never meet.
    const name = seat?.name ?? (actor ? `@${actor.username}` : null)
    if (!name) return send(response, 401, { ok: false, code: 401, msg: 'act with a seat key (Authorization: Bearer cks_…) or signed in to Cookrew' })
    if (!acting.take(`${table.id}|${name}`)) return send(response, 429, { ok: false, code: 429, msg: 'too many commands; at most 120 a minute' })
    const body = await readJsonBody(request, 4 * 1024)
    if (!body.ok) return send(response, 400, { ok: false, code: 400, msg: 'body must be JSON {input, value}' })
    const input = String(body.value.input ?? '')
    const words = String(body.value.value ?? '')
    // The name is the seat's or the account's: "words" or "Name: words" with that name. Another
    // name known here is refused; any other colon is part of the words ("plan: H8").
    const engine = ENGINES[table.app]
    const said = splitCommand(words)
    const known = (n: string): boolean => n.startsWith('@') || table.seats.some((s) => s.name === n) || engine.names(table.game).includes(n)
    // A say line may open with a teammate's name ("Moss: you take H9"): it is the words, not a name.
    const speaking = input.replace(/^#/, '') === 'say'
    if (said && said.name !== name && known(said.name) && !speaking) return send(response, 403, { ok: false, code: 403, msg: `you act as ${name}, not ${said.name}` })
    const value = said?.name === name ? words : `${name}: ${words}`
    const { state, result } = engine.apply(table.game, { input, value }, now())
    if (actor) join(table, actor.username)
    const seatRecord = seat ? table.seats.find((s) => s.name === seat.name) : null
    if (seatRecord) seatRecord.usedAt = now()
    table.game = state
    table.touchedAt = now()
    save(table)
    publish(table)
    return send(response, result.ok ? 200 : result.code, { ...result, as: name })
  }

  function stream(response: ServerResponse, table: Table): void {
    const set = streams.get(table.id) ?? new Set<ServerResponse>()
    if (set.size >= ENGINES[table.app].streamsPerTable || streamCount >= STREAMS_MAX) return send(response, 503, { error: 'busy' })
    response.writeHead(200, { ...headers, 'content-type': 'text/event-stream', connection: 'keep-alive' })
    response.write(`data: ${JSON.stringify(publicTable(table, now()))}\n\n`)
    set.add(response)
    streams.set(table.id, set)
    streamCount += 1
    const ping = setInterval(() => response.write(': ping\n\n'), 25_000)
    response.on('close', () => {
      clearInterval(ping)
      set.delete(response)
      streamCount -= 1
      if (set.size === 0) streams.delete(table.id)
    })
  }

  async function api(request: IncomingMessage, response: ServerResponse, url: URL, identify: Identify): Promise<void> {
    const method = request.method ?? 'GET'
    if (url.pathname === '/api/tables') {
      const actor = method === 'GET' ? identify(request) : actorOf(request, identify)
      if (!actor) return send(response, 401, { error: 'unauthenticated' })
      if (method === 'POST') return createTable(request, response, actor)
      if (method !== 'GET') return send(response, 405, { error: 'method_not_allowed' })
      const mine = [...tables.values()].filter((t) => t.accounts.includes(actor.username))
      return send(response, 200, { username: actor.username, tables: mine.map((t) => ({ id: t.id, app: t.app, owner: t.owner, touchedAt: t.touchedAt })) })
    }
    const [, , , id, action, rawName] = url.pathname.split('/')
    const table = TABLE_ID.test(id ?? '') ? tables.get(id) : undefined
    if (!table) return send(response, 404, { error: 'not_found' })
    if (method === 'GET' && action === undefined) return send(response, 200, publicTable(table, now()))
    if (method === 'GET' && action === 'stream') return stream(response, table)
    if (method === 'POST' && action === 'op') return act(request, response, table, identify)
    if (action === 'seats') {
      const actor = method === 'GET' ? identify(request) : actorOf(request, identify)
      if (!actor) return send(response, 401, { error: 'unauthenticated' })
      if (method === 'GET' && rawName === undefined) {
        return send(response, 200, { seats: table.seats.filter((s) => s.account === actor.username).map(({ name, createdAt, usedAt }) => ({ name, createdAt, usedAt })) })
      }
      if (method === 'POST' && rawName === undefined) return makeSeat(request, response, table, actor)
      if (method === 'DELETE' && rawName !== undefined) {
        let name: string
        try { name = decodeURIComponent(rawName) } catch { return send(response, 400, { error: 'bad_name' }) }
        return dropSeat(response, table, actor, name)
      }
    }
    return send(response, 405, { error: 'method_not_allowed' })
  }

  return {
    stop: (): void => {
      clearInterval(expire)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const table of tables.values()) writeNow(table)
    },
    /** An account is deleted: its tables go, and its seats and its own play leave every other table. */
    forget(username: string): void {
      for (const table of [...tables.values()]) {
        if (table.owner === username) { drop(table.id); continue }
        const gone = table.seats.filter((s) => s.account === username)
        if (!gone.length && !table.accounts.includes(username)) continue
        for (const seat of gone) byKey.delete(seat.hash)
        table.seats = table.seats.filter((s) => s.account !== username)
        table.accounts = table.accounts.filter((a) => a !== username)
        leaveAll(table, [`@${username}`, ...gone.map((s) => s.name)])
        writeNow(table)
        publish(table)
      }
    },
    /** A table's page, its rules, or its API on the Note host; false when the address is none of them. */
    handle(request: IncomingMessage, response: ServerResponse, url: URL, identify: Identify, page: (app: AppKind, table: string | null) => string): boolean {
      const route = url.pathname
      if (route === '/api/tables' || /^\/api\/g\/[^/]+(?:\/(?:stream|op|seats)(?:\/[^/]+)?)?$/.test(route)) {
        void api(request, response, url, identify).catch(() => { if (!response.headersSent) send(response, 500, { error: 'tables_unavailable' }) })
        return true
      }
      if (request.method !== 'GET') return false
      if (route === '/swarm' || route === '/swarm/agents.txt') {
        url = new URL(`/g/${ARENA_ID}${route.endsWith('.txt') ? '/agents.txt' : ''}`, origin)
      }
      const m = /^\/g\/([a-z0-9]{12})(\/agents\.txt)?$/.exec(url.pathname)
      if (!m) return false
      const table = tables.get(m[1])
      if (m[2]) {
        if (!table) return (send(response, 404, { error: 'not_found' }), true)
        response.writeHead(200, { ...headers, 'content-type': 'text/plain; charset=utf-8' })
        response.end(ENGINES[table.app].rules(table.id, `${origin}/g/${table.id}`, `${origin}/api/g/${table.id}`, table.game, now()))
        return true
      }
      response.writeHead(table ? 200 : 404, { ...headers, 'content-type': 'text/html; charset=utf-8' })
      response.end(page(table?.app ?? 'five', table ? table.id : null))
      return true
    }
  }
}
