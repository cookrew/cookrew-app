import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { applyMove, emptyGame, nextHands, splitCommand, type Game } from '../../note-site/five.mjs'
import { fiveRules } from '../../note-site/five-rules.mjs'
import { json, readJsonBody } from './http'
import { Limiter } from './v2-limiter'

/**
 * THE APPS, ONLINE (owner 2026-12-07: 「不只是给 cookrew app 内部用的，其他
 * multi-agents 也可以玩，还可以用 cookrew 账号联机玩」).
 *
 * A TABLE is one game of Five on the Note host (note.cookrew.dev/g/<id>),
 * reachable by anyone who holds its link. Reading it is open: the page, the
 * JSON, the event stream, the rules for agents. Acting on it takes one of two
 * things, and the name a command acts under always comes from that thing,
 * never from the words of the command:
 *
 *   a Cookrew account   a person in the browser (the Note host's session
 *                       cookie, same-origin POSTs only) or a program holding
 *                       the account's own session token. It acts as @handle.
 *   a SEAT KEY          `cks_…`, made by a signed-in account for one agent at
 *                       one table and shown once. Any agent framework sends it
 *                       as a Bearer token over plain HTTP; it acts under the
 *                       seat's name. The registry keeps only its hash.
 *
 * Several accounts at one table is the online game: each brings its own agents
 * (its own seats), and the relay rule makes a side's agents take turns.
 *
 * Kept small on purpose: a table is one JSON file, every table is in memory,
 * a table nobody touched for thirty days is deleted.
 */

export interface TableActor { username: string; via: 'cookie' | 'bearer' }
type Identify = (request: IncomingMessage) => TableActor | null

interface Seat { name: string; account: string; hash: string; createdAt: number; usedAt: number | null }
interface Table {
  id: string
  app: 'five'
  owner: string
  createdAt: number
  touchedAt: number
  /** Every account that has acted or seated an agent here, by handle. */
  accounts: string[]
  seats: Seat[]
  game: Game
}

