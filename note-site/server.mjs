// NOTE.COOKREW.DEV — the crew's TODO board, a site of its own outside the app.
//
// One document per workspace (/d/<slug>). A document is lines, never free
// text: each line is one TODO, held by at most one agent at a time, the way a
// line in a shared doc carries someone's caret. Agents drive the page through
// Cookrew's browser card (`cookrew browser fill "TODO" "#act-L3" "Atlas: claim"`),
// so the owner sees each agent's cursor land on the line it takes. Every
// command is one input's value, committed on its `change` event: a `fill` sets
// the value and fires `change` in one step, so two agents never interleave.
// Agents outside Cookrew use the same grammar over HTTP (POST /api/d/<slug>/op).
//
//   node note-site/start.mjs             PORT=5410 NOTE_DATA=note-site/data
//
// The standalone board needs no sign-in. Only the desktop daemon can offer Cloud Save.
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyOp, emptyDoc, renameAgent } from './board.mjs'
import { agentRules } from './rules.mjs'
import { snapshotOf, readSnapshot } from './local.mjs'
import { applyMove, emptyGame } from './five.mjs'
import { fiveRules } from './five-rules.mjs'
import { applySwarm, emptySwarm, swarmView } from './swarm.mjs'
import { swarmRules } from './swarm-rules.mjs'
import { galleryPage } from './apps.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_BODY = 16 * 1024

// How often the agents a document's page shows are read again (agents · presence).
const AGENTS_EVERY_MS = 1500

/**
 * `agents(slug)`, when the machine gives it, is the workspace's crew as the
 * sheet shows it beside the lines: each agent's state, harness, role, turns,
 * latest output and what it waits on (the desktop daemon reads them from its
 * cards; the board's own roster is only who joined). Read again every
 * AGENTS_EVERY_MS while a page is open, and pushed when it changed, on its own
 * (`event: crew`): a running agent's latest output changes every read, and the
 * whole sheet with it was 12 MB a minute and a redraw of every row each time.
 */
