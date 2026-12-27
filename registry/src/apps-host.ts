import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { applyMove, emptyGame, nextHands, splitCommand, type Game } from '../../note-site/five.mjs'
import { fiveRules } from '../../note-site/five-rules.mjs'
import { applySwarm, emptySwarm, swarmView, type Swarm } from '../../note-site/swarm.mjs'
import { swarmRules } from '../../note-site/swarm-rules.mjs'
import {
  emptyHost, hostEnqueue, hostLeft, hostMine, hostPage, hostPageHtml, hostRead, hostRules, hostSay, hostView,
  HOST_HASH, HOST_KEY, HOST_PAGE_MAX, type HostGame
} from './host-table'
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
 * A HOSTED table (`host`, owner 2026-12-25) has no rules here: an agent holding its HOST KEY
 * (`ckh_…`) is its server (host-table.ts). A signed-in person opens it for the key's
 * fingerprint, a person sits down for a key of their own (`sit`: the browser session lasts
 * fifteen minutes, a game longer), and the host seats its agent players itself.
 *
 * Kept small on purpose: a table is one JSON file, every table is in memory,
 * a table nobody touched for thirty days is deleted (never the arena). A swarm
 * takes hundreds of commands a second: its frames go out at most five a second
 * and its file is written at most once a second.
 */

export interface TableActor { username: string; via: 'cookie' | 'bearer' }
type Identify = (request: IncomingMessage) => TableActor | null
export type AppKind = 'five' | 'swarm' | 'host'
type State = Game | Swarm | HostGame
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
  },
  host: {
    empty: () => emptyHost('', ''),
    // The one command a table itself sends an engine: a name is gone for good.
    apply: (state, op, now) => ({
      state: op.input === 'leave' ? hostLeft(state as HostGame, op.value.replace(/: leave$/, ''), now) : state,
      result: { ok: true, code: 200, msg: '' }
    }),
    view: (state, now) => hostView(state as HostGame, now),
    rules: (table, url, api, state) => hostRules({ table, url, api, game: state as HostGame }),
    names: () => [],
    seatsPerTable: 64, seatsPerAccount: 64, streamsPerTable: 200, batchMs: 0
  }
}

/** The shell page of a hosted table frames the host's page and nothing else; it alone talks to the table. */
const HOST_SHELL_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
/**
 * The host's page is an agent's words run as code, so it runs with nothing: `sandbox` gives it an
 * origin of its own (no cookie, no storage of this host), and with no connect-src it reaches no
 * network at all. It hears the view from the shell and sends actions to it (host-table.ts).
 */
const HOST_PAGE_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
/** How long the host's read of its inbox may wait for an action, in seconds. */
const HOST_WAIT_MAX = 25