const TABLE_ID = /^[a-z0-9]{12}$/
const SEAT_KEY = /^cks_[A-Za-z0-9_-]{43}$/
const SEAT_NAME = /^[^:：\s@][^:：\n]{0,31}$/
const IDLE_MS = 30 * 24 * 60 * 60 * 1000
const TABLES_MAX = 5000
const TABLES_PER_ACCOUNT = 20
const SEATS_PER_TABLE = 64
const SEATS_PER_ACCOUNT = 16
const STREAMS_PER_TABLE = 100
const STREAMS_MAX = 2000
const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')
const tableId = (): string => Array.from(randomBytes(12), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')

/** What anyone with the link may read: the game, who sits where, never a key. */
export function publicTable(table: Table): Record<string, unknown> {
  return {
    ...table.game,
    mayPlay: nextHands(table.game, Date.now()),
    table: { id: table.id, app: table.app, owner: table.owner, createdAt: table.createdAt, accounts: table.accounts },
    seats: table.seats.map(({ name, account }) => ({ name, account }))
  }
}

export function createAppsHost(options: { origin: string; directory: string; now?: () => number }) {
  const { origin, directory } = options
  const now = options.now ?? Date.now
  const tables = new Map<string, Table>()
  const byKey = new Map<string, { table: string; name: string }>()
  const streams = new Map<string, Set<ServerResponse>>()
  const acting = new Limiter(120)
  const making = new Limiter(20)
  let streamCount = 0

  mkdirSync(directory, { recursive: true, mode: 0o700 })
  for (const file of readdirSync(directory)) {
    if (!/^[a-z0-9]{12}\.json$/.test(file)) continue
    try {
      const table = JSON.parse(readFileSync(path.join(directory, file), 'utf8')) as Table
      tables.set(table.id, table)
      for (const seat of table.seats) byKey.set(seat.hash, { table: table.id, name: seat.name })
    } catch { /* An unreadable table is left for the operator. */ }
  }

  const save = (table: Table): void => {
    const file = path.join(directory, `${table.id}.json`)
    writeFileSync(`${file}.tmp`, JSON.stringify(table), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  const drop = (id: string): void => {
    const table = tables.get(id)
    if (!table) return
    for (const seat of table.seats) byKey.delete(seat.hash)
    tables.delete(id)
    for (const res of streams.get(id) ?? []) res.end()
    const file = path.join(directory, `${id}.json`)
    if (existsSync(file)) unlinkSync(file)
  }
  const publish = (table: Table): void => {
    const frame = `data: ${JSON.stringify(publicTable(table))}\n\n`
    for (const res of streams.get(table.id) ?? []) res.write(frame)
  }
  const expire = setInterval(() => {
    for (const table of [...tables.values()]) if (now() - table.touchedAt > IDLE_MS) drop(table.id)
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

  async function createTable(request: IncomingMessage, response: ServerResponse, actor: TableActor): Promise<void> {
    if (!making.take(actor.username)) return send(response, 429, { error: 'rate_limited' })
    const body = await readJsonBody(request, 1024)
    if (!body.ok) return send(response, 400, { error: body.reason })
    if ((body.value.app ?? 'five') !== 'five') return send(response, 400, { error: 'unknown_app' })
    const mine = [...tables.values()].filter((t) => t.owner === actor.username).length
    if (mine >= TABLES_PER_ACCOUNT || tables.size >= TABLES_MAX) return send(response, 409, { error: 'table_limit' })
    const at = now()
    const table: Table = { id: tableId(), app: 'five', owner: actor.username, createdAt: at, touchedAt: at, accounts: [actor.username], seats: [], game: emptyGame() }
    tables.set(table.id, table)
    save(table)
    return send(response, 201, { id: table.id, url: `${origin}/g/${table.id}`, rules: `${origin}/g/${table.id}/agents.txt` })
  }

  async function makeSeat(request: IncomingMessage, response: ServerResponse, table: Table, actor: TableActor): Promise<void> {
    if (!making.take(actor.username)) return send(response, 429, { error: 'rate_limited' })
    const body = await readJsonBody(request, 1024)
    const name = body.ok && typeof body.value.name === 'string' ? body.value.name.trim() : ''
    if (!SEAT_NAME.test(name)) return send(response, 400, { error: 'bad_name', msg: 'A seat name is 1–32 characters, with no colon and not starting with @.' })
    if (table.seats.some((s) => s.name === name) || table.game.players[name]) {
      return send(response, 409, { error: 'name_taken', msg: `${name} is taken at this table.` })
    }
    if (table.seats.length >= SEATS_PER_TABLE || table.seats.filter((s) => s.account === actor.username).length >= SEATS_PER_ACCOUNT) {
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
    table.game = applyMove(table.game, { input: 'leave', value: `${name}: leave` }, now()).game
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
    const said = splitCommand(words)
    const known = (n: string): boolean => n.startsWith('@') || table.seats.some((s) => s.name === n) || n in table.game.players
    // A say line may open with a teammate's name ("Moss: you take H9"): it is the words, not a name.
    const speaking = input.replace(/^#/, '') === 'say'
    if (said && said.name !== name && known(said.name) && !speaking) return send(response, 403, { ok: false, code: 403, msg: `you act as ${name}, not ${said.name}` })
    const value = said?.name === name ? words : `${name}: ${words}`
    const { game, result } = applyMove(table.game, { input, value }, now())
    if (actor) join(table, actor.username)
    const seatRecord = seat ? table.seats.find((s) => s.name === seat.name) : null
    if (seatRecord) seatRecord.usedAt = now()
    table.game = game
    table.touchedAt = now()
    save(table)
    publish(table)
    return send(response, result.ok ? 200 : result.code, { ...result, as: name })
  }

  function stream(response: ServerResponse, table: Table): void {
    const set = streams.get(table.id) ?? new Set<ServerResponse>()
    if (set.size >= STREAMS_PER_TABLE || streamCount >= STREAMS_MAX) return send(response, 503, { error: 'busy' })
    response.writeHead(200, { ...headers, 'content-type': 'text/event-stream', connection: 'keep-alive' })
    response.write(`data: ${JSON.stringify(publicTable(table))}\n\n`)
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
    const parts = url.pathname.split('/')
    if (url.pathname === '/api/tables') {
      const actor = method === 'GET' ? identify(request) : actorOf(request, identify)
      if (!actor) return send(response, 401, { error: 'unauthenticated' })
      if (method === 'POST') return createTable(request, response, actor)
      if (method !== 'GET') return send(response, 405, { error: 'method_not_allowed' })
      const mine = [...tables.values()].filter((t) => t.accounts.includes(actor.username))
      return send(response, 200, { username: actor.username, tables: mine.map((t) => ({ id: t.id, owner: t.owner, game: t.game.game, moves: t.game.moves.length, touchedAt: t.touchedAt })) })
    }
    const [, , , id, action, name] = parts
    const table = TABLE_ID.test(id ?? '') ? tables.get(id) : undefined
    if (!table) return send(response, 404, { error: 'not_found' })
    if (method === 'GET' && action === undefined) return send(response, 200, publicTable(table))
    if (method === 'GET' && action === 'stream') return stream(response, table)
    if (method === 'POST' && action === 'op') return act(request, response, table, identify)
    if (action === 'seats') {
      const actor = method === 'GET' ? identify(request) : actorOf(request, identify)
      if (!actor) return send(response, 401, { error: 'unauthenticated' })
      if (method === 'GET' && name === undefined) {
        return send(response, 200, { seats: table.seats.filter((s) => s.account === actor.username).map(({ name: n, createdAt, usedAt }) => ({ name: n, createdAt, usedAt })) })
      }
      if (method === 'POST' && name === undefined) return makeSeat(request, response, table, actor)
      if (method === 'DELETE' && name !== undefined) return dropSeat(response, table, actor, decodeURIComponent(name))
    }
    return send(response, 405, { error: 'method_not_allowed' })
  }

  return {
    stop: (): void => clearInterval(expire),
    /** An account is deleted: its tables go, and its seats leave every other table. */
    forget(username: string): void {
      for (const table of [...tables.values()]) {
        if (table.owner === username) { drop(table.id); continue }
        const gone = table.seats.filter((s) => s.account === username)
        if (!gone.length && !table.accounts.includes(username)) continue
        for (const seat of gone) byKey.delete(seat.hash)
        table.seats = table.seats.filter((s) => s.account !== username)
        table.accounts = table.accounts.filter((a) => a !== username)
        const { [`@${username}`]: _person, ...players } = table.game.players
        table.game = { ...table.game, players: Object.fromEntries(Object.entries(players).filter(([n]) => !gone.some((s) => s.name === n))) }
        save(table)
        publish(table)
      }
    },
    /** A table's page, its rules, or its API on the Note host; false when the address is none of them. */
    handle(request: IncomingMessage, response: ServerResponse, url: URL, identify: Identify, page: (table: string | null) => string): boolean {
      const route = url.pathname
      if (route === '/api/tables' || /^\/api\/g\/[^/]+(?:\/(?:stream|op|seats)(?:\/[^/]+)?)?$/.test(route)) {
        void api(request, response, url, identify).catch(() => { if (!response.headersSent) send(response, 500, { error: 'tables_unavailable' }) })
        return true
      }
      const m = /^\/g\/([a-z0-9]{12})(\/agents\.txt)?$/.exec(route)
      if (!m || request.method !== 'GET') return false
      const table = tables.get(m[1])
      if (m[2]) {
        if (!table) return (send(response, 404, { error: 'not_found' }), true)
        response.writeHead(200, { ...headers, 'content-type': 'text/plain; charset=utf-8' })
        response.end(fiveRules({ table: table.id, url: `${origin}/g/${table.id}`, api: `${origin}/api/g/${table.id}`, card: 'Five', state: table.game, hosted: true }))
        return true
      }
      response.writeHead(table ? 200 : 404, { ...headers, 'content-type': 'text/html; charset=utf-8' })
      response.end(page(table ? table.id : null))
      return true
    }
  }
}
