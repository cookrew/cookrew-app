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
//   node note-site/server.mjs            PORT=5410 HOST=127.0.0.1 NOTE_DATA=note-site/data
//
// Local demo: no sign-in. The deployed site takes auth.cookrew.dev tokens.
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyOp, emptyDoc } from './board.mjs'
import { agentRules } from './rules.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT ?? 5410)
const HOST = process.env.HOST ?? '127.0.0.1'
const DATA = process.env.NOTE_DATA ?? path.join(here, 'data')
const PAGE = readFileSync(path.join(here, 'page.html'), 'utf8')
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_BODY = 16 * 1024

/** slug -> document; slug -> open event streams. */
const docs = new Map()
const streams = new Map()

function load(slug) {
  if (docs.has(slug)) return docs.get(slug)
  const file = path.join(DATA, `${slug}.json`)
  let doc = emptyDoc()
  try {
    if (existsSync(file)) doc = { ...emptyDoc(), ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch (error) {
    console.error(`note: ${slug}.json unreadable, starting empty:`, error.message)
  }
  docs.set(slug, doc)
  return doc
}

function save(slug, doc) {
  try {
    mkdirSync(DATA, { recursive: true })
    const file = path.join(DATA, `${slug}.json`)
    writeFileSync(`${file}.tmp`, JSON.stringify(doc))
    renameSync(`${file}.tmp`, file)
  } catch (error) {
    console.error(`note: could not save ${slug}:`, error.message)
  }
}

function broadcast(slug, doc) {
  const frame = `data: ${JSON.stringify(doc)}\n\n`
  for (const res of streams.get(slug) ?? []) res.write(frame)
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const parts = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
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
  if (first === 'd' && slug && SLUG.test(slug)) {
    if (!tail) return send(res, 200, PAGE, 'text/html; charset=utf-8')
    if (tail === 'agents.txt') {
      const state = load(slug)
      const host = req.headers.host ?? 'localhost'
      const proto = String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0]
      const base = `${proto}://${host}/d/${slug}`
      return send(res, 200, agentRules({ doc: slug, url: base, api: `${proto}://${host}/api/d/${slug}`, card: 'TODO', state }), 'text/plain; charset=utf-8')
    }
  }
  if (first !== 'api' || slug !== 'd') return send(res, 404, { ok: false, msg: 'not found' })
  const [, , , doc, action] = url.pathname.split('/')
  if (!doc || !SLUG.test(doc)) return send(res, 400, { ok: false, msg: 'bad document name' })
  const state = load(doc)
  if (req.method === 'GET' && !action) return send(res, 200, state)
  if (req.method === 'GET' && action === 'stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write(`data: ${JSON.stringify(state)}\n\n`)
    const set = streams.get(doc) ?? new Set()
    set.add(res)
    streams.set(doc, set)
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
    req.on('close', () => {
      clearInterval(ping)
      set.delete(res)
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
    const { doc: next, result } = applyOp(state, input, Date.now())
    docs.set(doc, next)
    save(doc, next)
    broadcast(doc, next)
    return send(res, result.ok ? 200 : result.code, result)
  }
  return send(res, 405, { ok: false, msg: 'method not allowed' })
}

const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(302, { location: '/d/demo' })
    return res.end()
  }
  handle(req, res).catch((error) => {
    console.error('note:', error)
    if (!res.headersSent) send(res, 500, { ok: false, msg: 'server error' })
  })
})
server.listen(PORT, HOST, () => console.log(`note on http://${HOST}:${PORT}/d/<workspace>`))