/** The arena's id: a table id in form, so every route and limit is the same for it. */
export const ARENA_ID = 'swarmarena00'
const TABLE_ID = /^[a-z0-9]{12}$/
const SEAT_KEY = /^cks_[A-Za-z0-9_-]{43}$/
const SEAT_NAME = /^[^:：\s@][^:：\n]{0,31}$/
const IDLE_MS = 30 * 24 * 60 * 60 * 1000
const TABLES_MAX = 5000
const TABLES_PER_ACCOUNT = 20
/** A hosted table whose host was last seen this long ago no longer counts as one its owner has open. */
const HOST_GONE_MS = 24 * 60 * 60 * 1000
const STREAMS_MAX = 5000
const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')
const tableId = (): string => Array.from(randomBytes(12), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')

/** Keys one person may hold at a hosted table: one for each screen they play from. */
const SIT_KEYS = 4
/** Who sits at the table, each name once (a person holds a key for each screen). */
const seatNames = (table: Table): { name: string; account: string }[] =>
  [...new Map(table.seats.map(({ name, account }) => [name, { name, account }])).values()]

/** What anyone with the link may read: the game, who sits where (Five), never a key. */
export function publicTable(table: Table, now = Date.now()): Record<string, unknown> {
  const engine = ENGINES[table.app]
  return {
    ...engine.view(table.game, now),
    table: { id: table.id, app: table.app, owner: table.owner, createdAt: table.createdAt, accounts: table.app !== 'swarm' ? table.accounts : table.accounts.length },
    // A swarm may hold thousands of seats: it says how many, not who.
    ...(table.app !== 'swarm' ? { seats: seatNames(table) } : { seats: table.seats.length })
  }
}

export function createAppsHost(options: {
  origin: string; directory: string; now?: () => number
  /** The one kind of table opened here, and no arena (a person's computer hosts an agent's tables and nothing else). Absent: every kind. */
  only?: AppKind
  /** How many tables one account may have open here. Absent: TABLES_PER_ACCOUNT. */
  perAccount?: number
}) {
  const { origin, directory } = options
  const now = options.now ?? Date.now
  const tables = new Map<string, Table>()
  const byKey = new Map<string, { table: string; name: string }>()
  /** A hosted table by its host key's fingerprint. */
  const byHost = new Map<string, string>()
  /** The host's read waiting for an action, one a table: what answers it. */
  const waiting = new Map<string, () => void>()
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
      // A table of a kind this host does not open (one an earlier version left) is not loaded: it answers nothing here.
      if (options.only !== undefined && (table.app ?? 'five') !== options.only) continue
      tables.set(table.id, { ...table, app: table.app ?? 'five' })
      for (const seat of table.seats) byKey.set(seat.hash, { table: table.id, name: seat.name })
      if (table.app === 'host') byHost.set((table.game as HostGame).hostHash, table.id)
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
  /**
   * A STREAM THIS HOST ENDED IS NOT WRITTEN TO AGAIN. `end()` on an answer whose reader has stalled does not close
   * it until its bytes are out, so it is still among a table's streams: a frame and the beat would come to it again,
   * and Node answers a write after the end with an 'error' on the answer.
   */
  const over = (res: ServerResponse): boolean => res.writableEnded || res.destroyed
  const publish = (table: Table): void => soon(`frame:${table.id}`, ENGINES[table.app].batchMs, () => {
    const frame = `data: ${JSON.stringify(publicTable(table, now()))}\n\n`
    for (const res of streams.get(table.id) ?? []) if (!over(res)) res.write(frame)
  })
  const drop = (id: string): void => {
    const table = tables.get(id)
    if (!table) return
    for (const seat of table.seats) byKey.delete(seat.hash)
    if (table.app === 'host') byHost.delete((table.game as HostGame).hostHash)
    waiting.get(id)?.()
    tables.delete(id)
    for (const res of streams.get(id) ?? []) res.end()
    const file = path.join(directory, `${id}.json`)
    if (existsSync(file)) unlinkSync(file)
  }
  if (options.only === undefined && !tables.has(ARENA_ID)) {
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
    if (!Object.hasOwn(ENGINES, app) || (options.only !== undefined && app !== options.only)) return send(response, 400, { error: 'unknown_app' })
    // A hosted table is opened for its host key's fingerprint; opened already, that table is the answer.
    const hostHash = app === 'host' ? String(body.value.host ?? '') : ''
    if (app === 'host' && !HOST_HASH.test(hostHash)) return send(response, 400, { error: 'bad_host' })
    const opened = app === 'host' ? byHost.get(hostHash) : undefined
    if (opened !== undefined) return send(response, 200, { id: opened, app, url: `${origin}/g/${opened}`, rules: `${origin}/g/${opened}/agents.txt` })
    // A hosted table its host closed is a record, not a table in use: it does not count against opening the next.
    // Nor is one whose host has not been seen for a day: only the host closes a table, and a host script that died never will.
    const inUse = (t: Table): boolean => {
      if (t.app !== 'host') return true
      const game = t.game as { closed?: boolean; hostSeenAt?: number | null }
      return game.closed !== true && now() - Math.max(game.hostSeenAt ?? 0, t.createdAt) < HOST_GONE_MS
    }
    const mine = [...tables.values()].filter((t) => t.owner === actor.username && inUse(t)).length
    if (mine >= (options.perAccount ?? TABLES_PER_ACCOUNT) || tables.size >= TABLES_MAX) return send(response, 409, { error: 'table_limit' })
    const at = now()
    const game = app === 'host' ? emptyHost(hostHash, body.value.title) : ENGINES[app].empty(at)
    const table: Table = { id: tableId(), app, owner: actor.username, createdAt: at, touchedAt: at, accounts: [actor.username], seats: [], game }
    tables.set(table.id, table)
    if (app === 'host') byHost.set(hostHash, table.id)
    writeNow(table)
    return send(response, 201, { id: table.id, app, url: `${origin}/g/${table.id}`, rules: `${origin}/g/${table.id}/agents.txt` })
  }

  /** A seat for an agent, under `account`: the signed-in person's, or the table's owner when its host seats a player. */
  async function makeSeat(request: IncomingMessage, response: ServerResponse, table: Table, account: string): Promise<void> {
    if (!making.take(account)) return send(response, 429, { error: 'rate_limited' })
    const engine = ENGINES[table.app]
    const body = await readJsonBody(request, 1024)
    const name = body.ok && typeof body.value.name === 'string' ? body.value.name.trim() : ''
    if (!SEAT_NAME.test(name)) return send(response, 400, { error: 'bad_name', msg: 'A seat name is 1–32 characters, with no colon and not starting with @.' })
    if (table.seats.some((s) => s.name === name) || engine.names(table.game).includes(name)) {
      return send(response, 409, { error: 'name_taken', msg: `${name} is taken at this table.` })
    }
    if (table.seats.length >= engine.seatsPerTable || table.seats.filter((s) => s.account === account).length >= engine.seatsPerAccount) {
      return send(response, 409, { error: 'seat_limit' })
    }
    const key = `cks_${randomBytes(32).toString('base64url')}`
    const seat: Seat = { name, account, hash: hashOf(key), createdAt: now(), usedAt: null }
    table.seats = [...table.seats, seat]
    join(table, account)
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
    if (table.app === 'host') return hostAct(response, table, name, actor, body.ok ? body.value : null)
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

  // ── A hosted table (host-table.ts) ──────────────────────────────────────────────────────────

  const isHost = (request: IncomingMessage, table: Table): boolean => {
    const key = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
    if (table.app !== 'host' || !HOST_KEY.test(key)) return false
    return timingSafeEqual(Buffer.from(hashOf(key), 'hex'), Buffer.from((table.game as HostGame).hostHash, 'hex'))
  }
  const changed = (table: Table, game: HostGame): void => {
    table.game = game
    table.touchedAt = now()
    save(table)
  }

  /** A player's action: stamped with who sent it, queued for the host, and the host's waiting read answered. */
  function hostAct(response: ServerResponse, table: Table, name: string, actor: TableActor | null, body: Record<string, unknown> | null): void {
    if (body === null || !Object.hasOwn(body, 'do')) return send(response, 400, { ok: false, code: 400, msg: 'body must be JSON {"do": …}' })
    const game = table.game as HostGame
    const queued = hostEnqueue(game, name, body.do, now())
    if (!queued.ok) return send(response, queued.code, { ok: false, code: queued.code, msg: queued.error })
    if (actor) join(table, actor.username)
    const seat = table.seats.find((s) => s.name === name)
    if (seat) seat.usedAt = now()
    changed(table, queued.game)
    waiting.get(table.id)?.()
    return send(response, 200, { ok: true, n: game.next, as: name })
  }

  /** A person sits down: a key of their own for this table, acting as @handle for as long as the table stands. */
  function sit(response: ServerResponse, table: Table, actor: TableActor): void {
    if (table.app !== 'host') return send(response, 404, { error: 'not_found' })
    if (!making.take(actor.username)) return send(response, 429, { error: 'rate_limited' })
    const name = `@${actor.username}`
    // A person plays from several screens (a phone, a desk): a key for each, the oldest let go past SIT_KEYS.
    const held = table.seats.filter((s) => s.name === name)
    if (held.length === 0 && seatNames(table).length >= ENGINES.host.seatsPerTable) return send(response, 409, { error: 'seat_limit' })
    const old = held.length >= SIT_KEYS ? held[0] : undefined
    if (old) byKey.delete(old.hash)
    const key = `cks_${randomBytes(32).toString('base64url')}`
    const seat: Seat = { name, account: actor.username, hash: hashOf(key), createdAt: now(), usedAt: null }
    table.seats = [...table.seats.filter((s) => s !== old), seat]
    join(table, actor.username)
    table.touchedAt = now()
    byKey.set(seat.hash, { table: table.id, name })
    save(table)
    publish(table)
    return send(response, 201, { name, key, table: table.id })
  }

  /** What the caller alone sees: by its seat key, or signed in. */
  function mine(request: IncomingMessage, response: ServerResponse, table: Table, identify: Identify): void {
    if (table.app !== 'host') return send(response, 404, { error: 'not_found' })
    const seat = seatOf(request)
    if (seat && seat.table !== table.id) return send(response, 403, { error: 'other_table' })
    const actor = seat ? null : identify(request)
    const name = seat?.name ?? (actor ? `@${actor.username}` : null)
    if (!name) return send(response, 401, { error: 'unauthenticated' })
    const game = table.game as HostGame
    return send(response, 200, { as: name, mine: hostMine(game, name), rev: game.rev })
  }

  /** The host's own calls: its inbox (which may wait), what it says is seen, its page, a seat for an agent player. */
  async function hostCall(request: IncomingMessage, response: ServerResponse, table: Table, url: URL, what: string | undefined): Promise<void> {
    if (!isHost(request, table)) return send(response, 401, { error: 'not_the_host' })
    const method = request.method ?? 'GET'
    const game = table.game as HostGame
    if (method === 'GET' && what === 'inbox') {
      const after = Math.max(0, Math.floor(Number(url.searchParams.get('after') ?? 0)) || 0)
      const wait = Math.min(HOST_WAIT_MAX, Math.max(0, Number(url.searchParams.get('wait') ?? 0) || 0))
      const wasLive = hostView(game, now()).hostLive
      changed(table, hostRead(game, after, now()))
      if (!wasLive) publish(table)
      const answer = (): void => {
        const at = table.game as HostGame
        if (!response.headersSent) send(response, 200, { actions: at.inbox, next: at.next, rev: at.rev, seats: seatNames(table) })
      }
      if ((table.game as HostGame).inbox.length > 0 || wait === 0) return answer()
      waiting.get(table.id)?.() // a second read takes the place of the first
      const timer = setTimeout(() => done(), wait * 1000)
      const done = (): void => {
        clearTimeout(timer)
        if (waiting.get(table.id) === done) waiting.delete(table.id)
        answer()
      }
      waiting.set(table.id, done)
      response.on('close', () => { clearTimeout(timer); if (waiting.get(table.id) === done) waiting.delete(table.id) })
      return
    }
    if (method === 'PUT' && (what === 'view' || what === 'page')) {
      const body = await readJsonBody(request, what === 'page' ? HOST_PAGE_MAX * 2 : 512 * 1024)
      if (!body.ok) return send(response, body.reason === 'too_large' ? 413 : 400, { error: body.reason })
      const said = what === 'page' ? hostPage(game, body.value.html, now()) : hostSay(game, body.value, now())
      if (!said.ok) return send(response, said.code, { error: said.error })
      changed(table, said.game)
      publish(table)
      return send(response, 200, { ok: true, rev: said.game.rev, pageRev: said.game.pageRev })
    }
    if (method === 'POST' && what === 'seats') return makeSeat(request, response, table, table.owner)
    return send(response, 405, { error: 'method_not_allowed' })
  }

  function stream(response: ServerResponse, table: Table): void {
    const set = streams.get(table.id) ?? new Set<ServerResponse>()
    if (set.size >= ENGINES[table.app].streamsPerTable || streamCount >= STREAMS_MAX) return send(response, 503, { error: 'busy' })
    response.writeHead(200, { ...headers, 'content-type': 'text/event-stream', connection: 'keep-alive' })
    response.write(`data: ${JSON.stringify(publicTable(table, now()))}\n\n`)
    set.add(response)
    streams.set(table.id, set)
    streamCount += 1
    const ping = setInterval(() => {
      // Ended and not yet closed: there is nothing left to keep alive.
      if (over(response)) clearInterval(ping)
      else response.write(': ping\n\n')
    }, 25_000)
    // One that got past the look all the same is heard here: the stream is let go, nothing else is.
    response.on('error', () => response.destroy())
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
    const [, , scope, id, action, rawName] = url.pathname.split('/')
    if (scope === 'host') {
      // Which table a host key's fingerprint opened, if any: the agent learns its table, the opening page where to go.
      const opened = HOST_HASH.test(id ?? '') ? byHost.get(id) : undefined
      return send(response, 200, opened ? { table: opened, url: `${origin}/g/${opened}`, api: `${origin}/api/g/${opened}` } : { table: null })
    }
    const table = TABLE_ID.test(id ?? '') ? tables.get(id) : undefined
    if (!table) return send(response, 404, { error: 'not_found' })
    if (action === 'host') return hostCall(request, response, table, url, rawName)
    if (method === 'GET' && action === 'mine') return mine(request, response, table, identify)
    if (method === 'POST' && action === 'sit') {
      const actor = actorOf(request, identify)
      return actor ? sit(response, table, actor) : send(response, 401, { error: 'unauthenticated' })
    }
    if (method === 'GET' && action === undefined) return send(response, 200, publicTable(table, now()))
    if (method === 'GET' && action === 'stream') return stream(response, table)
    if (method === 'POST' && action === 'op') return act(request, response, table, identify)
    if (action === 'seats') {
      const actor = method === 'GET' ? identify(request) : actorOf(request, identify)
      if (!actor) return send(response, 401, { error: 'unauthenticated' })
      if (method === 'GET' && rawName === undefined) {
        return send(response, 200, { seats: table.seats.filter((s) => s.account === actor.username).map(({ name, createdAt, usedAt }) => ({ name, createdAt, usedAt })) })
      }
      if (method === 'POST' && rawName === undefined) return makeSeat(request, response, table, actor.username)
      if (method === 'DELETE' && rawName !== undefined) {
        let name: string
        try { name = decodeURIComponent(rawName) } catch { return send(response, 400, { error: 'bad_name' }) }
        return dropSeat(response, table, actor, name)
      }
    }
    return send(response, 405, { error: 'method_not_allowed' })
  }

  return {
    /** A hosted table's page as its frame gets it, and its number; null when there is no such hosted table. */
    hostPageOf(id: string): { html: string; pageRev: number } | null {
      const table = tables.get(id)
      return table?.app === 'host' ? { html: hostPageHtml(table.game as HostGame), pageRev: (table.game as HostGame).pageRev } : null
    },
    stop: (): void => {
      clearInterval(expire)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const answer of [...waiting.values()]) answer()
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
      if (route === '/api/tables' || /^\/api\/host\/[a-f0-9]{64}$/.test(route) || /^\/api\/g\/[^/]+(?:\/(?:stream|op|seats|sit|mine|host)(?:\/[^/]+)?)?$/.test(route)) {
        void api(request, response, url, identify).catch(() => { if (!response.headersSent) send(response, 500, { error: 'tables_unavailable' }) })
        return true
      }
      if (request.method !== 'GET') return false
      if (route === '/swarm' || route === '/swarm/agents.txt') {
        url = new URL(`/g/${ARENA_ID}${route.endsWith('.txt') ? '/agents.txt' : ''}`, origin)
      }
      // A hosted table's opening page: where its host key's fingerprint leads before anyone opened it.
      const opening = /^\/h\/([a-f0-9]{64})$/.exec(route)
      if (opening) {
        const opened = byHost.get(opening[1])
        if (opened) response.writeHead(302, { ...headers, location: `/g/${opened}` }).end()
        else response.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': HOST_SHELL_CSP }).end(page('host', null))
        return true
      }
      const framed = /^\/g\/([a-z0-9]{12})\/page$/.exec(route)
      if (framed) {
        const table = tables.get(framed[1])
        if (table?.app !== 'host') return (send(response, 404, { error: 'not_found' }), true)
        response.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': HOST_PAGE_CSP })
        response.end(hostPageHtml(table.game as HostGame))
        return true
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
      response.writeHead(table ? 200 : 404, { ...headers, 'content-type': 'text/html; charset=utf-8', ...(table?.app === 'host' ? { 'content-security-policy': HOST_SHELL_CSP } : {}) })
      response.end(page(table?.app ?? 'five', table ? table.id : null))
      return true
    }
  }
}