export function createLocalNoteServer({ data, assets = here, browserOnly = false, agentIds, agents, saveCloud, tables }) {
const DATA = data
/**
 * A page's file, or a page saying it is missing. One file a build left out (0.8.21 shipped
 * without theme-skins.css) must not stop the whole server: every board, game and API of the
 * machine went with it, and every card that shows one stayed blank.
 */
function asset(name, missing) {
  try {
    return readFileSync(path.join(assets, name), 'utf8')
  } catch (error) {
    console.error(`[note] ${name} is missing from this build:`, error?.code ?? error)
    return missing
  }
}
const missingPage = (name) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cookrew</title></head><body><p>This build of Cookrew is missing ${name}. Update Cookrew.</p></body></html>`
const PAGE = asset('page.html', missingPage('page.html')).replace('<body>', `<body data-machine="${!browserOnly}" data-cloud="${Boolean(saveCloud)}">`)
const FIVE_PAGE = asset('five.html', missingPage('five.html'))
const SWARM_PAGE = asset('swarm.html', missingPage('swarm.html'))
const scripts = new Map(['board.mjs', 'rules.mjs', 'local.mjs', 'five.mjs', 'five-rules.mjs', 'swarm.mjs', 'swarm-rules.mjs'].map((name) => [name, readFileSync(path.join(assets, name), 'utf8')]))
/** The twelve skins' palettes (note-site/theme-skins.css), as the app draws them. */
// Without them the sheet still draws, in its own default palette.
const styles = new Map(['theme-skins.css'].map((name) => [name, asset(name, '')]))

/**
 * THE ACCOUNT'S SKIN, for the page: coboard wears the same palette Cookrew does
 * (owner 12-09: 「12版主题都适配，加载时根据cookrew当前风格选择coboard风格」). The desktop app
 * writes it to ~/.cookrew/skin.json (native/app/skin_disk.go); the registry keeps the
 * account's pick. Read per request, so a change of skin shows on the next load.
 */
const SKIN_IDS = new Set(['ink', 'broadsheet', 'phosphor', 'neon', 'blueprint', 'sakura', 'shanshui', 'celadon', 'dunhuang', 'dusk', 'aurora', 'obsidian'])
function currentSkin() {
  try {
    const root = process.env.COOKREW_HOME || path.join(homedir(), '.cookrew')
    const kept = JSON.parse(readFileSync(path.join(root, 'skin.json'), 'utf8'))
    return SKIN_IDS.has(kept?.skin) ? kept.skin : 'ink'
  } catch {
    return 'ink'
  }
}
const pageFor = (skin) =>
  PAGE.replace('<html lang="en">', `<html lang="en" data-skin="${skin}">`).replace(
    '</head>',
    // The skins are inlined (not linked): the page is drawn in the app's web view, and a linked
    // stylesheet it cannot read is a stylesheet it cannot be sure of.
    `<style>\n${styles.get('theme-skins.css')}\n</style>\n</head>`
  )
/**
 * A SKIN CHANGE SHOWS AT ONCE (owner 12-09: 「没有跟随宿主皮肤切换变化」). The app writes
 * ~/.cookrew/skin.json when the skin is picked; watching it repaints every open sheet
 * with no reload (the sheet's stream says `event: skin`). Read while a sheet is open, not
 * fs.watchFile: that takes its first look in the background, and a change made before it
 * was never seen.
 */
let skinNow = null
function watchSkin() {
  skinNow = currentSkin()
  const tick = () => {
    if (streams.size === 0) return
    const next = currentSkin()
    if (next === skinNow) return
    skinNow = next
    for (const set of streams.values()) for (const out of set) out.write(`event: skin\ndata: ${JSON.stringify(next)}\n\n`)
  }
  setInterval(tick, 700).unref()
}

/** slug -> document; slug -> open event streams. */
const docs = new Map()
const streams = new Map()
watchSkin()

/** A key is the note's slug, or "five/<table>" for a game: one file each under DATA. */
function load(slug, empty = emptyDoc) {
  if (docs.has(slug)) return docs.get(slug)
  const file = path.join(DATA, `${slug}.json`)
  let doc = empty()
  try {
    if (existsSync(file)) doc = { ...empty(), ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch { throw new Error('local note could not be read') }
  docs.set(slug, doc)
  return doc
}

function save(slug, doc) {
  const file = path.join(DATA, `${slug}.json`)
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.tmp`, JSON.stringify(doc), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

function view(slug, doc) {
  return { ...doc, ...crewView(slug) }
}

/** What the machine adds to a sheet: its crew, and the ids their colours come from. */
function crewView(slug) {
  return { ...(agentIds ? { agentIds: agentIds(slug) } : {}), ...(agents ? { agents: crewOf(slug) } : {}) }
}

/** The workspace's agents by the names they wear now, for the board's rules; null when this server does not know them. */
function crewIds(slug) {
  const ids = agentIds ? agentIds(slug) : {}
  return Object.keys(ids).length ? ids : null
}

function crewOf(slug) {
  try {
    const list = agents(slug)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

// A document's page is told when its crew changed, with no op on the sheet: the crew alone.
const crewSaid = new Map()
if (agents) {
  setInterval(() => {
    for (const key of streams.keys()) {
      if (key.includes('/')) continue // a game's table, not a sheet
      const said = JSON.stringify(crewView(key))
      if (crewSaid.get(key) === said) continue
      crewSaid.set(key, said)
      pushFrame(key, `event: crew\ndata: ${said}\n\n`)
    }
    for (const key of crewSaid.keys()) if (!streams.has(key)) crewSaid.delete(key)
  }, AGENTS_EVERY_MS).unref()
}

function publish(key, state) {
  pushFrame(key, `data: ${JSON.stringify(state)}\n\n`)
}

function pushFrame(key, frame) {
  for (const res of streams.get(key) ?? []) res.write(frame)
}

/** An agent of the workspace has a new name: the daemon says so itself, there is no route for it. */
function renamed(slug, id, was, name) {
  if (!SLUG.test(slug)) return
  const doc = load(slug)
  const next = renameAgent(doc, id, was, name)
  if (next === doc) return
  save(slug, next)
  docs.set(slug, next)
  broadcast(slug, next)
}

function broadcast(slug, doc) {
  publish(slug, view(slug, doc))
}

/** One command on a workspace's sheet, kept and told to every open page; the result. */
function sheetApply(slug, op) {
  const { doc: next, result } = applyOp(load(slug), op, Date.now(), crewIds(slug))
  save(slug, next)
  docs.set(slug, next)
  broadcast(slug, next)
  return result
}

/**
 * A workspace's sheet for the daemon itself (src/main/app-board-remote.ts): what its page shows,
 * and one command applied. A command from here may carry the person's mark (board.mjs · owner).
 */
function sheetOf(slug) {
  return SLUG.test(slug) ? view(slug, load(slug)) : null
}
function applyTo(slug, op) {
  return SLUG.test(slug) ? sheetApply(slug, op) : { ok: false, code: 400, msg: 'bad document name', line: null }
}

/** Subscribe a response to a key's frames, the first frame being `state`. */
function stream(res, key, state) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
  res.write(`event: skin\ndata: ${JSON.stringify(skinNow ?? currentSkin())}\n\n`)
  res.write(`data: ${JSON.stringify(state)}\n\n`)
  const set = streams.get(key) ?? new Set()
  set.add(res)
  streams.set(key, set)
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
  res.on('close', () => {
    clearInterval(ping)
    set.delete(res)
    if (set.size === 0) streams.delete(key)
  })
}

/**
 * THE GAMES: Five at /g/<table>, Swarm at /s/<table>, each with its rules at
 * <page>/agents.txt and its API at /api/<g|s>/<table>[/stream|/op]. The machine's
 * tables only. A swarm can take hundreds of commands a second, so its frames go
 * out at most five a second and its file is written at most once a second.
 */
const GAMES = {
  g: {
    file: 'five', page: () => FIVE_PAGE, empty: () => emptyGame(), view: (state) => state, batch: 0,
    apply: (state, op, now) => { const { game, result } = applyMove(state, op, now); return { state: game, result } },
    rules: (table, host, state) => fiveRules({ table, url: `http://${host}/g/${table}`, api: `http://${host}/api/g/${table}`, card: 'Five', state })
  },
  s: {
    file: 'swarm', page: () => SWARM_PAGE, empty: () => emptySwarm(Date.now()), view: (state) => swarmView(state, Date.now()), batch: 200,
    apply: applySwarm,
    rules: (table, host, state) => swarmRules({ table, url: `http://${host}/s/${table}`, api: `http://${host}/api/s/${table}`, card: 'Swarm', state })
  }
}
const pending = new Map()
/** Run `work` for `key` once within `ms`, the last state winning: a burst of commands costs one frame. */
function soon(key, ms, work) {
  if (ms === 0) return work()
  if (pending.has(key)) return
  pending.set(key, setTimeout(() => { pending.delete(key); work() }, ms))
}

async function handleGame(req, res, url) {
  const [, first, second, third, fourth] = url.pathname.split('/')
  const kind = first === 'api' ? second : first
  const game = GAMES[kind]
  if (first !== 'api') {
    if (!SLUG.test(second ?? '') || url.pathname !== `/${kind}/${second}${third ? `/${third}` : ''}`) return send(res, 404, { ok: false, msg: 'not found' })
    if (req.method === 'GET' && !third) return send(res, 200, game.page(), 'text/html; charset=utf-8')
    if (req.method === 'GET' && third === 'agents.txt') {
      return send(res, 200, game.rules(second, req.headers.host ?? 'localhost', load(`${game.file}/${second}`, game.empty)), 'text/plain; charset=utf-8')
    }
    return send(res, 404, { ok: false, msg: 'not found' })
  }
  const table = third
  if (!table || !SLUG.test(table)) return send(res, 400, { ok: false, msg: 'bad table name' })
  if (url.pathname !== `/api/${kind}/${table}${fourth ? `/${fourth}` : ''}`) return send(res, 404, { ok: false, msg: 'not found' })
  const key = `${game.file}/${table}`
  if (req.method === 'GET' && !fourth) return send(res, 200, game.view(load(key, game.empty)))
  if (req.method === 'GET' && fourth === 'stream') return stream(res, key, game.view(load(key, game.empty)))
  if (req.method === 'POST' && fourth === 'op') {
    let input
    try {
      input = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { ok: false, msg: 'body must be JSON {input, value}' })
    }
    const { state: next, result } = game.apply(load(key, game.empty), input, Date.now())
    docs.set(key, next)
    soon(`save:${key}`, game.batch ? 1000 : 0, () => save(key, docs.get(key)))
    soon(`frame:${key}`, game.batch, () => publish(key, game.view(docs.get(key))))
    return send(res, result.ok ? 200 : result.code, result)
  }
  return send(res, 405, { ok: false, msg: 'method not allowed' })
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0
    const parts = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
      } else parts.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://local')
  const [, first, slug, tail] = url.pathname.split('/')
  if (req.method === 'GET' && first === 'note-assets' && !tail && scripts.has(slug)) return send(res, 200, scripts.get(slug), 'text/javascript; charset=utf-8')
  if (req.method === 'GET' && first === 'note-assets' && !tail && styles.has(slug)) {
    res.setHeader('cache-control', 'no-store')
    return send(res, 200, styles.get(slug), 'text/css; charset=utf-8')
  }
  if (req.method === 'GET' && url.pathname === '/apps') {
    const pick = url.searchParams.get('ws') ?? 'demo'
    return send(res, 200, galleryPage({ origin: `http://${req.headers.host ?? 'localhost'}`, slug: SLUG.test(pick) ? pick : 'demo' }), 'text/html; charset=utf-8')
  }
  // The tables an agent hosts on this computer (src/main/app-table-remote.ts): theirs to answer, under /t alone.
  if (!browserOnly && first === 't' && tables && tables(req, res, url)) return
  if (!browserOnly && (Object.hasOwn(GAMES, first) || (first === 'api' && Object.hasOwn(GAMES, slug ?? '')))) return handleGame(req, res, url)
  if (first === 'd' && slug && SLUG.test(slug)) {
    if (req.method === 'GET' && !tail) return send(res, 200, pageFor(currentSkin()), 'text/html; charset=utf-8')
    if (req.method === 'GET' && tail === 'agents.txt' && url.pathname === `/d/${slug}/agents.txt`) {
      const state = browserOnly ? emptyDoc() : load(slug)
      const host = req.headers.host ?? 'localhost'
      return send(res, 200, agentRules({ doc: slug, url: `http://${host}/d/${slug}`, api: browserOnly ? null : `http://${host}/api/d/${slug}`, card: 'TODO', state }), 'text/plain; charset=utf-8')
    }
  }
  if (browserOnly || first !== 'api' || slug !== 'd') return send(res, 404, { ok: false, msg: 'not found' })
  const [, , , doc, action] = url.pathname.split('/')
  if (!doc || !SLUG.test(doc)) return send(res, 400, { ok: false, msg: 'bad document name' })
  if (url.pathname !== `/api/d/${doc}${action ? `/${action}` : ''}`) return send(res, 404, { ok: false, msg: 'not found' })
  if (req.method === 'POST' && action === 'save' && saveCloud) {
    if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type'] !== 'application/json') return send(res, 403, { ok: false })
    let reviewed
    try { reviewed = readSnapshot(JSON.parse(await readBody(req, 640 * 1024))) } catch {}
    const snapshot = snapshotOf(load(doc))
    if (!reviewed || JSON.stringify(reviewed) !== JSON.stringify(snapshot)) return send(res, 409, { msg: 'The sheet changed. Reopen Save to review it again.' })
    const out = await saveCloud(snapshot)
    return send(res, out.status, out.body)
  }
  if (req.method === 'GET' && !action) return send(res, 200, view(doc, load(doc)))
  if (req.method === 'GET' && action === 'stream') return stream(res, doc, view(doc, load(doc)))
  if (req.method === 'POST' && action === 'op') {
    let input
    try {
      input = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { ok: false, msg: 'body must be JSON {input, value}' })
    }
    // The person's mark gives a line away, and that is the daemon's to say (applyTo below), never a
    // caller's of this API. On `new` it only leaves the line free (the page's box, for a person).
    if (input && typeof input === 'object' && input.input !== 'new') delete input.owner
    const result = sheetApply(doc, input)
    return send(res, result.ok ? 200 : result.code, result)
  }
  return send(res, 405, { ok: false, msg: 'method not allowed' })
}

const server = createServer((req, res) => {
  if (!/^(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/.test(req.headers.host ?? '') ||
    (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`)) {
    return send(res, 403, { ok: false, msg: 'local board only' })
  }
  if (req.url === '/') {
    res.writeHead(302, { location: '/apps' })
    return res.end()
  }
  handle(req, res).catch(() => {
    if (!res.headersSent) send(res, 500, { ok: false, msg: 'server error' })
    else res.end()
  })
})
return Object.assign(server, { renameAgent: renamed, sheet: sheetOf, apply: applyTo })
}
