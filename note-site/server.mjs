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
//   node note-site/server.mjs            PORT=5410 NOTE_DATA=note-site/data
//
// The standalone board needs no sign-in. Only the desktop daemon can offer Cloud Save.
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyOp, emptyDoc } from './board.mjs'
import { agentRules } from './rules.mjs'
import { snapshotOf, readSnapshot } from './local.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_BODY = 16 * 1024

export function createLocalNoteServer({ data, assets = here, browserOnly = false, agentIds, saveCloud }) {
const DATA = data
const PAGE = readFileSync(path.join(assets, 'page.html'), 'utf8').replace('<body>', `<body data-machine="${!browserOnly}" data-cloud="${Boolean(saveCloud)}">`)
const scripts = new Map(['board.mjs', 'rules.mjs', 'local.mjs'].map((name) => [name, readFileSync(path.join(assets, name), 'utf8')]))
/** slug -> document; slug -> open event streams. */
const docs = new Map()
const streams = new Map()

function load(slug) {
  if (docs.has(slug)) return docs.get(slug)
  const file = path.join(DATA, `${slug}.json`)
  let doc = emptyDoc()
  try {
    if (existsSync(file)) doc = { ...emptyDoc(), ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch { throw new Error('local note could not be read') }
  docs.set(slug, doc)
  return doc
}

function save(slug, doc) {
  mkdirSync(DATA, { recursive: true, mode: 0o700 })
  const file = path.join(DATA, `${slug}.json`)
  writeFileSync(`${file}.tmp`, JSON.stringify(doc), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

function view(slug, doc) {
  return agentIds ? { ...doc, agentIds: agentIds(slug) } : doc
}

function broadcast(slug, doc) {
  const frame = `data: ${JSON.stringify(view(slug, doc))}\n\n`
  for (const res of streams.get(slug) ?? []) res.write(frame)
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
  if (first === 'd' && slug && SLUG.test(slug)) {
    if (req.method === 'GET' && !tail) return send(res, 200, PAGE, 'text/html; charset=utf-8')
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
  if (req.method === 'GET' && action === 'stream') {
    const state = view(doc, load(doc))
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write(`data: ${JSON.stringify(state)}\n\n`)
    const set = streams.get(doc) ?? new Set()
    set.add(res)
    streams.set(doc, set)
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
    res.on('close', () => {
      clearInterval(ping)
      set.delete(res)
      if (set.size === 0) streams.delete(doc)
    })
    return
  }
  if (req.method === 'POST' && action === 'op') {
    let input
    try {
      input = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { ok: false, msg: 'body must be JSON {input, value}' })
    }
    const { doc: next, result } = applyOp(load(doc), input, Date.now())
    save(doc, next)
    docs.set(doc, next)
    broadcast(doc, next)
    return send(res, result.ok ? 200 : result.code, result)
  }
  return send(res, 405, { ok: false, msg: 'method not allowed' })
}

return createServer((req, res) => {
  if (!/^(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/.test(req.headers.host ?? '') ||
    (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`)) {
    return send(res, 403, { ok: false, msg: 'local board only' })
  }
  if (req.url === '/') {
    res.writeHead(302, { location: '/d/demo' })
    return res.end()
  }
  handle(req, res).catch(() => {
    if (!res.headersSent) send(res, 500, { ok: false, msg: 'server error' })
    else res.end()
  })
})
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 5410)
  const data = process.env.NOTE_DATA ?? path.join(here, 'data')
  createLocalNoteServer({ data, browserOnly: process.env.NOTE_MODE === 'browser' }).listen(port, '127.0.0.1', () => {
    console.log(`note on http://127.0.0.1:${port}/d/demo`)
  })
}
